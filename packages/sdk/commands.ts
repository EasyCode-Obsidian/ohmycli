import type { z } from 'zod';
import type { Context } from './index.js';

export interface CommandMetadata {
  name: string;
  title: string;
  aliases?: string[] | undefined;
  description?: string | undefined;
  usage?: string | undefined;
  examples?: string[] | undefined;
  completions?: string[] | undefined;
}
export interface RegisteredCommand extends CommandMetadata { owner: string }
export type CommandSource = 'tui' | 'chat' | 'shortcut' | 'preview';
export interface CommandInvocation {
  name: string;
  invokedAs: string;
  source: CommandSource;
  raw: string;
  argv: string[];
  positionals: string[];
  flags: Record<string, string | true>;
}
export interface Command<Input = CommandInvocation> extends CommandMetadata {
  execute(argument: string, context: Context, invocation: Input): unknown;
}
export function defineCommand<Schema extends z.ZodType>(command: Command<z.output<Schema>> & { input: Schema }): Command;
export function defineCommand(command: Command): Command;
export function defineCommand<Schema extends z.ZodType>(command: Command | (Command<z.output<Schema>> & { input: Schema })): Command {
  if (!('input' in command)) return command;
  const { input, execute, ...metadata } = command;
  return { ...metadata, async execute(argument, context, invocation) {
    const parsed = await input.safeParseAsync(invocation);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const usage = '/' + metadata.name + (metadata.usage ? ' ' + metadata.usage : '');
      throw new Error(context.i18n.t('用法：', 'Usage: ') + usage + ' · ' + issue?.message);
    }
    return execute(argument, context, parsed.data);
  } };
}
export function commandNames({ name, aliases }: CommandMetadata): string[] {
  return [name, ...aliases ?? []];
}
export function describeCommand({ name, title, aliases, description, usage, examples, completions }: CommandMetadata) {
  return { name, title, aliases, description, usage, examples, completions };
}
export function parseCommandArguments(raw: string): Pick<CommandInvocation, 'raw' | 'argv' | 'positionals' | 'flags'> {
  const argv: string[] = [];
  let token = '', quote = '', started = false;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    const next = raw[index + 1];
    if (char === '\\' && quote !== "'" && next && (next === '"' || !quote && (next === "'" || /\s/.test(next)))) {
      token += next;
      index++;
    } else if (quote) {
      if (char === quote) quote = '';
      else token += char;
    } else if ((char === '"' || char === "'") && (!started || token.endsWith('='))) {
      quote = char;
    } else if (/\s/.test(char)) {
      if (started) argv.push(token);
      token = '';
      started = false;
      continue;
    } else token += char;
    started = true;
  }
  if (started) argv.push(token);
  const flags: CommandInvocation['flags'] = Object.create(null);
  const positionals: string[] = [];
  let literal = false;
  for (const word of argv) {
    if (!literal && word === '--') { literal = true; continue; }
    const option = !literal && /^--([a-zA-Z][\w-]*)(?:=([\s\S]*))?$/.exec(word);
    if (option) flags[option[1]!] = option[2] ?? true;
    else positionals.push(word);
  }
  return { raw, argv, positionals, flags };
}

export interface PromptDraft { kind: 'draft'; text: string }
export function draftPrompt(text: string): PromptDraft { return { kind: 'draft', text }; }
