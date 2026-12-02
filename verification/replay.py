"""Executable examples for section 10. SQLite is local; the receivers survive restores."""

import sqlite3
import tempfile
import unittest
from pathlib import Path


CHANNELS = ("system", "dingtalk")


class ReliabilityReplay(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "secretary.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(lambda: self.db.close())
        self.db.executescript("""
            CREATE TABLE facts(member TEXT PRIMARY KEY, active INTEGER);
            CREATE TABLE deliveries(member TEXT, channel TEXT, state TEXT, body TEXT,
                                    PRIMARY KEY(member, channel));
            CREATE TABLE results(worktree TEXT, revision TEXT, suite TEXT, passed INTEGER);
        """)
        self.calls = {channel: [] for channel in CHANNELS}
        self.received = {channel: [] for channel in CHANNELS}

    def restart(self):
        self.db.close()
        self.db = sqlite3.connect(self.path)
        with self.db:
            self.db.execute("UPDATE deliveries SET state='unknown' WHERE state='sending'")

    def enqueue(self, member, body, *, first_position=None, restore_boundary=None):
        # Use the opening of the reminder instance, even if a later event triggered evaluation.
        recovery_hold = restore_boundary is not None and (
            first_position is None or first_position <= restore_boundary
        )
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO facts VALUES (?, 1)", (member,))
            for channel in CHANNELS:
                self.db.execute("""
                    INSERT OR IGNORE INTO deliveries
                    SELECT member, ?, ?, ? FROM facts WHERE member=? AND active=1
                """, (channel, "hold" if recovery_hold else "queued", body, member))

    def invalidate(self, member):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO facts VALUES (?, 0)", (member,))
            self.db.execute("""
                UPDATE deliveries SET state='withdrawn'
                WHERE member=? AND state IN ('queued', 'failed', 'hold')
            """, (member,))

    def claim(self, member, channel):
        with self.db:
            changed = self.db.execute("""
                UPDATE deliveries SET state='sending'
                WHERE member=? AND channel=? AND state IN ('queued','failed')
                  AND EXISTS (SELECT 1 FROM facts WHERE member=? AND active=1)
            """, (member, channel, member)).rowcount
            if changed:
                return self.db.execute(
                    "SELECT body FROM deliveries WHERE member=? AND channel=?",
                    (member, channel),
                ).fetchone()[0]

    def finish(self, member, channel, body, *, accepted=True, ack=True):
        self.calls[channel].append(member)
        if accepted:
            self.received[channel].append((member, body))
        if ack:
            with self.db:
                self.db.execute("UPDATE deliveries SET state=? WHERE member=? AND channel=?",
                                ("accepted" if accepted else "failed", member, channel))

    def send(self, member, channel, **result):
        body = self.claim(member, channel)
        if body is not None:
            self.finish(member, channel, body, **result)

    def pending_checks(self, worktree, revision):
        missing = []
        for suite in ("export", "attachment"):
            last = self.db.execute("""
                SELECT passed FROM results WHERE worktree=? AND revision=? AND suite=?
                ORDER BY rowid DESC LIMIT 1
            """, (worktree, revision, suite)).fetchone()
            if last != (1,):
                missing.append(suite)
        return missing

    def test_delayed_test_notice(self):
        for member, already_claimed in (("run1", False), ("run2", True)):
            fact = "14:00 · W/v1 · 6 attachment checks passed"
            self.enqueue(member, fact)
            self.send(member, "system")
            if already_claimed:
                in_flight = self.claim(member, "dingtalk")
            self.invalidate(member)  # A related input changed to v2.
            self.enqueue(member, fact)  # Late Worker reports the same v1 test.
            self.send(member, "dingtalk")
            if already_claimed:
                self.finish(member, "dingtalk", in_flight)
        self.assertEqual(self.received["dingtalk"], [("run2", fact)])
        self.assertEqual(self.received["system"], [("run1", fact), ("run2", fact)])

    def test_each_required_check_covers_the_target(self):
        for worktree, revision, suite, passed, missing in (
            ("W", "v2", "export", 1, ["attachment"]),
            ("W", "v1", "attachment", 1, ["attachment"]),
            ("other", "v2", "attachment", 1, ["attachment"]),
            ("W", "v2", "attachment", 1, []),
            ("W", "v2", "attachment", 0, ["attachment"]),
        ):
            with self.db:
                self.db.execute("INSERT INTO results VALUES (?,?,?,?)", (worktree, revision, suite, passed))
            self.assertEqual(self.pending_checks("W", "v2"), missing)

    def test_two_questions_in_one_turn(self):
        q1, q2 = "source/session/41", "source/session/49"
        self.enqueue(q1, "同意吗？")
        for channel in CHANNELS:
            self.send(q1, channel)
        self.invalidate(q1)
        self.enqueue(q2, "同意吗？")
        self.restart()
        self.enqueue(q1, "同意吗？")  # Replayed opening, followed by its late answer.
        self.invalidate(q1)
        self.enqueue(q2, "同意吗？")
        for channel in CHANNELS:
            self.send(q1, channel)
            self.send(q2, channel)
            self.send(q2, channel)
            self.assertEqual(self.calls[channel], [q1, q2])

    def test_answer_committed_before_router_catches_up(self):
        self.enqueue("B", "B?")
        self.enqueue("C", "C?")
        self.enqueue("D", "D?")
        self.send("B", "system", ack=False)
        self.invalidate("B")
        self.invalidate("D")  # Neither channel had claimed D at intake time.
        self.restart()
        for channel in CHANNELS:
            self.send("B", channel)
            self.send("C", channel)
            self.send("D", channel)
        self.assertEqual(self.calls, {"system": ["B", "C"], "dingtalk": ["C"]})
        # The external receiver's acceptance and the missing local receipt can coexist.
        self.assertEqual(self.db.execute(
            "SELECT state FROM deliveries WHERE member='B' AND channel='system'"
        ).fetchone(), ("unknown",))

    def test_old_failed_attempt_after_restore(self):
        self.enqueue("N", "notice")
        self.send("N", "dingtalk", accepted=False)
        snapshot = sqlite3.connect(":memory:")
        self.addCleanup(snapshot.close)
        self.db.backup(snapshot)
        self.send("N", "dingtalk", ack=False)
        snapshot.backup(self.db)
        with self.db:
            self.db.execute("""
                UPDATE deliveries SET state='hold'
                WHERE state IN ('queued','failed','sending','unknown')
            """)
        for _ in range(2):
            self.restart()
            self.send("N", "dingtalk")  # Same eligibility for an old or new command ID.
        self.assertEqual(len(self.calls["dingtalk"]), 2)
        self.assertEqual(self.received["dingtalk"], [("N", "notice")])

    def test_progress_of_restored_turn_vs_new_question(self):
        # Each history starts from the same minute-4 backup and reaches minute 10.
        self.db.executescript("""
            CREATE TABLE turns(id TEXT PRIMARY KEY, first_pos INTEGER, minutes INTEGER, threshold INTEGER);
            INSERT INTO turns VALUES ('A', 1, 4, 10);
        """)
        snapshot = sqlite3.connect(":memory:")
        self.addCleanup(snapshot.close)
        self.db.backup(snapshot)
        for old_threshold in (5, 10):
            snapshot.backup(self.db)
            for channel in CHANNELS:
                self.received[channel].clear()
            with self.db:
                self.db.execute("UPDATE turns SET minutes=9, threshold=?", (old_threshold,))
            if self.db.execute("SELECT minutes >= threshold FROM turns WHERE id='A'").fetchone()[0]:
                self.enqueue("A/progress", "A")
                for channel in CHANNELS:
                    self.send("A/progress", channel)
            snapshot.backup(self.db)
            # A predates the live boundary. Q's opening event is beyond it.
            with self.db:
                self.db.execute("UPDATE turns SET minutes=10 WHERE id='A'")
            first_position, = self.db.execute(
                "SELECT first_pos FROM turns WHERE id='A' AND minutes >= threshold"
            ).fetchone()
            self.enqueue("A/progress", "A", first_position=first_position, restore_boundary=9)
            self.enqueue("A/Q", "Q?", first_position=11, restore_boundary=9)
            for _ in range(3):
                self.restart()
                for channel in CHANNELS:
                    self.send("A/progress", channel)
                    self.send("A/Q", channel)
            for channel in CHANNELS:
                expected = [("A/progress", "A")] if old_threshold == 5 else []
                self.assertEqual(self.received[channel], expected + [("A/Q", "Q?")])


if __name__ == "__main__":
    unittest.main(verbosity=2)
