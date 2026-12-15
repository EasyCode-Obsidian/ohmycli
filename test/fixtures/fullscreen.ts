// Reduced fixture from the user's fullscreen screenshot; no live session data is loaded.
export const screenshotTable = `| 文件 | 主要职责 |
|---|---|
| \`src/controller.ts\` | 连接界面与 agent，协调会话和运行状态 |
| \`src/harness.ts\` | 核心执行循环：请求模型、执行工具、处理中断和错误、保存状态 |
| \`src/context.ts\` | 管理阶段上下文、保留原始用户指令、选择相关工作材料 |
| \`src/tools.ts\` | 注册工具，并按运行模式限制可用能力 |
| \`src/provider.ts\` | 适配两种模型接口，处理流式响应和用量 |
| \`src/store.ts\` | SQLite 持久化、事务、历史和证据存档 |
| \`src/workspace.ts\` | 工作区路径检查、文件访问和内容哈希 |
| \`src/ui/app.tsx\` | 终端界面、输入编辑、面板及交互状态 |`;

export const screenshotResponse = `## 项目结构

\`\`\`text
Harness
├─ ContextManager: 组装上下文、阶段切换
├─ Provider: 模型请求与流式输出
└─ ToolRegistry: 工具定义、权限检查与执行
\`\`\`

${screenshotTable}

## 后续值得重点检查

后续深入审查时，我会优先检查**工具执行与恢复、文件变更与撤销、上下文预算边界、终端输入和布局**。这些模块状态较多，边界行为比普通业务代码更容易出问题；这只是审查重点，**不是已经确认的缺陷**。

**验证限制：**当前没有启用命令执行能力，所以没有运行类型检查、测试或构建，不能判断它们是否通过。`;
