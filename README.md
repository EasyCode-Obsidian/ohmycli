# ohmycli · Token-efficient AI CLI

**简体中文** · [English](./README.en.md) · [下载](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest) · [快速开始](#快速开始) · [免密钥演示](#免密钥演示) · [实测数据](#token-效率基准) · [新手任务](https://github.com/EasyCode-Obsidian/ohmycli/contribute) · [MIT](./LICENSE)

![ohmycli 在本地扫描一万条退款记录，找到两笔 R-204，合计 168.30 元](./assets/context.svg)

**查完一万行数据，不必把一万行都发给模型。** ohmycli 是一款通用 AI 终端助手。你可以用它核对文档、分析 CSV、起草文稿、排查代码，或接着上次的对话继续工作。

查条款时，它提取原文和例外；算总额时，它可以在本地扫完整张表；追问时，它会检查文件是否变动，再复用已有内容。支持 OpenAI、Anthropic、Gemini 和兼容接口，可通过 MCP 接入外部工具。

> 在[同一模型的 15 项混合任务对照](#token-效率基准)中，两组均通过 **15/15**。相比全量传输，按需组装用量从 69,716 降至 43,312 个 Token，**总用量减少 37.87%**。实际节省取决于任务。

## 免密钥演示

想先看模型到底收到了什么？安装 Node.js 24+ 和 Git 后，运行下面的示例。只想直接使用助手，可以跳到[快速开始](#快速开始)。

```sh
git clone https://github.com/EasyCode-Obsidian/ohmycli.git
cd ohmycli
npm ci
npm run demo:context
```

演示在临时目录生成 10,000 条虚构记录，用模拟接口捕获实际组装的请求。你会看到 **2 条匹配、合计 168.30**，以及全文和汇总两种方案的文件 Token 估算。测试还会检查两笔原始金额没有出现在请求消息里。它不调用真实模型，估算值不代表整轮计费用量。

[查看演示源码](https://github.com/EasyCode-Obsidian/ohmycli/blob/main/test/context-cost.test.ts) · [了解上下文选择](https://github.com/EasyCode-Obsidian/ohmycli/blob/main/src/context-cost.ts) · [工作流演示](#一张工单三种读法) · [权限与隐私](#权限与隐私) · [参与贡献](./CONTRIBUTING.md)

## 一张工单，三种读法

一位企业客户发来两个问题：**「我的订单能部分退款吗？工单 R-204 到底登记了多少钱？」** 你手里有一本服务手册、一张退款明细表，还有一封等着回复的邮件。

### 先查规则，连同例外一起读

> 根据 服务手册.md 的「企业订单」一节，客户能申请部分退款吗？请列出例外。

ohmycli 定位到指定章节，把下面的「例外」小节也带上。这样，模型既能看到「支持部分退款」，也能看到「已核销订单需人工复核」，不用顺带读完后面的故障排查指南。

### 再核金额，逐行扫描留在本地

> 根据 refunds.csv，计算 SUM(amount) WHERE ticket=R-204

示例表里有 10,000 条记录。第一笔 128.80 元在第 32 条，第二笔 39.50 元在最后一条。ohmycli 在本地扫完整张表，找到两笔记录，按十进制求和。**交给模型的是表头和汇总结果，而非一万行明细。**

<details>
<summary>查看模型收到的汇总片段：10,000 条记录 → 2 条匹配 → 168.30 元</summary>

下面是用示例数据运行上下文组装后，文件信息中的 `selection` 字段：

```json
{
  "kind": "aggregate",
  "complete": true,
  "dataRows": 10000,
  "column": "ticket",
  "value": "R-204",
  "count": 2,
  "field": "amount",
  "sum": "168.30"
}
```

这种本地计算适用于格式规整的 CSV / TSV，支持按单列等值筛选后执行 `SUM` 或 `COUNT`。遇到复杂条件或不规则数据，助手可以改用文件工具继续核对。

</details>

### 最后核对全文，写出可以发给客户的回复

> 请通读 服务手册.md 全文，检查其他章节有没有补充或修订退款规则。
>
> 把核对后的规则和登记金额写成一封简短的回复。区分「已登记」和「已到账」，不要承诺到账时间。

当问题从「这一节怎么说」变成「整本手册有没有例外」，ohmycli 会扩大读取范围。在窗口允许时，它会直接提供全文。**省下的是无关内容和重复传输，该核对的原文仍然要读。**

## 为什么选择 ohmycli

### 让长任务跨过上下文窗口

一份方案从访谈记录写到交付稿，中间会有很多轮讨论。ohmycli 会整理已经完成的工作，保留仍然有效的指令，并把原始对话和工具结果留在本地供回查。关掉终端，明天用 `ohmycli resume --last` 接着做。

想找客户当时的原话？用 `/history 交付日期` 搜索完整记录。需求变了？用 `/instructions` 找到旧要求，再用 `/replace <指令ID> <新要求>` 明确替换，不必另开会话把项目重讲一遍。

### 复用读过的内容，识别已经过期的内容

上一轮刚读过的文件，如果原文仍在上下文中，ohmycli 会先核对文件是否有变化，再决定能否复用。你在编辑器里改了报价、同事更新了说明，旧摘录就会被标记为过期，助手可以重新读取最新内容。

写代码时，这套机制也能沿着函数定义、导入关系、调用位置和相关测试查找上下文。你可以先问「折扣为什么算了两次」，再让它修复并跑测试。用 `/changes` 查看改动，`/diff <编号>` 检查差异，`/undo <编号>` 撤销指定文件改动。

### 简单问题轻装上阵，复杂任务按需调用工具

润色一封邮件，不需要把整套开发工具的说明都塞进请求。ohmycli 会为普通对话和资料阅读精简工具列表；当你要落笔改文件、执行命令或运行测试时，再按任务和权限提供相应工具。

### 让模型问对问题，也让你决定界面怎么长

做一份调研简报，模型可以先用 `askUserQuestion` 确认受众、渠道和口吻。你能逐项选择、补充、跳过或取消；答复不是操作授权。在全屏界面输入 `/addons` 管理工具和布局，`Ctrl+L` 可随时切回默认布局。

通过 `@ohmycli/sdk` 注册问卷统计、知识检索等工具，通过 `@ohmycli/ui` 编写表单、图表或替换整个终端布局。默认按需发现插件工具，图表留在本地，模型只收到工具选定的数据与归档引用。

用 `defineCommand` 注册带别名、参数校验和 Tab 补全的斜杠命令。例如，简报插件的 `/ol 季度调研` 会生成可编辑的提纲请求，确认发送前不调用模型。输入 `/help ol` 查看用法。

[插件开发指南](docs/addons.md) · [简报工作台示例](examples/briefing/src/index.tsx) · 源码构建后可直接试用，无需单独安装 SDK。仅信任你审核过的插件，Node 子进程不是安全沙箱。

### 主任务继续跑，旁边随时问

主线程正在核对一份报告，你想知道它已经检查了哪些数据。输入 `/btw 核对到哪一步了？`，同一个模型会在侧栏单独回答，不必暂停主任务。按 `Ctrl+O` 查看主线程的计划、可见输出、工具状态和模型接口提供的公开推理摘要。没有摘要时只展示已有进展。

侧聊默认不回写主对话。想提醒主线程复核某一项？按 `Ctrl+N` 编辑最近的侧聊回答，或在侧栏输入 `/notify 请单独核对退款总额`。检查内容后按 Enter，消息才会进入主线程队列；Esc 取消。每次侧聊提问都是独立的模型请求，`/metrics` 会单独标注。

### 把一次对话变成每天都能用的工作流

比如，每周五都要把各组的进度记录合成一份周报。先在全屏界面里试出满意的格式，把写作规范放进指令包，再用 `ohmycli exec` 把这项工作接进脚本：

```sh
ohmycli exec "对照 研发.md 和 运营.md，按已交付、待确认、下周计划整理周报。日期有冲突的地方单独标注。" --permission-mode readonly
```

同一套流程可以配合不同模型使用。用 `/models` 管理接口，把更复杂的流程做成技能，或通过 MCP 接入外部工具。默认权限下，改文件、执行命令和调用自定义外部工具都需要你的授权。

### 联网查证与深度调研

配置支持工具调用的模型后，直接提问，无需额外的搜索密钥、MCP 配置或自建服务。例如：

- “查一下 GitHub CLI 最新稳定版和发布时间，附官方链接。”
- “深度调研两家博物馆的入场政策，用中英文资料交叉核对，列出不确定项。”

客户端通过 Parallel 和 Exa 的官方 MCP 接口检索，不抓取搜索引擎的结果页。普通搜索优先使用 Parallel，失败时尝试 Exa。深度调研会并行查询两个索引、去重并优先阅读不同站点的原文；模型可继续补查、定位段落和引用链接。时效性查询会跳过本地结果缓存。工具详情区分索引摘要、原站正文和读取时间，更多结果可从归档证据中读取。

搜索依赖第三方免密钥服务和当前网络，可能限流或不可用。读取时间不是发布时间，网页也可能更新滞后。原站不可读时会标明限制，不把搜索摘要当作实时核验。需要登录、运行脚本或直接解析 PDF 的页面可能无法读取。

### 看清每一轮的 Token 花在哪里

输入 `/context` 看上下文怎么组成，`/metrics` 看整轮请求的实际用量，`/stats` 看会话累计消耗和响应速度。一次回答背后如果调了多次工具，你可以看整轮合计，而不只看最后一次请求。

## Token 效率基准

一组把完整材料发给模型，另一组由 ohmycli 按需组装。任务覆盖问答、写作、文档检索、表格统计、代码阅读和多轮对话。两组成绩都是 **15/15**，ohmycli **少用 26,404 个 Token**。

| 指标 | 全量传输 | ohmycli 按需组装 | 变化 |
| --- | ---: | ---: | ---: |
| 总 Token 用量 | 69,716 | 43,312 | **减少 37.87%** |
| 输入 Token | 69,285 | 42,631 | **减少 38.47%** |
| 未缓存输入 Token | 56,569 | 28,805 | **减少 49.08%** |
| 每万 Token 通过的任务数 | 2.15 | 3.46 | **提升 60.96%** |

**如果绕过 CLI，直接把材料发给模型呢？** 其中 13 项任务还做了不带 CLI 系统提示词和工具定义的对照。直接发送完整材料用了 49,374 个 Token，ohmycli 用了 35,184 个，**减少 28.74%**。

总用量按模型服务返回的输入和输出合计，包含工具调用引发的追加请求。Token 效率按「通过任务数 ÷ 总 Token 用量」计算。整组数据包含用量增加的任务，节省主要来自长文档检索和表格统计。

## 快速开始

### 1. 选择安装方式

**便携版**：内置 Node.js，不需要额外安装 npm 或 Git。在 [Releases](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest) 中按下表找对应文件，用同一版本的 `SHA256SUMS.txt` 校验。如果该版本没有你的便携包，请使用下方三端通用的 `ohmycli.tgz`。

| 系统 | x64（Intel / AMD） | ARM64 |
| --- | --- | --- |
| Windows | [下载 ZIP](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest/download/ohmycli-windows-x64.zip) | — |
| macOS 13.5+ | `ohmycli-macos-x64.tar.gz` | `ohmycli-macos-arm64.tar.gz` |
| Linux（内核 4.18+、glibc 2.28+） | `ohmycli-linux-x64.tar.gz` | `ohmycli-linux-arm64.tar.gz` |

**Windows**：完整解压 ZIP，把要处理的文件夹拖到 `ohmycli.cmd` 上。首次使用会打开配置向导。

**macOS / Linux**：在终端运行 `uname -m` 确认架构。在下载目录执行以下命令，将示例文件名和工作区路径换成自己的。保留整个解压目录，启动器依赖同目录下的运行时和程序文件。

```sh
tar -xzf ohmycli-linux-x64.tar.gz
./ohmycli/ohmycli --version
./ohmycli/ohmycli -C "$HOME/Documents"
```

如果 macOS 提示无法验证来源，请优先使用下面的 npm 安装方式。Linux 便携包不适用于仅支持 musl 的发行版。

**Windows / macOS / Linux 命令行安装**：准备好 **Node.js 24 或更高版本**和 npm，直接安装预编译包，无需克隆仓库或登录 npm：

```sh
npm install -g https://github.com/EasyCode-Obsidian/ohmycli/releases/latest/download/ohmycli.tgz
ohmycli --version
```

再次运行安装命令即可更新。也可以从 [Releases](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest) 下载 `ohmycli.tgz` 和 `SHA256SUMS.txt`，校验后在下载目录运行 `npm install -g --offline ./ohmycli.tgz`。离线安装不需要下载依赖，使用远程模型仍需连接对应的服务。

<details>
<summary>开发者：从源码构建</summary>

```sh
git clone https://github.com/EasyCode-Obsidian/ohmycli.git
cd ohmycli
npm ci
npm run build
npm install -g .
ohmycli --version
```

安装 PowerShell 7.4+ 和 `tar` 后，运行 `npm run release:pack` 在 `release/` 生成五个便携包、通用 `ohmycli.tgz` 和 `SHA256SUMS.txt`。只构建当前平台时用 `npm run release:pack -- -NativeOnly`。首次打包需要联网下载运行时和许可证。

</details>

### 2. 在工作目录配置模型

便携版用户直接按向导操作。通过 npm 安装的用户，请切换到资料或项目所在的目录，运行下面的命令。当前目录就是工作区，不需要 Git 仓库。

```sh
ohmycli setup
```

1. 按服务商支持的协议选择接口，填写名称、API Base URL 和 API Key。
2. 在模型 ID 一栏输入 `/models`，从接口返回的列表中选择模型。也可以直接填写模型 ID。
3. 确认上下文和权限设置，保存配置。首次使用可以保留默认值。

支持 OpenAI Responses（`responses`）、OpenAI Chat Completions（`chat`）、Anthropic Messages（`claude`）和 Google Gemini（`gemini`），也可以接入兼容这些协议的服务。

向导中的连接测试会发起一次真实模型请求，可能产生费用。只想检查本地配置时，运行 `ohmycli doctor`。

### 3. 开始对话

配置完成后可以直接进入聊天。下次使用时，便携版按上面的方式打开同一个工作目录；通过 npm 安装的用户在工作目录运行：

```sh
ohmycli
```

如果你还在源码目录，直接拿这份 README 试试，不需要另外准备文件：

> 根据 README.md 的「Token 效率基准」一节，解释为什么节省率和效率提升率是两个不同的数字。

回答后输入 `/metrics`，查看模型请求次数、输入与输出 Token，以及服务商返回的缓存数据。

## 持久执行与目标验收

**不用反复输入「继续」。** 在任何已配置的模型接口上，ohmycli 都能管理执行进度。比如你可以直接输入：

```text
/goal 核对三份月报，逐笔列出金额差异和来源，最后核算差额合计
```

模型交回答案后，CLI 会单独发起一次**不带工具的验收请求**，让同一模型对照用户要求、候选答案、任务计划和近期工具结果摘录逐项检查。未满足的条件会带回主对话继续执行，不会伪造成新的用户指令。遇到审批被拒、缺少用户答复、验收格式无效或多次没有进展时会停下来。验收是模型判断，不能代替独立测试或人工核对。

| 操作 | 用途 |
| --- | --- |
| `/goal <目标>` | 只对这个目标持续执行，不改变工作区默认模式 |
| `/goal status` 或 `/state` | 查看执行轮数、验收项、证据、阻碍和截止时间 |
| `/goal pause`、`/goal resume [补充说明]` | 暂停并保存进度，或补充信息后继续 |
| `/goal stop` | 结束目标，不撤销已经执行的操作 |
| `/persistent on`、`/persistent off` | 为工作区的新任务开启或关闭自动验收与续跑，默认关闭 |

也可以从命令行开始。脚本模式将验收通过的答案写入标准输出，进度和用量写入标准错误。第二个终端可以查询、请求暂停或停止；原进程退出后再恢复：

```sh
ohmycli goal "分析销售数据，列出三个异常并注明原始行号"
ohmycli goal status --session <ID>
ohmycli goal pause --session <ID>
ohmycli goal resume "忽略已标记为退款的订单" --session <ID>
```

**这是客户端执行，不是后台托管。** 每个执行窗口最长 24 小时，含工具和审批等待。压缩上下文、自动续跑和提前暂停不重置截止时间；到期后需手动恢复。关闭终端不会继续工作，重新打开原会话后用 `/goal resume` 继续。验收和续跑会额外消耗 Token，计入 `/metrics` 与 `/stats`；自动续跑沿用同一轮输入额度、请求超时和权限规则。使用 `--persistent` 只对本次命令启用。

## GPT 与 Claude 的推理模式

在 `/settings` → **模型与请求** 中选择速度和推理强度。默认跟随服务端，不主动请求付费加速。**加速和长时间推理可能增加费用**，是否可用取决于模型、账号权限和网关。

| 接口 | 加速档位 | 推理选项 |
| --- | --- | --- |
| GPT · Responses | Fast、Ultrafast | 推理强度、原生持久推理（二选一） |
| GPT · Chat Completions | Fast | 推理强度 |
| Claude · Messages | Fast | 自适应思考、推理强度 |

输入 `/speed fast` 或 `/speed ultrafast` 请求加速，`/speed auto` 恢复默认。命令和设置保存在当前工作区；只想临时使用时，给启动命令加参数：

```sh
ohmycli --fast
ohmycli --ultrafast
ohmycli exec --persistent "核对这批报表，逐项查证异常并整理结论"
ohmycli exec --speed auto --no-persistent --effort medium "总结今天的会议记录"
```

`/metrics` 显示请求档位与服务端回报的实际档位，例如 `fast → priority`。未回报显示「未确认」，不按请求档位假定生效。标题、连接测试和 BTW 侧聊不使用这些主任务模式。

只有 `/persistent native` 或 `--native-persistent` 才会在支持该能力的 Responses 接口上请求实验性的原生时钟和单轮 24 小时截止时间，代替推理强度。网关未确认截止时间时，不会执行该回复中的工具。普通 `/persistent on` 和 `/goal` 不要求模型支持这些专有字段。

## 查看用量与调整压缩

`/metrics` 显示模型服务返回的输入、输出和缓存读写数据。`/stats` 显示会话累计用量、逐轮和平均首字延迟（TTFS）及输出速度（TPS）。完整历史的 Token 数是本地估算值，不能代替真实对照测试。

在脚本中，用 `ohmycli sessions` 找到会话 ID，再用 `ohmycli stats --session <ID>` 导出 JSON。对比不同策略时，先检查 `usageComplete`，再核对 `inputTokens`、`outputTokens` 和 `cacheReadRatio`。

默认按 **128K** 的模型窗口规划上下文，自动压缩阈值为**有效输入上限的 80%**。有效输入上限已扣除输出和安全预留。运行 `ohmycli budget` 可以查看生效值。

如果模型实际支持 256K 窗口，想在输入达到上限的 75% 时开始整理，可以这样设置：

```sh
ohmycli config set modelContextTokens 256k
ohmycli config set compressionThreshold 75%
```

这些设置只影响本地如何组织请求，不会扩大模型本身的窗口。

## 更多用法

<details>
<summary>任务示例、脚本调用、会话管理和快捷键</summary>

| 任务 | 可以这样问 |
| --- | --- |
| 写作与校对 | 把 `产品介绍.md` 改写成面向新用户的短文，保留原文里的数字和限制条件。先给我看草稿。 |
| 文档核对 | 对比 `初稿.md` 和 `定稿.md` 的退款条款，逐条引用发生变化的原文。 |
| 数据分析 | 按渠道汇总 `订单.csv` 的月销售额，单列退款和缺失金额，说明计算口径。 |
| 编程 | 找出导入功能的入口，解释空行为什么会导致报错，再给出最小修改方案。 |

**只跑一次任务**，用 `exec`。例如，在含有 `会议纪要.md` 的目录里运行：

```sh
ohmycli exec "从 会议纪要.md 提取待办、负责人和截止日期，未提及的字段标为待确认。" --permission-mode readonly
```

回答写到标准输出，日志和用量统计写到标准错误，方便在脚本里单独保存回答。

**继续之前的工作**，在原工作区运行：

| 命令 | 用途 |
| --- | --- |
| `ohmycli resume --last` | 继续当前模型接口下最近的会话 |
| `ohmycli sessions` | 列出已保存的会话和 ID |
| `ohmycli resume <ID>` | 打开指定会话 |
| `ohmycli chat` | 使用逐行对话，不进入全屏界面 |
| `ohmycli --help` | 查看完整命令和选项 |

默认使用当前目录，也可以用 `-C` 指定工作区，例如 `ohmycli -C ./notes`。

### 全屏界面

| 输入或快捷键 | 操作 |
| --- | --- |
| `/new` · `/sessions` · `/history 关键词` | 新建会话、打开历史会话、搜索对话内容 |
| `/btw` · `/btw 问题` | 打开侧聊或直接提问；Tab 切换主、侧输入，Esc 退出侧聊 |
| 侧聊 `Ctrl+O` · `Ctrl+N` · `Ctrl+C` | 查看主线程动态、起草通知、停止侧聊生成 |
| `/btw clear` | 清空当前会话的侧聊记录，不影响主对话 |
| `/models` | 管理或切换模型接口 |
| `/settings` · `Ctrl+T` | 调整设置，管理技能、指令包和 MCP 服务 |
| `/changes` · `/diff 编号` · `/undo 编号` | 查看文件改动、检查差异、撤销指定改动 |
| `Ctrl+J` 或 `Alt+Enter` | 输入多行消息 |
| `Ctrl+B` · `Ctrl+O` | 切换侧栏、展开或收起对话详情和工具结果 |
| `/help` · `/exit` | 查看帮助、退出对话 |

界面支持简体中文和英语，默认跟随系统。用 `ohmycli --lang zh` 或 `ohmycli --lang en` 临时切换，也可以在设置中保存偏好。

</details>

## 权限与隐私

按 `Ctrl+T` 或输入 `/settings`，在 **权限 → 权限模式** 中切换当前工作区的模式。也可以通过 `ohmycli setup` 配置，或用 `--permission-mode` 临时指定运行模式。

切换模式会清除已记住的授权，启用完全访问需要二次确认。标准审批下可以选择 **清除已记住的授权**，让之前允许的操作重新请求审批，无需切换模式。

| 模式 | 行为 |
| --- | --- |
| `standard`（默认） | 修改文件、执行命令和调用自定义外部工具前需要批准。非交互运行时，未获授权的操作会被拒绝。 |
| `readonly` | 允许查阅资料，禁止修改工作文件、执行命令和调用外部工具。仍会在本地记录会话。 |
| `full-access` | 自动批准可用工具的操作。仅在可信环境中使用。 |

**联网搜索默认开启，`readonly` 下禁用。** 标准模式下，识别到联网或时效性需求时无需额外确认。模型生成的查询词会发送给 Parallel 或 Exa，客户端可能直接访问公开 HTTPS 原站。请勿在查询词中包含敏感信息。可在 `/settings` → 工具与执行中关闭，或运行 `ohmycli config set webSearch false`，改为 `true` 可重新开启。

审批机制不是系统沙箱。关闭内置搜索不会阻止模型接口、自定义工具或已授权命令联网。命令以当前系统用户的身份运行。即使在只读模式下，提问和任务相关的文件内容也可能发送到你配置的模型服务。

**不要提交或分享 `.ohmycli/`。** 这个目录默认保存在工作区内，包含模型接口、凭据、权限和会话记录。`credentials.env` 中的密钥仅经过编码，未加密。使用 Git 时，请将 `.ohmycli/` 加入工作区的 `.gitignore`。

## 开源许可

ohmycli 采用 [MIT 许可证](./LICENSE)。
