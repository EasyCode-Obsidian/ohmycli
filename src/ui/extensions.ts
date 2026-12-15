import { tr, localized } from '../i18n.js';
import { defaultMcpTimeoutMs, type McpDefinition } from '../mcp.js';
import type { ScopePaths, StorageScope } from '../scopes.js';
import { packageFormats, type PackageKind, type PackageMetadata } from '../packages.js';
import { join } from 'node:path';
import type { Extensions } from '../extensions.js';
import { oneLine } from './view.js';
import { scopeOptions, type ChoiceOption, type FieldEdit } from './settings.js';

export type ExtensionKind = PackageKind | 'mcp';
export const extensionTitles = localized(() => ({ skills: tr('技能包管理'), instructionPacks: tr('指令包管理'), mcp: tr('MCP 管理') } as const));
export const extensionScopeOptions = localized((): readonly ChoiceOption[] => scopeOptions().map(option => ({ ...option,
  detail: option.value === 'user' ? tr('跨项目使用') : tr('仅当前项目') })));

export function extensionLocation(paths: ScopePaths, kind: ExtensionKind, scope: StorageScope): string {
  return join(paths[scope], kind === 'mcp' ? 'mcp.json' : packageFormats()[kind].library);
}

export interface ExtensionEntry {
  name: string; enabled: boolean; inherited: boolean; hasOverride: boolean; detail: string;
  connected?: boolean; bundled?: boolean;
}

export function extensionEntries(extensions: Extensions, kind: ExtensionKind, scope: StorageScope): ExtensionEntry[] {
  if (kind !== 'mcp') return extensions[kind].list(scope === 'user' ? 'user' : undefined).map(entry => ({
    name: entry.name, enabled: entry.enabled, bundled: Boolean(entry.bundled), inherited: scope === 'project' && entry.scope === 'user',
    hasOverride: extensions[kind].hasOverride(scope, entry.name), detail: entry.description,
  }));
  const { mcp } = extensions;
  const local = new Map(mcp.list(scope).map(entry => [entry.name, entry]));
  const entries = scope === 'user' ? [...local.values()] : mcp.list();
  return entries.map(entry => {
    const configured = local.get(entry.name);
    const hasOverride = configured?.transport === 'override';
    return { name: entry.name, enabled: entry.enabled, connected: entry.connected, hasOverride,
      inherited: scope === 'project' && (!configured || hasOverride),
      detail: [entry.transport === 'http' ? 'HTTP' : 'stdio', entry.description || entry.target].join('  ') };
  });
}

export type ExtensionDraft =
  | { kind: PackageKind; original: null; value: PackageMetadata & { body?: string } }
  | { kind: 'mcp'; original: string | null; value: McpDraft };

interface McpDraft {
  name: string; transport: 'http' | 'stdio'; url: string; command: string; workingDirectory: string;
  args: string; headers: string; env: string; description: string; timeout: string;
}

const pairs = (values: Record<string, string> = {}) => Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n');
const sameText = (a: string, b: string) => a.replaceAll('\r\n', '\n') === b.replaceAll('\r\n', '\n');

export function mcpDraft(name = '', definition?: McpDefinition): McpDraft {
  const http = definition && 'url' in definition ? definition : undefined;
  const stdio = definition && 'command' in definition ? definition : undefined;
  return { name, transport: stdio ? 'stdio' : 'http', url: http?.url ?? '', headers: pairs(http?.headers),
    command: stdio?.command ?? '', args: stdio?.args.join('\n') ?? '', workingDirectory: stdio?.cwd ?? '', env: pairs(stdio?.env),
    description: definition?.description ?? '', timeout: String((definition?.timeoutMs ?? defaultMcpTimeoutMs) / 1000) };
}

function readPairs(text: string, namePattern: RegExp, label: string, ignoreCase = false): Record<string, string> {
  const entries = new Map<string, string>();
  const names = new Set<string>();
  for (const row of text.split(/\r?\n/)) {
    if (!row.trim()) continue;
    const split = row.indexOf('=');
    const name = row.slice(0, split).trim();
    const identity = ignoreCase ? name.toLowerCase() : name;
    if (split < 1 || !namePattern.test(name) || names.has(identity)) throw new Error(tr('{0}每行填写一个不同的「名称=值」。', label));
    names.add(identity);
    entries.set(name, row.slice(split + 1));
  }
  return Object.fromEntries(entries);
}

const readHeaders = (text: string) => readPairs(text, /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/, tr('请求头'), true);
const readEnvironment = (text: string) => readPairs(text, /^[A-Za-z_][A-Za-z0-9_]*$/, tr('环境变量'));

export function mcpInput(draft: McpDraft, previous?: McpDefinition): McpDefinition {
  if (!/^\d+(?:\.\d{1,3})?$/.test(draft.timeout)) throw new Error(tr('连接超时填写秒数，范围 0.1–600 秒。'));
  const timeoutMs = Math.round(Number(draft.timeout) * 1000);
  if (timeoutMs < 100 || timeoutMs > 600000) throw new Error(tr('连接超时须在 0.1–600 秒内。'));
  const base = { timeoutMs, enabled: previous?.enabled ?? true, ...(draft.description ? { description: draft.description } : {}) };
  if (draft.transport === 'stdio') {
    if (!draft.command) throw new Error(tr('请填写可执行文件。'));
    const prior = previous && 'command' in previous ? previous : undefined;
    return { ...base, type: 'stdio', command: draft.command,
      env: prior && sameText(draft.env, pairs(prior.env)) ? prior.env : readEnvironment(draft.env),
      args: prior && sameText(draft.args, prior.args.join('\n')) ? prior.args : draft.args ? draft.args.split(/\r?\n/) : [],
      ...(draft.workingDirectory ? { cwd: draft.workingDirectory } : {}) };
  }
  const url = URL.parse(draft.url);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error(tr('请填写有效的 HTTP(S) 服务地址。'));
  }
  const prior = previous && 'url' in previous ? previous : undefined;
  return { ...base, type: 'http', url: draft.url,
    headers: prior && sameText(draft.headers, pairs(prior.headers)) ? prior.headers : readHeaders(draft.headers) };
}

interface ExtensionField {
  label: string; display: string; marker: string; open?: () => void;
}

export function extensionFormRows(draft: ExtensionDraft, edit: (field: FieldEdit) => void,
  choose: (label: string, options: readonly ChoiceOption[], current: string, select: (value: string | null) => void) => void,
  change: (draft: ExtensionDraft) => void): ExtensionField[] {
  const field = (label: string, text: string, hint: string, save: (text: string) => void,
    flags: { multiline?: boolean; secret?: boolean; maskAfter?: string; display?: string } = {}): ExtensionField => {
    const { display, ...options } = flags;
    const draftText = options.multiline ? text.replaceAll('\r\n', '\n') : text;
    return { label, display: display ?? (options.secret ? text ? tr('已设置') : tr('未设置') : oneLine(text) || tr('待填写')), marker: '›',
      open: () => edit({ kind: 'text', label, hint, value: { text: draftText, cursor: options.multiline ? 0 : text.length }, error: '',
        confirmLabel: tr('确认'), ...options, save }) };
  };
  const name = (label: string, hint: string, save: (value: string) => void) => draft.original
    ? { label, display: draft.original, marker: '' }
    : field(label, draft.value.name, hint, save);

  if (draft.kind !== 'mcp') {
    const set = (key: keyof typeof draft.value, value: string) => change({ ...draft, value: { ...draft.value, [key]: value } });
    const instructionPack = draft.kind === 'instructionPacks';
    return [
      name(tr('{0}名称', packageFormats()[draft.kind].label), tr('名称同时用作文件夹名。使用小写字母、数字、连字符或下划线。'), text => set('name', text.trim())),
      field(tr('用途说明'), draft.value.description, instructionPack ? tr('写明指令包提供的规范或偏好。') : tr('写明什么任务适合使用这个 Skill。'), text => set('description', text.trim())),
      ...(instructionPack ? [field(tr('指令正文'), draft.value.body ?? '', tr('用 Markdown 写下希望 AI 遵循的规则。'), text => set('body', text), { multiline: true })] : []),
    ];
  }

  const { value } = draft;
  const set = (key: Exclude<keyof McpDraft, 'transport'>, text: string) => change({ ...draft, value: { ...value, [key]: text } });
  const transportOptions = [{ value: 'http', label: 'Streamable HTTP' }, { value: 'stdio', label: 'stdio', detail: tr('本机进程') }];
  const keyValueField = (key: 'headers' | 'env', label: string, read: (text: string) => Record<string, string>) =>
    field(label, value[key], tr('每行填写「名称=值」。支持 ${变量名}。'), text => { if (!sameText(text, value[key])) read(text); set(key, text); },
      { multiline: true, secret: true });
  return [
    name(tr('服务名称'), tr('例如 docs 或 local-search。'), text => set('name', text.trim())),
    { label: tr('传输方式'), display: value.transport === 'http' ? 'Streamable HTTP' : 'stdio', marker: '▾',
      open: () => choose(tr('传输方式'), transportOptions, value.transport, selected => {
        if (selected === 'http' || selected === 'stdio') change({ ...draft, value: { ...value, transport: selected } });
      }) },
    ...(value.transport === 'http' ? [
      field(tr('服务地址'), value.url, tr('填写 HTTP(S) MCP 地址。'), text => set('url', text.trim()),
        { maskAfter: '?', display: value.url.split('?')[0] || tr('待填写') }),
      keyValueField('headers', tr('请求头'), readHeaders),
    ] : [
      field(tr('可执行文件'), value.command, tr('例如 node，或可执行文件的完整路径。'), text => set('command', text.trim())),
      field(tr('启动参数'), value.args, tr('每行一个参数，参数内的空格会保留。'), text => set('args', text),
        { multiline: true, display: value.args ? tr('{0} 项', value.args.split('\n').length) : tr('无参数') }),
      field(tr('工作目录'), value.workingDirectory, tr('可用绝对路径或相对项目的路径。'), text => set('workingDirectory', text.trim()),
        { display: value.workingDirectory || tr('当前项目') }),
      keyValueField('env', tr('环境变量'), readEnvironment),
    ]),
    field(tr('服务说明'), value.description, tr('可选，用于辨认服务。'), text => set('description', text.trim())),
    field(tr('连接超时'), value.timeout, tr('单位为秒，范围 0.1–600 秒。'), text => set('timeout', text.trim()), { display: tr('{0} 秒', value.timeout) }),
  ];
}
