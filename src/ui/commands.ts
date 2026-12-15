import { tr, localized } from '../i18n.js';
export interface CompletionItem { name: string; description: string; arguments?: string }
export const SLASH_COMMANDS = localized((): CompletionItem[] => [
  { name: '/help', description: tr('快捷键与命令') },
  { name: '/new', description: tr('新建会话') },
  { name: '/sessions', description: tr('打开历史会话') },
  { name: '/state', description: tr('查看当前任务') },
  { name: '/jobs', description: tr('查看后台任务与输出'), arguments: tr('[任务ID]') },
  { name: '/stop', description: tr('停止后台任务'), arguments: tr('<任务ID>') },
  { name: '/changes', description: tr('查看文件改动') },
  { name: '/memory', description: tr('查看或搜索记忆'), arguments: tr('[关键词]') },
  { name: '/continue', description: tr('继续执行') },
  { name: '/settings', description: tr('打开设置') },
  { name: '/models', description: tr('管理模型接口和 API Key') },
  { name: '/scope', description: tr('查看或切换会话存储'), arguments: '[user|project]' },
  { name: '/bottom', description: tr('回到底部并跟随输出') },
  { name: '/budget', description: tr('动态上下文预算'), arguments: tr('[最小值 最大值]') },
  { name: '/context', description: tr('查看工作上下文') },
  { name: '/metrics', description: tr('查看实际用量') },
  { name: '/stats', description: tr('累计用量与前后期效率') },
  { name: '/open', description: tr('打开指定会话'), arguments: tr('<编号或ID>') },
  { name: '/archive', description: tr('归档会话'), arguments: '[ID]' },
  { name: '/restore', description: tr('恢复已归档会话'), arguments: '[ID]' },
  { name: '/export', description: tr('导出对话和变更') },
  { name: '/diff', description: tr('查看文件差异'), arguments: tr('<编号或ID>') },
  { name: '/undo', description: tr('撤销指定改动'), arguments: tr('<编号或ID>') },
  { name: '/history', description: tr('搜索完整历史'), arguments: tr('<关键词>') },
  { name: '/artifact', description: tr('查看归档证据'), arguments: tr('<ID> [原文偏移]') },
  { name: '/instructions', description: tr('查看用户原始指令') },
  { name: '/replace', description: tr('替换指定用户指令'), arguments: tr('<指令ID> <新内容>') },
  { name: '/checkpoint', description: tr('整理当前上下文'), arguments: tr('[原因]') },
  { name: '/queue', description: tr('查看待处理消息'), arguments: '[clear]' },
  { name: '/exit', description: tr('退出') },
]);

export function matchingCommands(input: string): CompletionItem[] {
  if (!input.startsWith('/') || /\s/.test(input)) return [];
  const query = input.toLowerCase();
  return SLASH_COMMANDS().filter(command => command.name.startsWith(query));
}
