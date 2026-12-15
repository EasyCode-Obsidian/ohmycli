import { commandNames, type CommandSource, type PromptDraft, type RegisteredCommand } from '../../packages/sdk/dist/index.js';
import { locale } from '../i18n.js';
import type { ToolRegistry } from '../tools.js';

export function findCommand(commands: RegisteredCommand[], name: string) {
  const query = name.replace(/^\//, '').toLowerCase();
  return commands.find(item => commandNames(item).some(candidate => candidate.toLowerCase() === query));
}

export function commandHelp(command: RegisteredCommand): string {
  const zh = locale() === 'zh';
  return [
    '/' + command.name + (command.usage ? ' ' + command.usage : '') + '  ·  ' + command.owner,
    command.title, command.description,
    command.aliases?.length && (zh ? '别名：' : 'Aliases: ') + command.aliases.map(name => '/' + name).join(', '),
    command.completions?.length && (zh ? '补全：' : 'Completions: ') + command.completions.join(', '),
    command.examples?.length && (zh ? '示例：' : 'Examples:'), ...command.examples ?? [],
  ].filter(Boolean).join('\n');
}

export function resolveCommand(commands: RegisteredCommand[], input: string) {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(input);
  if (!match) return;
  const invokedAs = match[1]!;
  const argument = match[2] ?? '';
  const help = invokedAs === 'help';
  const command = findCommand(commands, help ? argument.trim() : invokedAs);
  if (command) return { command, invokedAs, argument, help: help || argument.trim() === '--help' };
}

export function runCommand(tools: ToolRegistry, request: NonNullable<ReturnType<typeof resolveCommand>>, source: CommandSource, signal?: AbortSignal) {
  const { command, argument, invokedAs } = request;
  return tools.invokeAddon(command.owner, 'command', command.name, { argument, invokedAs, source }, signal);
}

export function isDraft(result: unknown): result is PromptDraft {
  return typeof result === 'object' && result !== null && 'kind' in result && result.kind === 'draft'
    && 'text' in result && typeof result.text === 'string';
}
