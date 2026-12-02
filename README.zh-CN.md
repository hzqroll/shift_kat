<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

<h1 align="center"><img src="docs/assets/shiftkat-cover.png" alt="ShiftKat 实时哨兵 · 本地多 Agent 工作台" width="100%"></h1>

同时开着几个编码会话，最容易漏掉的是那个已经停下来等你回答的 agent。**ShiftKat** 把 Codex、Claude Code、DeepSeek Harness 和 ZCode 的本机工作记录放进一张清单。你先看到要答的问题、要验收的文件，再看其他人跑到了哪一步。

<p align="center">
  <a href="#quick-start"><strong>Mac 一键启动</strong></a> ·
  <a href="#demo">体验离线演示</a> ·
  <a href="#event-flow">查看提醒流程</a> ·
  <a href="#notifications">配置通知</a> ·
  <a href="#team-image">分享团队工作图</a>
</p>

[![20 个演示 agent 的工作台。16 个正常运行，4 个需要关注，最上方是旧登录入口保留多久的待答问题。](overview/workspace-preview.png)](overview/workspace-preview.png)

<p align="center"><sub>离线演示画面 · 20 个 agent 中有 4 件事等你处理。其余会话按客户端收起，搜索仍能找到每一个任务。</sub></p>

<a name="quick-start"></a>

## Mac 一键启动

**[下载项目 ZIP](https://github.com/hzqroll/shift_kat/archive/refs/heads/main.zip)，解压，在访达里双击 `Start ShiftKat.command`。** 浏览器会自动打开并配对到你的工作台。

首次启动需要联网。脚本优先使用已有的 Node.js 24+ 和 npm。若未安装，会在项目目录下载并校验适用于这台 Mac 的运行时，再自动装依赖和构建。自动下载支持 macOS 13.5 及以上的 Intel 和 Apple Silicon Mac。

使用时保留启动的终端窗口，关掉网页也能收到已开启的提醒。再次双击可回到已有工作台。在原窗口按 `Ctrl+C` 停止服务，下次启动会继续使用 `.local/shiftkat.sqlite` 里的工作记录。

如果已经在终端进入项目目录，只需运行这一行。

```sh
bash "Start ShiftKat.command"
```

照常在任一支持的客户端开始任务，回到「工作台」点开对应行，就能看到会话已运行多久，以及它在等你答复还是等工具返回。

<details>
<summary><strong>使用已有的 Node.js 24+ 和 npm 手动启动</strong></summary>

```sh
git clone https://github.com/hzqroll/shift_kat.git
cd shift_kat
npm ci
npm run build
mkdir -p .local
npm run -s shiftkat -- serve --db .local/shiftkat.sqlite
```

打开终端打印的完整私人配对链接。服务只监听 `127.0.0.1`。如果之前已手动启动，双击脚本会打开原来的服务。换浏览器时，可能需要用原终端的链接配对一次。

</details>

<details>
<summary><strong>支持的客户端与自定义采集路径</strong></summary>

| 客户端 | 默认读取位置 | 可以核对的记录 | 自定义参数 |
| --- | --- | --- | --- |
| Codex | `~/.codex/state_5.sqlite` 与同目录下的 `sessions/` | 轮次、工具动作、结构化提问、来源提供的上下文采样 | `--codex-db FILE` |
| Claude Code | `~/.claude/projects/` | 会话及子任务、工具回执、`AskUserQuestion` 的提问与答复 | `--claude-root DIR` |
| DeepSeek Harness（DSH） | `~/.dsh/sessions/` | v4 日志、工具调用、原生审批及对应答复 | `--dsh-root DIR` 或 `--dsh-log FILE` |
| ZCode | `~/.zcode/cli/db/db.sqlite` | 工具运行、重试、结果及轮次结束 | `--zcode-db FILE` |

Codex 和 Claude Code 也会分别读取 `CODEX_HOME` 和 `CLAUDE_CONFIG_DIR`。如需改路径，可以在终端启动脚本时传入相应参数，也可以把参数加到手动启动的 `serve` 命令末尾。工作台底部的「查看采集来源」以及运行诊断里的「采集入库」都能核对连接状态。

</details>

<a name="demo"></a>

## 先试演示

[下载源码 ZIP](https://github.com/hzqroll/shift_kat/archive/refs/heads/main.zip)，解压后用浏览器打开 `overview/index.html`。保留完整的 `overview/` 目录即可离线体验，示例数据随网页提供。

试着在团队清单搜索「接口联调」。打开这行，你会看到上下文已用多少、当前还在做什么，以及可以复制到新会话的交接摘要。点「查看这条链路」，能继续追踪这件事经过了哪些处理节点。演示中的机器人测试只在页面内模拟。

<a name="event-flow"></a>

## 一条提醒怎样产生

[![四个客户端的本机记录写入 SQLite。事件判断把会话进展送到工作台，把需要介入的事项交给独立的通知队列，再按渠道授权和订阅投递。](docs/assets/session-flow.png)](docs/assets/session-flow.svg)

| 工作台显示 | 什么会触发它 | 收到后可以做什么 |
| --- | --- | --- |
| **等你决定** | 原客户端留下尚未解决的结构化问题或审批 | 查看原题和选项，回到对应会话答复 |
| **任务已停** | 来源明确记录本轮因错误停止 | 核对失败原因与最近动作，再决定是否重试 |
| **等你验收** | agent 明确请你检查，而且能匹配到本轮的交付文件 | 打开文件核对，在工作台标为已验收 |
| **上下文将满** | 同一会话的实测占用达到 **85%**，达到 **95%** 再升级一次 | 复制交接摘要，在原客户端压缩上下文，必要时带着摘要开启新会话 |

上下文预警可以和「运行中」同时出现。当前使用 Codex 同一次采样提供的占用量与有效窗口容量，低于 **75%** 后才重新允许下一轮预警。来源缺少会话创建时间或容量时，详情会标明数据缺失。

在**运行诊断**中，选择一个会话，点「采集入库」「事件判断」或「通知队列」切换「生效配置」和「本次事件」。如果群里没出现某条消息，可以在这里核对该渠道的订阅和平台回执。[查看运行诊断截图](docs/assets/diagnostics-demo.png)

<a name="notifications"></a>

## 配置通知

| 渠道 | 如何开启 |
| --- | --- |
| **macOS 系统提醒** | 首次配对打开工作台时，在系统弹窗点「允许」。右上角「系统提醒」可检查状态、发送测试。通知助手支持 macOS 12 及以上版本。 |
| **钉钉机器人** | 在「通知渠道 → 钉钉机器人」填写企业内部应用的 Client ID（AppKey）、Client Secret、Robot Code 和目标群的 OpenConversationId，并确保机器人已加入该群。 |
| **飞书机器人** | 在「通知渠道 → 飞书机器人」填写目标群自定义机器人的 Webhook。群开启了签名校验时，再填写签名密钥。 |

两个群渠道初始均关闭。勾选希望发到该群的提醒类型，打开「启用群通知」并保存。点击「向已保存的目标群发送测试」核对收件。平台凭据加密保存在本机，密钥文件位于数据库旁，文件名以 `.channels.key` 结尾。迁移渠道配置时请一起备份数据库和密钥。[钉钉应用机器人说明](https://open-dingtalk.github.io/developerpedia/docs/learn/bot/appbot/overview/) · [飞书自定义机器人说明](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)

<details>
<summary><strong>让 AI 解释进展和待答问题（可选）</strong></summary>

默认使用原生会话证据。配置兼容 Chat Completions 的模型后，ShiftKat 会尝试把进展和待决问题的影响说清楚。模型响应慢或缺少依据时，工作台仍显示原始问题。展开会话详情里的「AI 判断依据」可核对实际引用。

先停止正在运行的服务，再在终端设置以下变量并启动。示例假定本机已有兼容接口，请将模型名替换为该服务实际提供的名称。

```sh
export SHIFTKAT_AI_URL='http://127.0.0.1:11434/v1/chat/completions'
export SHIFTKAT_AI_MODEL='你的模型名'
bash "Start ShiftKat.command"
```

接口需要鉴权时，通过环境变量 `SHIFTKAT_AI_KEY` 提供密钥。选择远程模型时，用于解释的会话证据会发送到你配置的服务地址。

</details>

<a name="team-image"></a>

## 生成一张能发到群里的工作图

在工作台点「生成团队工作图」，勾选工位，编辑要公开的项目名、角色、动作和成果。检查预览后点「保存 PNG」。预览会固定在打开的那一刻，后台会话继续更新也不会改变准备分享的画面。

<p align="center"><a href="overview/team-preview.png"><img src="overview/team-preview.png" width="520" alt="团队工作图样例，迁移说明在等验收，导出实现和附件回归分别显示自己的进展。"></a></p>

## 开发与验证

```sh
npm run typecheck
npm test
```

要单独验证「重复读取同一批事件只产生一份提醒」，可以用随仓库提供的合成样例回放。在完成构建的项目中执行下面的命令，再次对同一数据库运行 `replay` 即可比较计数。回放仅写入本地模拟回执。

```sh
mkdir -p .local
npm run -s shiftkat -- replay --db .local/replay.sqlite --input verification/fixtures/two-questions.jsonl
npm run -s shiftkat -- status --db .local/replay.sqlite
```

[采集与判断源码](src/) · [网页和离线演示](overview/) · [macOS 通知助手](native/macos/) · [自动化测试](tests/)
