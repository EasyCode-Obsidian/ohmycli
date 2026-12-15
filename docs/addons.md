# ohmycli 插件开发指南

[English](addons.en.md) · [模型工具 SDK](../packages/sdk/index.ts) · [UI SDK](../packages/ui/index.ts) · [完整示例](../examples/briefing/src/index.tsx)

## 五分钟试用

需要包含插件运行时的 CLI。使用源码时在仓库根目录运行 `npm ci`、`npm run build`，将下文的 `ohmycli` 换成 `node dist/cli.js`。下面的开发命令不需要模型或 API Key，也不需要从 npm 安装两个 SDK。

```sh
ohmycli addon create sample full ts
ohmycli addon build sample
ohmycli addon validate sample
ohmycli addon dev sample /sample
ohmycli addon pack sample
ohmycli addon install ./sample/local.sample-1.0.0.tgz
ohmycli addon info local.sample
```

`dev` 在交互终端监听 `src`，按 Ctrl+C 退出后继续。用 `ohmycli addon dev sample sample_greet '{"name":"Ada"}'` 预览工具；Windows 若命令包装器吞掉引号，请用 `node dist/cli.js` 运行。开发预览可以交互、输出组件和估算工具说明的 Token 数，不连接真实工作区服务，不能替代类型检查。**build 和 dev 会执行本地作者代码。不要用它们检查不信任的下载。** `validate` 只检查清单和已有产物。

安装默认不启用。检查 `info` 显示的目录中的 `addon.json` 和入口 JS，核对权限、来源和摘要。确认可信后执行安装结果中的 `ohmycli addon trust local.sample <完整摘要>`（用 64 位十六进制摘要替换占位符）。运行 `ohmycli`，输入 `/sample` 打开卡片。若界面已开，用 `/addons reload` 刷新。直接在对话里提到 `sample_greet` 可让模型看到工具。

## 做一个简报工作台

复制仓库中 `examples/briefing` 到一个新的 `briefing` 文件夹。运行 `ohmycli addon build ./briefing`、`ohmycli addon install ./briefing` 并按上述步骤审核、信任。进入全屏界面，按 Ctrl+R 或输入 `/brief 季度调研`。编辑主题和受众、选择格式，再点预览，插件会用宿主的问答框确认语气。这个流程不调用模型。对话中还可以请模型用 `survey_summary` 统计问卷选项。它将前五项给模型、柱状图给用户、完整计数留作归档。

## 开发与分发

- `addon create <目录> [tool|command|ui|theme|full] [ts|js]` 支持交互创建。目录名用小写字母开头，后接字母、数字、短横线或下划线。改名时同时修改清单和默认导出的 ID，例如 `studio.reports`。`ohmycli.*` 保留给内置插件。
- 清单必需字段为 `id`、`name`、`description`、`version`、`apiVersion: "1"`。开发时设置 `source` 与 `permissions`。`build` 把依赖打进一个 Node 24 ESM 文件，生成 `main`、`contributes` 和 SHA-256 摘要。SDK 由宿主提供，不要打包 Ink 或 React 实例。入口最多 8 MiB；资源需内联或通过宿主服务获得。
- 两个 SDK 是 npm 工作区包。编辑器需要类型时，在源码仓库运行 `npm pack -w @ohmycli/sdk`、`npm pack -w @ohmycli/ui`，再在外部插件目录用 `npm install -D <SDK压缩包路径> <UI压缩包路径>` 安装本地产物。无需假设它们已在公共仓库发布。TSX 配置 `jsx: "react-jsx"`、`jsxImportSource: "@ohmycli/ui"`。类型检查与打包是两步。
- `addon pack <目录>` 仅包含清单和入口文件。`addon install` 接受已构建目录、这种 tgz 或公共 npm 包名（可加 `@x.y.z` 或 `@latest`）。npm 包必须含 `package/addon.json` 和打包后的入口；不会跑安装脚本。用 `-C <工作区>` 指定目标，`--scope user` 改为用户级安装。
- `addon list` / `info <id>` / `doctor` 查看状态、目录、摘要、冲突和待信任项。`enable` / `disable` 切换已信任项。`set <id> <key> <value>` 按默认值类型解析字符串、布尔或数字。`update [id]` 重读安装来源，`remove <id>` 移出加载目录。更新和移除会将原目录重命名为隐藏备份，不删除开发源码或设置。

## 内置侧聊 ohmycli.btw

全屏界面输入 `/btw`（或单独输入 `btw`）打开，`/btw 问题` 直接提问。它默认启用，可在 `/addons btw` 中停用。侧聊不注册模型工具；第三方命令和别名不能占用 `btw`。宽屏右侧并排显示，窄屏用 Tab 在两个窗口间切换。侧聊使用标准布局，关闭后恢复插件布局。审批与用户提问优先。

- `Ctrl+O` 切换主线程动态，滚轮或 PgUp/PgDn 翻阅。侧聊提问只向当前模型发送问题、有限的侧聊历史和脱敏的主线程快照，包括任务、可见消息、公开推理摘要（若有）及工具名、目标路径和结果状态等；不复制私有回放、完整工具输出或系统指令。
- `Ctrl+N` 起草通知，默认取输入框内容或最近的侧聊回答。也可输入 `/notify 内容`，核对后再按 Enter。通知带 `[BTW]` 标记，走现有用户消息队列和权限流程；空闲时启动新一轮，运行中在下一个安全边界处理，尚未开始的工具可能会取消。侧聊本身不能执行工具或自动发送通知。
- `Ctrl+C` 停止侧聊生成；关闭、切换会话或停用插件也会中止未完成请求。完成的侧聊保存在当前会话库的独立表中，界面显示最近 30 轮。`/clear`（侧栏内）或 `/btw clear` 清空侧聊；已发给主线程的通知及用量记录不随之删除。删除主会话会关联删除侧聊。

## 斜杠命令 API

`ohmycli addon create hello command ts` 创建不带工具或 UI 的命令插件。用 `ohmycli addon dev hello /hello Ada` 预览。启用后，`ohmycli addon commands` 列出插件命令；在全屏界面或 `ohmycli chat` 输入 `/help hello` 或 `/hello --help` 查看帮助，不执行插件代码。命令由用户触发，不占模型工具列表。

```ts
import { defineAddon, defineCommand, draftPrompt, z } from '@ohmycli/sdk';

export default defineAddon({
  id: 'studio.outlines',
  commands: [defineCommand({
    name: 'outline', aliases: ['ol'], title: 'Draft an outline / 起草提纲',
    description: 'Prepare a message for review', usage: '<topic> [--short]',
    examples: ['/ol "Annual review" --short'], completions: ['Annual review', '季度调研'],
    input: z.object({ positionals: z.array(z.string()).min(1), flags: z.record(z.string(), z.union([z.string(), z.literal(true)])) }),
    execute(raw, { i18n }, { positionals, flags }) {
      const format = flags.short ? i18n.t('三点提纲', 'Three bullets') : i18n.t('提纲', 'Outline');
      return draftPrompt(format + ': ' + positionals.join(' '));
    },
  })],
});
```

- `name` 和 `aliases` 不含斜杠，不区分大小写，不能占用内置命令或其他启用插件的名称。`keybindings` 可绑定正式名或别名。`usage` 是参数提示，`<...>` 表示需要参数，`[...]` 表示可选。在全屏界面输入 `/ol 季` 后按 Tab 补全，Enter 执行当前输入。`completions` 匹配整个参数前缀，不触发插件进程。
- 兼容 `execute(raw, context)`；第一参保留参数内部空格和换行。第三参默认是 `{ name, invokedAs, source, raw, argv, positionals, flags }`，来源为 `tui`、`chat`、`shortcut` 或 `preview`。可选的 `input` 会对第三参进行 Zod 解析，回调收到推断出的结果。仅需解析参数时可导入 `parseCommandArguments(raw)`。
- 用单引号、双引号或反斜杠转义空格来组合参数。`--short` 是布尔标志，`--to="Team A"` 是字符串，重名取最后一个值，`--` 后按位置参数处理。不会执行 Shell 或展开变量。`--help` 单独出现时由宿主处理。
- 返回字符串直接本地显示，返回 `undefined` 不打开页面，返回 UI 组件需 `ui` 权限（文本聊天仅预览）。`draftPrompt(text)` 在全屏界面填入可编辑草稿，不自动发送、不能是另一条斜杠指令。已有其他草稿时只展示结果，不覆盖输入；文本聊天仅打印。`context.signal` 可用于响应取消。

## 模型工具

```ts
import { defineAddon, defineTool, z } from '@ohmycli/sdk';

export default defineAddon({
  id: 'studio.reports',
  tools: [defineTool({
    name: 'count_topics', description: 'Count distinct topic labels.',
    activation: 'auto', keywords: ['话题统计', 'topics'],
    input: z.object({ topics: z.array(z.string()) }).strict(),
    execute({ topics }) { return { model: { distinct: new Set(topics).size } }; },
  })],
});
```

输入用对象 Schema，运行时再次校验。普通返回值直接交给模型；结构化结果用 `{ model, display?, artifacts? }`。`display` 需要 `ui`，可直接返回 UI 树，也可用 `{ component, props }` 对应 `renderers`。`artifacts` 需要同名权限，格式是 `[{name,data}]`。界面树单独保存，不作为工具正文送回模型。归档仍可经工具检索，**不要当成私密存储**。

| activation | 默认按需模式 |
| --- | --- |
| `lazy`（默认） | 用户点名或模型用 `tools_discover` 搜索时加入后续请求 |
| `auto` | 在 lazy 基础上按工具名、关键词与能力标签匹配当前任务 |
| `always` | 接收用户请求时主动加入 |
| `manual` | 用户需明确写出完整工具名，不参与模糊发现 |
| `disabled` | 不注册 |

关闭按需模式会公开除 manual 和 disabled 外的全部可用工具。发现只提供 Schema，不代表授权。`capabilities` 是搜索标签，不是清单权限。工具、命令、快捷键和整套布局不能与已启用插件冲突。

## 提问与宿主服务

```ts
const result = await context.askUserQuestion({ questions: [{
  id: 'audience', type: 'single', question: '简报给谁看？',
  options: [{ label: '团队', recommended: true }, { label: '客户' }],
  allowCustom: true,
}] });
if (result.status === 'answered') context.progress(String(result.answers.audience));
```

一批 1–12 题，支持 `single`、`multiple`、`text`，每题 ID 唯一，最多 24 个选项。返回 `answered`、`skipped`、`cancelled` 或 `unavailable`；多选是字符串数组，跳过的题无键。方向键选择，空格多选，Enter 下一题或提交，Shift+Tab 返回，Ctrl+S 跳过，Esc 取消。文本终端用逗号分隔编号，留空跳过，`/cancel` 取消。没有交互终端时不等待。模型单独调用 `askUserQuestion` 时暂停推理，同批其他工具不会执行。提问不授予权限，不要索取密码或密钥。

| 清单权限 | 回调中的 context 服务 |
| --- | --- |
| `interaction` | `askUserQuestion`、`ui.select` |
| `workspace.read` / `workspace.write` | `workspace.read(path)` 返回 text/hash；`workspace.write(path, content, expectedHash)` 用 null 新建，覆盖需原哈希 |
| `command.execute` | 经 `tools.call` 调用可用的 `command_run`；文件、Git、记忆等仅支持宿主允许的工具子集 |
| `network` | `network.get(url)` 读取公共网页正文，受联网开关和审批约束 |
| `memory.read` / `memory.write` | `memory.search` / `memory.save` |
| `context.write` / `artifacts` | `context.add`、`artifacts.save` / `artifacts.read` |
| `storage` / `session.read` | 按工作区和插件隔离的 `storage.get` / `storage.set`、`session.current` |
| `commands.read` | `commands.list()` 列出宿主和启用插件的命令元数据，不授予调用权限 |
| `instructions.read` | `instructions.active()` 读取当前会话有效用户指令；`instructions.packs()` 和 `instructions.readPack(name)` 列举并读取启用的指令包（含声明的片段，已脱敏），不能修改 |
| `events` | 已激活实例用 `events.on` 观察 `turn.start`、`tool.end`、`turn.end`；不要在事件回调中调用宿主服务 |
| `ui` / `ui.layout` / `ui.theme` | 组件、提示、整套布局与主题 |

用 `permissions.request` 请求已声明能力的确认，不会自动绕过工具审批。宿主 RPC 请逐个 await，检查 `signal` 响应取消。`settings`、`i18n.t(中文, 英文)`、`progress`、`logger` 可用于配置、本地化和诊断。首次调用前执行 `activate`，正常卸载调用 `deactivate`；有静态视图或 `activationEvents: ["onReady"]` 的插件在全屏界面启动时激活。子进程单次只处理一个操作，等待宿主期间暂停 60 秒超时。

## 界面与布局

`@ohmycli/ui` 是可序列化的声明式 JSX，不是任意 React 组件或浏览器 DOM。用 `Column`、`Row`、`Grid`、`Card`、`Table`、`Markdown`、`BarChart` 等组织内容。用 `defineCommand` 返回表单、为 `Input` / `Select` 设置唯一 `id`，`Button action="save"` 在插件进程触发 `onAction(action, values, context)`。返回新树替换当前页面，也可调用 `context.ui.show` 或 `context.ui.toast`。聊天记录中的工具卡片是只读快照。

- `views` 支持 `header`、`sidebar`、`chat`、`composer`、`statusBar`、`settings`、`panel`、`modal`、`page`、`layout`。普通插入区域最多占三行。`/addons open <id> [slot]` 打开已注册页面。
- 整套布局声明 `ui` 和 `ui.layout`。使用 `<Host slot="main" />` 保留对话、编辑器和状态栏，或分别放置 `header`、`sidebar`、`chat`、`composer`、`statusBar`。用 `defineTheme` 配置十六进制颜色。原生提问和审批始终优先。
- Ctrl+L 在标准和定制布局间切换，Ctrl+Y 切换布局控件焦点。Tab 切换控件，左右键切换选项，Enter 操作，滚轮或 PgUp/PgDn 滚动，Esc 返回。`/addons` 内按 / 搜索、Enter 查看、空格启停、T 信任、S 配置、U 更新、R 重载。

## 信任边界

项目插件位于 `.ohmycli/addons/<id>`，用户插件位于 `$OHMYCLI_HOME/addons/<id>`（默认 `~/.ohmycli/user/addons`）。项目授权跟随用户目录中的工作区记录，不能由仓库里的清单自授。用户级信任跨工作区生效。规范化后的清单或入口代码变化会使原摘要失效。即使是完全访问模式，未信任的插件也不会自动启动。只读模式不加载第三方运行时代码。

官方插件随 CLI 在进程内运行；上下文、记忆、任务和发现为必需服务。外部插件在独立 Node 进程中运行，宿主只对 SDK 服务实施能力检查与审批。**这不是系统级沙箱：插件可直接使用本机 Node API。** 不要信任来源不明的代码，不要把密钥写入清单、设置、日志、表单或归档。
