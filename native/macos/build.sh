#!/bin/sh
# Build an LSUIElement bundle without launching or registering it.
set -eu
umask 077
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app=$1
if ! /usr/bin/xcode-select -p >/dev/null 2>&1; then
  echo '构建 ShiftKat 通知助手需要 Xcode 命令行工具。' >&2
  exit 1
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
work=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/shiftkat-swift.XXXXXXXX")
trap '/bin/rm -rf "$work"' EXIT
cp "$src/Info.plist" "$app/Contents/Info.plist"
cp "$src/ShiftKat.icns" "$app/Contents/Resources/ShiftKat.icns"
sdk=$(/usr/bin/xcrun --sdk macosx --show-sdk-path)
build_arch() {
  /usr/bin/xcrun --sdk macosx swiftc -O -sdk "$sdk" -target "$1-apple-macosx12.0" \
    -module-cache-path "$work/modules-$1" "$src/main.swift" -o "$work/$1"
}
if [ "${2:-}" = universal ]; then
  build_arch arm64 &
  arm_pid=$!
  build_arch x86_64
  wait "$arm_pid"
  /usr/bin/lipo -create "$work/arm64" "$work/x86_64" -output "$app/Contents/MacOS/ShiftKat"
else
  arch=$(/usr/bin/uname -m)
  build_arch "$arch"
  mv "$work/$arch" "$app/Contents/MacOS/ShiftKat"
fi
/usr/bin/codesign --force --sign - --timestamp=none "$app"
