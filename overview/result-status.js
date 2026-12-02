// The private list and the public image must agree about which result belongs to this revision.
const WorkResults = (() => {
  function records(session) {
    return (session.facts || []).filter(f => f.kind === 'result');
  }
  function superseded(session, fact, peers) {
    if (fact.turn !== session.turn || /^旧版|旧快照/.test(fact.text))
      return true;
    const since = fact.files?.length ? fact.at : (fact.startedAt ?? fact.at);
    if (session.lastWorkspaceEditAt > since) return true;
    if (!fact.files?.length && (session.facts || []).some(next => next.turn === fact.turn && next.at > fact.at &&
      (next.testStage || /^(?:运行测试|正在重试同一项测试|测试命令|本次测试报告)/.test(next.text)))) return true;
    const related = new Set([session, ...(peers || []).filter(peer => session.workspace && peer.workspace === session.workspace)]);
    return [...related].some(peer => (peer.facts || []).some(e => e.at > since &&
      (e.files?.length || e.kind === 'action' && /^编辑 /.test(e.text))));
  }
  function deliverables(session, demo) {
    return records(session).filter(f => f.files?.length || /^本次测试报告 \d+ 项通过/.test(f.text) || demo);
  }
  function listText(session, demo, peers) {
    const f = deliverables(session, demo).at(-1);
    if (!f)
      return '';
    const text = f.files?.length ? '已写入 ' + f.files.map(p => p.split('/').at(-1)).join('、') : f.text;
    return text + (superseded(session, f, peers) ? ' · 当前版本待复验' : '');
  }
  function publicText(session, demo, peers) {
    const f = deliverables(session, demo).at(-1);
    if (!f || superseded(session, f, peers))
      return '';
    const count = /^本次测试报告 (\d+) 项通过/.exec(f.text);
    return count ? count[1] + ' 项测试通过' : demo ? f.text : '';
  }
  return { deliverables, listText, publicText };
})();
