<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

<h1 align="center"><img src="docs/assets/shiftkat-cover-en.png" alt="ShiftKat · A local dashboard for coding agents" width="100%"></h1>

**ShiftKat** shows which coding agents are still working and which ones need you. It reads local session records from Codex, Claude Code, DeepSeek Harness, and ZCode. A question about when to retire the old login screen or a file ready for review goes to the top of the dashboard. Open any row to see the agent’s current task, elapsed time, and what it is waiting for.

<p align="center">
  <a href="#quick-start"><strong>Start on macOS</strong></a> ·
  <a href="#demo">Try the offline demo</a> ·
  <a href="#event-flow">How alerts work</a> ·
  <a href="#notifications">Set up notifications</a> ·
  <a href="#team-image">Share a team snapshot</a>
</p>

[![ShiftKat dashboard with 20 demo agents. Four need attention. The first asks how long to keep the old login screen.](overview/workspace-preview.png)](overview/workspace-preview.png)

<p align="center"><sub>20 agents, 4 things to handle. The other 16 are grouped by client and remain searchable.</sub></p>

<a name="quick-start"></a>

## Start on macOS with one double-click

**[Download the project ZIP](https://github.com/hzqroll/shift_kat/archive/refs/heads/main.zip), unzip it, and double-click `Start ShiftKat.command` in Finder.** Your browser opens directly to your paired dashboard.

The first launch needs an internet connection. The launcher uses an existing Node.js 24+ and npm, or downloads a verified copy for this project on Intel and Apple Silicon Macs running macOS 13.5 or later. It installs the dependencies and builds ShiftKat for you.

Leave the Terminal window open while you work. You can close the browser and keep receiving enabled alerts. Double-click again to reopen the dashboard. Press `Ctrl+C` in the original window to stop the service. The next launch uses the same `.local/shiftkat.sqlite` database.

Already in the project folder in Terminal? Run the same launcher with one command.

```sh
bash "Start ShiftKat.command"
```

Start a task in a supported client. In **工作台** (Dashboard), open its row to see elapsed time and whether it is waiting for you or for a tool.

<details>
<summary><strong>Manual startup with your own Node.js 24+ and npm</strong></summary>

```sh
git clone https://github.com/hzqroll/shift_kat.git
cd shift_kat
npm ci
npm run build
mkdir -p .local
npm run -s shiftkat -- serve --db .local/shiftkat.sqlite
```

Open the full private pairing URL printed in the terminal. The service listens on `127.0.0.1`. If you already started it manually, the launcher reopens it. A new browser may need that original pairing URL once.

</details>

<details>
<summary><strong>Supported clients and custom source paths</strong></summary>

| Client | Default source | What ShiftKat can show | Override |
| --- | --- | --- | --- |
| Codex | `~/.codex/state_5.sqlite` and the adjacent `sessions/` directory | Turns, tool activity, structured questions, and reported context usage | `--codex-db FILE` |
| Claude Code | `~/.claude/projects/` | Sessions, subtasks, tool results, and questions and answers from `AskUserQuestion` | `--claude-root DIR` |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/` | v4 logs, tool calls, approval requests, and their responses | `--dsh-root DIR` or `--dsh-log FILE` |
| ZCode | `~/.zcode/cli/db/db.sqlite` | Tool runs, retries, results, and turn completion | `--zcode-db FILE` |

ShiftKat also honors `CODEX_HOME` for Codex and `CLAUDE_CONFIG_DIR` for Claude Code. Pass an override to the launcher from Terminal or append it to the manual `serve` command. Check the connection under **查看采集来源** (View sources) at the foot of the dashboard or **采集入库** (Ingestion) in Diagnostics.

</details>

<a name="demo"></a>

## Try the offline demo

[Download the source ZIP](https://github.com/hzqroll/shift_kat/archive/refs/heads/main.zip), unzip it, and open `overview/index.html` in a browser. Keep the whole `overview/` folder together. The demo includes its own sample sessions and runs offline.

The dashboard UI is in Chinese. To try a context alert, paste **接口联调** (API integration) into the team search box. Open the matching row to see context usage, the current task, and a handoff summary you can copy into a fresh session. Select **查看这条链路** (Trace this event) to follow it through the system. In the demo, bot tests simulate delivery locally.

<a name="event-flow"></a>

## How alerts work

[![Session records flow into SQLite. Event rules update the dashboard for all sessions and queue alerts that need attention for delivery to enabled channels.](docs/assets/session-flow-en.png)](docs/assets/session-flow-en.svg)

| Alert | What triggers it | What you can do |
| --- | --- | --- |
| **Decision needed** | The client records an unanswered question or approval request. | Read the original question and options, then respond in the client that asked. |
| **Task stopped** | The client records that an error ended the current turn. | Inspect the error and the last action before deciding whether to retry. |
| **Ready for review** | The agent asks you to review its work, and ShiftKat can identify a file delivered in that turn. | Open the file, check it, and mark it as reviewed on the dashboard. |
| **Context nearly full** | Measured usage reaches **85%** of the session’s context window. A second alert fires at **95%**. | Copy the handoff summary, compact the context in the client, and start a fresh session with the summary if needed. |

An agent can keep working while a context alert is open. ShiftKat currently uses Codex samples that report both usage and effective window size in the same record. Usage must fall below **75%** before a new alert cycle can begin. Session details indicate when the source omits a start time or context capacity.

To investigate a missed alert, open **运行诊断** (Diagnostics), pick a session, and select **采集入库** (Ingestion), **事件判断** (Event rules), or **通知队列** (Alert queue). Switch between **生效配置** (Active settings) and **本次事件** (This event) to see which alerts the channel subscribes to and whether the platform acknowledged delivery. [View the diagnostics screenshot](docs/assets/diagnostics-demo.png)

<a name="notifications"></a>

## Set up notifications

| Channel | Setup |
| --- | --- |
| **macOS** | Choose **Allow** in the system prompt when you first open the paired dashboard. Use **系统提醒** (System notifications) in the upper right to check permission or send a test. The notification helper supports macOS 12 and later. |
| **DingTalk** | Under **通知渠道 → 钉钉机器人** (Notification channels → DingTalk), enter your internal app’s Client ID (AppKey), Client Secret, Robot Code, and the target group’s OpenConversationId. Add the bot to that group. |
| **Feishu** | Under **通知渠道 → 飞书机器人** (Notification channels → Feishu), enter the target group’s custom bot webhook. If the group uses signature verification, enter the signing secret as well. |

Both group channels are off by default. Choose the alert types for each group, select **启用群通知** (Enable group notifications), and save. Use **向已保存的目标群发送测试** (Send a test to the saved group) to check delivery. ShiftKat encrypts channel credentials locally. To migrate your settings, move the database and its adjacent `.channels.key` file together. [DingTalk app bot guide (Chinese)](https://open-dingtalk.github.io/developerpedia/docs/learn/bot/appbot/overview/) · [Feishu custom bot guide](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=en-US)

<details>
<summary><strong>Optional AI explanations</strong></summary>

By default, ShiftKat shows what the client recorded. Connect a Chat Completions-compatible model to summarize progress and explain the implications of a pending decision. If the model is slow or its explanation lacks supporting evidence, the dashboard shows the original question. Open **AI 判断依据** (Evidence for the AI explanation) in session details to inspect the cited records.

Stop the running service, then launch it from the terminal with these variables set. This example assumes a compatible local endpoint. Replace the model name with one your endpoint serves.

```sh
export SHIFTKAT_AI_URL='http://127.0.0.1:11434/v1/chat/completions'
export SHIFTKAT_AI_MODEL='your-model-name'
bash "Start ShiftKat.command"
```

If the endpoint requires authentication, set `SHIFTKAT_AI_KEY` in the environment. When you choose a remote model, ShiftKat sends the session evidence used for the explanation to that endpoint.

</details>

<a name="team-image"></a>

## Share a team snapshot

On the dashboard, select **生成团队工作图** (Create team snapshot). Choose the agents to include and edit the project name, roles, activities, and results you want to share. The preview captures the moment you open it, so you can review the wording while the agents carry on. Select **保存 PNG** (Save PNG) when it is ready for your group chat.

<p align="center"><a href="overview/team-preview.png"><img src="overview/team-preview.png" width="520" alt="Sample team snapshot showing migration notes ready for review alongside progress on export implementation and attachment testing."></a></p>

## Development and verification

```sh
npm run typecheck
npm test
```

To check that rereading the same events does not send duplicate alerts, replay the included synthetic fixture. After building the project, run the commands below, then repeat `replay` against the same database and compare the counts. The replay writes simulated delivery receipts locally.

```sh
mkdir -p .local
npm run -s shiftkat -- replay --db .local/replay.sqlite --input verification/fixtures/two-questions.jsonl
npm run -s shiftkat -- status --db .local/replay.sqlite
```

[Event collection and processing](src/) · [Dashboard and offline demo](overview/) · [macOS notification helper](native/macos/) · [Tests](tests/)
