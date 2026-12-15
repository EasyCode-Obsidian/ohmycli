# 参与 ohmycli 开发 · Contributing to ohmycli

[简体中文](#简体中文) · [English](#english)

## 简体中文

欢迎提交文档修订、可复现的问题、测试和功能改进。讨论和评审都可以使用中文或英文。

第一次来？从[适合新手的任务](https://github.com/EasyCode-Obsidian/ohmycli/contribute)选一个，先看看是否已经有人在做。运行 `npm ci` 后，用 `npm run demo:context` 查看一万行 CSV 如何变成一条汇总，无需 API Key。

### 提交反馈

1. 先搜索 [Issues](https://github.com/EasyCode-Obsidian/ohmycli/issues)。已有相同问题时，请补充复现条件，不必重复提单。
2. 报告故障时，附上 `ohmycli --version`、系统和架构、安装方式、复现步骤、预期与实际结果。终端显示问题请说明终端、窗口大小和界面语言。
3. 建议新功能时，先描述想完成的工作和目前的障碍。涉及新接口、存储格式或权限变更时，请先讨论兼容性。

**不要上传 `.ohmycli/`、`.env`、真实密钥、完整会话或私有文件。** 请用虚构数据构造最小示例，并检查截图、路径和日志。不要在公开 Issue 中披露敏感安全问题。

### 准备与验证

Fork 仓库后，在你的副本上创建一个主题分支。安装 Node.js 24+、npm 和 Git，在项目根目录运行：

```sh
npm ci
npm run check
```

`check` 会依次执行类型检查、测试和构建。测试使用模拟模型及本地服务，无需配置真实 API Key。请勿在个人工作目录中运行需要改写文件的测试。

| 目标 | 命令 |
| --- | --- |
| 本地启动源码 | `npm run dev -- --help` |
| 单独验证上下文选择 | `node --import tsx --test test/context-cost.test.ts` |
| 验证终端交互 | `npm run test:ui` |
| 打包并试运行当前平台的便携版 | `npm run release:pack -- -NativeOnly`（PowerShell 7.4+、tar，需联网下载运行时） |

### 插件与 SDK

两个 SDK 在 `packages/sdk` 和 `packages/ui`。运行 `npm run build:sdk` 后可单独调试测试；`npm run check` 还会检查[简报示例](examples/briefing/src/index.tsx)的类型。新增工具时优先考虑[插件](docs/addons.md)，验证未信任、禁用、取消和按需发现路径。宿主接口变更请同步更新两个语言版本的指南。

### 提交 Pull Request

- 一个 PR 解决一个问题，关联 Issue，说明用户能观察到的变化以及验证命令和结果。修复问题时，请在 `test/` 增加能复现原问题的回归测试。
- 变更交互文案时同步 `src/english.ts`；变更安装方法或命令时同步两份 README。界面变更请附脱敏后的前后对比。
- 变更上下文或压缩策略时，先核对答案、证据和工具行为，再对比同一模型和同一组任务的总用量。请区分服务商回报与本地估算，包含工具触发的追加请求，注明用量增加的情况。
- 不提交依赖目录、构建产物或本地配置。开 PR 前检查 `git diff --check` 与 `git status --short`，并等待三端 CI 完成。

推送到 `main` 或提交 PR 时，CI 在 Windows x64、macOS 和 Linux 的 x64 与 ARM64 上分别运行全套测试、便携版启动检查及空缓存离线安装。维护者也可以手动运行 CI，下载保留 7 天的验证包。手动运行不会发布 Release。

## English

Documentation fixes, reproducible bug reports, tests, and feature contributions are welcome. Use English or Chinese for discussion and review.

New here? Browse [good first issues](https://github.com/EasyCode-Obsidian/ohmycli/contribute) and check whether someone is already working on your choice. After `npm ci`, try `npm run demo:context` to see how 10,000 CSV rows become a single summary without a model key.

### Report an issue

1. Search [existing issues](https://github.com/EasyCode-Obsidian/ohmycli/issues) first. Add reproduction details to an existing report if it matches.
2. Include `ohmycli --version`, OS and CPU architecture, installation method, steps, and expected versus actual results. For display issues, include your terminal, window size, and UI language.
3. For a feature request, describe the task and what gets in your way. Discuss compatibility before changing interfaces, storage formats, or permissions.

**Never upload `.ohmycli/`, `.env`, real API keys, full sessions, or private files.** Use synthetic data and check screenshots, paths, and logs before posting. Do not disclose sensitive security issues in public reports.

### Set up and verify

Fork the repository and create a topic branch in your fork. With Node.js 24+, npm, and Git installed, run these commands from the repository root:

```sh
npm ci
npm run check
```

`check` runs type checking, tests, and a build, in that order. Tests use simulated providers and local services. No live API key is needed. Keep tests that write files in disposable workspaces.

| Goal | Command |
| --- | --- |
| Run from source | `npm run dev -- --help` |
| Check context selection | `node --import tsx --test test/context-cost.test.ts` |
| Test the terminal UI | `npm run test:ui` |
| Package and smoke-test the native portable build | `npm run release:pack -- -NativeOnly` (PowerShell 7.4+, tar, and network access for the runtime download) |

### Addons and SDKs

The SDKs live under `packages/sdk` and `packages/ui`. Run `npm run build:sdk` before individual tests. `npm run check` also type-checks the [briefing example](examples/briefing/src/index.tsx). Prefer [addons](docs/addons.en.md) for new capabilities. Cover untrusted, disabled, cancelled and lazy discovery paths, and update both guides for host API changes.

### Open a pull request

- Keep the change focused. Link the issue, describe the user-visible change, and include verification commands and results. Add a regression test in `test/` for bug fixes.
- Update `src/english.ts` for UI text and both READMEs for installation or command changes. Include redacted before-and-after examples for UI work.
- For context or compression changes, verify answers, supporting evidence, and tool behavior first. Compare the same model and tasks, count all requests triggered by tools, distinguish provider usage from local estimates, and report regressions too.
- Exclude dependencies, build output, and local configuration. Check `git diff --check` and `git status --short` before opening the PR, then wait for CI on all three operating systems.

Pushes to `main` and pull requests run the full suite, portable launcher checks, and an offline install with an empty cache on Windows x64 and on both x64 and ARM64 for macOS and Linux. Maintainers can run CI manually to download verified builds for seven days. Manual runs do not publish a release.
