#!/bin/bash
set -euo pipefail
umask 077
cd -P -- "$(dirname -- "$0")"

say() {
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in
    zh*) printf '%s\n' "$2" ;;
    *)   printf '%s\n' "$1" ;;
  esac
}

if [[ $(uname -s) != Darwin ]]; then
  say 'This double-click launcher is for macOS.' '这个双击启动器适用于 macOS。' >&2
  exit 1
fi
if [[ ! -f package-lock.json || ! -f src/cli.ts ]]; then
  say 'Unzip the whole ShiftKat project, then open this launcher inside it.' '请先解压完整项目，再双击项目里的启动器。' >&2
  exit 1
fi

mkdir -p .local
database=.local/shiftkat.sqlite
pair_file="$database.pairing"
pair_pattern='^http://127\.0\.0\.1:([0-9]{1,5})/connect/[0-9a-f]{48}$'

open_dashboard() {
  if ! open "$1"; then
    say 'The browser could not open. Use the private link below.' '浏览器未能自动打开，请使用下面的私人链接。' >&2
    printf '%s\n' "$1" >&2
  fi
}

# Earlier CLI versions also record their port. Verify that the listener owns this
# database before reusing it, since a different app can inherit an old port.
reopen_running() {
  local port pid url saved_pid saved_url reply
  [[ -f $database ]] || return 1
  port=$(/usr/bin/sqlite3 -readonly -cmd '.timeout 1000' "$database" \
    "SELECT value FROM monitor_settings WHERE key='port'" 2>/dev/null) || return 1
  [[ $port =~ ^[0-9]{1,5}$ ]] && (( port > 0 && port <= 65535 )) || return 1
  for pid in $(/usr/sbin/lsof -nP -t -iTCP@127.0.0.1:"$port" -sTCP:LISTEN 2>/dev/null); do
    /usr/sbin/lsof -a -p "$pid" -t "$database" >/dev/null 2>&1 || continue
    url="http://127.0.0.1:$port/"
    if ! reply=$(curl -q --noproxy '*' --max-time 3 -s -o /dev/null -w '%{http_code} %{redirect_url}' "$url"); then
      say 'The process using the dashboard database is busy. Try opening it again shortly.' '正在使用工作台数据库的服务暂未响应，请稍后再次打开。' >&2
      return 0
    fi
    [[ $reply == "302 ${url}overview/?live=1" ]] || continue
    if [[ -f $pair_file ]] && read -r saved_pid saved_url < "$pair_file" &&
       [[ $saved_pid == "$pid" && $saved_url =~ $pair_pattern && ${BASH_REMATCH[1]} == "$port" ]]; then
      url=$saved_url
    elif [[ -f .local/打开实时工作台.html ]]; then
      # Older local installs offered an HTML shortcut. Only reuse a link that
      # pairs with this exact listener; never open arbitrary embedded HTML.
      saved_url=$(/usr/bin/perl -ne 'if (m{http://127\.0\.0\.1:\d{1,5}/connect/[a-f0-9]{48}}) { print $&; exit }' .local/打开实时工作台.html)
      if [[ $saved_url =~ $pair_pattern && ${BASH_REMATCH[1]} == "$port" ]] &&
         [[ $(curl -q --noproxy '*' --max-time 2 -s -o /dev/null -w '%{http_code}' "$saved_url") == 303 ]]; then
        url=$saved_url
      fi
    fi
    say 'Opening your running ShiftKat dashboard.' '正在打开已运行的 ShiftKat 工作台。'
    open_dashboard "$url"
    return 0
  done
  return 1
}

# Keep the kernel lock across setup and exec. It is released even after a crash.
exec 9>>.local/launcher.lock
lock_status=0
/usr/bin/perl -MFcntl=:flock -e 'flock(STDIN, LOCK_EX | LOCK_NB) or exit($!{EWOULDBLOCK} ? 75 : 1)' <&9 || lock_status=$?
if (( lock_status != 0 && lock_status != 75 )); then
  say 'Could not lock the local project directory.' '无法锁定项目的本地数据目录。' >&2
  exit "$lock_status"
fi
if reopen_running; then exit 0; fi
if (( lock_status == 75 )); then
  say 'ShiftKat is starting in the first window. It will open your browser when ready.' 'ShiftKat 正在第一个窗口启动，准备好后会自动打开浏览器。'
  exit 0
fi

export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
has_node() {
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null &&
    npm --version >/dev/null 2>&1
}

if ! has_node; then
  # SHA-256 values from the official v24.19.0 SHASUMS256.txt.
  case $(uname -m) in
    arm64)  arch=arm64; digest=3f1cf157479c1480352083105e13faf9d008ede98e7e157746b6df940d197b94 ;;
    x86_64) arch=x64;   digest=d35e95230f46f6f0751df497c56622c6735e05d5e1fb1630996a005b9d328fe4 ;;
    *) say 'Unsupported Mac architecture.' '此 Mac 的处理器架构暂不支持。' >&2; exit 1 ;;
  esac
  version=v24.19.0
  bundle="node-$version-darwin-$arch"
  export PATH="$PWD/.local/$bundle/bin:$PATH"
  if ! has_node; then
    say 'Downloading Node.js for this project…' '正在为本项目下载 Node.js…'
    (
      stage=$(mktemp -d .local/node-install.XXXXXXXX)
      trap 'rm -rf -- "$stage"' EXIT
      curl -q --fail --show-error --location --progress-bar --retry 2 --connect-timeout 15 --speed-limit 1024 --speed-time 45 \
        --proto '=https' --proto-redir '=https' "https://nodejs.org/dist/$version/$bundle.tar.xz" -o "$stage/node.tar.xz"
      (cd "$stage" && printf '%s  node.tar.xz\n' "$digest" | shasum -a 256 -c -)
      tar -xf "$stage/node.tar.xz" -C "$stage"
      "$stage/$bundle/bin/node" --version >/dev/null
      if [[ -e .local/$bundle ]]; then mv ".local/$bundle" "$stage/previous"; fi
      mv "$stage/$bundle" ".local/$bundle"
    )
    hash -r
  fi
fi

stamp=node_modules/.shiftkat-dependencies
signature=$(shasum -a 256 package.json package-lock.json; node -p 'process.arch + ":" + process.versions.modules')
if [[ ! -x node_modules/.bin/tsc || ! -f $stamp || $(cat "$stamp") != "$signature" ]] ||
   ! node -e 'require("zod"); require("better-sqlite3")(":memory:").close()' 2>/dev/null; then
  say 'Installing project dependencies…' '正在安装项目依赖…'
  # The locked SQLite package ships native binaries for both Mac architectures.
  npm ci --include=dev --ignore-scripts --no-audit --no-fund
  node -e 'require("better-sqlite3")(":memory:").close()'
  printf '%s\n' "$signature" > "$stamp"
fi
say 'Building ShiftKat…' '正在构建 ShiftKat…'
npm run --silent build
say 'Starting the dashboard. Keep this window open. Press Ctrl+C to stop.' '正在启动工作台。请保留此窗口，按 Ctrl+C 可停止服务。'

exec node dist/src/cli.js serve "$@" --db "$database" --open
