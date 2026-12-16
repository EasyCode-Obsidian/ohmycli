import type { RegisteredCommand } from '../../packages/sdk/dist/index.js';
import { tr, localized, locale } from '../i18n.js';
export interface CompletionItem {
  name: string;
  description: string;
  arguments?: string | undefined;
  aliases?: string[] | undefined;
  completions?: string[] | undefined;
  insertText?: string;
}
export function completionItems(commands: RegisteredCommand[]): CompletionItem[] {
  return commands.map(command => ({ name: '/' + command.name, description: command.title, arguments: command.usage,
    aliases: command.aliases?.map(alias => '/' + alias), completions: command.completions }));
}
export const SLASH_COMMANDS = localized((): CompletionItem[] => [
  { name: '/help', description: tr('快捷键与命令') },
  { name: '/new', description: tr('新建会话') },
  { name: '/sessions', description: tr('打开历史会话') },
  { name: '/state', description: tr('查看当前任务') },
  { name: '/goal', description: tr('持续推进目标，按验收结果自动续跑'), arguments: tr('[目标或操作]'), completions: ['status', 'pause', 'resume', 'stop'] },
  { name: '/btw', description: tr('打开侧聊，查看主线程动态'), arguments: tr('[问题]') },
  { name: '/jobs', description: tr('查看后台任务与输出'), arguments: tr('[任务ID]') },
  { name: '/stop', description: tr('停止后台任务'), arguments: tr('<任务ID>') },
  { name: '/changes', description: tr('查看文件改动') },
  { name: '/memory', description: tr('查看或搜索记忆'), arguments: tr('[关键词]') },
  { name: '/continue', description: tr('继续执行') },
  { name: '/settings', description: tr('打开设置') },
  { name: '/addons', description: locale() === 'zh' ? '插件、工具与布局' : 'Addons, tools and layouts' },
  { name: '/models', description: tr('管理模型接口和 API Key') },
  { name: '/speed', description: tr('推理速度（加速可能额外收费）'), arguments: '[auto|fast|ultrafast]', completions: ['auto', 'fast', 'ultrafast'] },
  { name: '/persistent', description: tr('CLI 持久推理（最长 24 小时）'), arguments: '[on|off|native]', completions: ['on', 'off', 'native'] },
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

export function matchingCommands(input: string, extra: CompletionItem[] = []): CompletionItem[] {
  if (!input.startsWith('/')) return [];
  const query = input.toLowerCase();
  const separator = query.search(/\s/);
  if (separator >= 0) {
    const name = query.slice(0, separator);
    const item = SLASH_COMMANDS().find(command => command.name === name) ?? extra.find(command => command.name.toLowerCase() === name || command.aliases?.some(alias => alias.toLowerCase() === name));
    if (!item?.completions) return [];
    const prefix = query.slice(separator).trimStart();
    return item.completions.filter(value => value.toLowerCase().startsWith(prefix) && value.toLowerCase() !== prefix)
      .map(value => ({ name: value, description: item.description, insertText: input.slice(0, separator) + ' ' + value }));
  }
  const matches = SLASH_COMMANDS().filter(command => command.name.startsWith(query));
  for (const command of extra) {
    if (command.name.toLowerCase().startsWith(query)) matches.push(command);
    if (query.length > 1) for (const alias of command.aliases ?? []) {
      if (alias.toLowerCase().startsWith(query)) matches.push({ ...command, name: alias, description: command.name + ' · ' + command.description });
    }
  }
  const exact = matches.findIndex(command => command.name.toLowerCase() === query);
  if (exact > 0) matches.unshift(...matches.splice(exact, 1));
  return matches;
}
