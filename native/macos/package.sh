#!/bin/sh
# Regenerate the universal local helper from source. No Launch Services or notification calls.
set -eu
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
work=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/shiftkat-universal.XXXXXXXX")
trap '/bin/rm -rf "$work"' EXIT
/bin/sh "$src/build.sh" "$work/ShiftKat.app" universal
/usr/bin/lipo "$work/ShiftKat.app/Contents/MacOS/ShiftKat" -verify_arch arm64 x86_64
/usr/bin/codesign --verify --strict "$work/ShiftKat.app"
/usr/bin/ditto -c -k --keepParent "$work/ShiftKat.app" "$work/ShiftKat-macOS.zip"
mv "$work/ShiftKat-macOS.zip" "$src/ShiftKat-macOS.zip"
node --input-type=module - "$src" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const digest = files => {
  const hash = createHash('sha256');
  for (const file of files) hash.update(readFileSync(join(process.argv[2], file)));
  return hash.digest('hex');
};
const sources = digest(['Info.plist', 'main.swift', 'ShiftKat.icns', 'build.sh']);
const archive = digest(['ShiftKat-macOS.zip']);
writeFileSync(join(process.argv[2], 'bundle.json'), JSON.stringify({ sources, archive }, null, 2) + '\n');
JS
