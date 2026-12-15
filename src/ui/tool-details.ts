import { tr, localized } from '../i18n.js';
import stringWidth from 'string-width';
import { terminalText } from '../security.js';
import type { BackgroundStatus } from '../types.js';
import { blank, framed, lines, oneLine, piece, prefixedLines, rowSpans, section, styled, type DisplayLine, type Tone } from './display.js';

const fieldLabels = localized((): Record<string, string> => ({
  path: tr('路径'), destination: tr('目标路径'), query: tr('关键词'), label: tr('名称'), name: tr('工具'), arguments: tr('调用参数'), executable: tr('程序'), args: tr('命令参数'), cwd: tr('工作目录'),
  startLine: tr('起始行'), endLine: tr('结束行'), totalLines: tr('总行数'), offset: tr('偏移'), nextOffset: tr('下一页偏移'), limit: tr('数量上限'),
  timeoutMs: tr('超时上限'), elapsedMs: tr('耗时'), exitCode: tr('退出码'), signal: tr('退出信号'), timedOut: tr('超时'), aborted: tr('已中止'), outputLimitReached: tr('输出超限'),
  files: tr('文件'), matches: tr('匹配项'), entries: tr('条目'), total: tr('总计'), source: tr('来源'), contentFrom: tr('内容来源'), hash: 'SHA-256',
  versionRef: tr('版本引用'), artifactId: tr('证据 ID'), changeId: tr('变更 ID'), callId: tr('调用 ID'), stdoutRef: tr('标准输出证据'), stderrRef: tr('标准错误证据'),
  truncated: tr('已截断'), unchanged: tr('内容未变'), complete: tr('完整'), status: tr('状态'), checks: tr('验证命令'), verification: tr('验证结果'),
  checksSkipped: tr('未执行的验证'), checksRef: tr('验证命令引用'), created: tr('已创建'), matchesRequestedContent: tr('内容符合要求'),
  taskState: tr('任务状态'), focus: tr('目标'), handoff: tr('交接说明'), phase: tr('阶段'), plan: tr('计划'), openQuestions: tr('待确认事项'),
  expectedHash: tr('预期版本'), oldText: tr('原文本'), newText: tr('新文本'), caseSensitive: tr('区分大小写'),
  server: tr('服务'), tool: tr('工具'), scope: tr('范围'), nextCursor: tr('下一页游标'), inputSchema: tr('参数格式'),
  engine: tr('搜索服务'), sources: tr('参考来源'), title: tr('标题'), publishedAt: tr('发布时间'), snippet: tr('索引摘要'),
  searchedAt: tr('搜索时间'), checkedAt: tr('原站读取时间'), origin: tr('原站正文'), url: tr('网址'), cached: tr('缓存复用'),
  warnings: tr('注意事项'), unavailable: tr('原站不可用'), additionalQueries: tr('补充查询'), originCount: tr('原文数量'), sourceCount: tr('来源数量'),
  error: tr('错误'), code: tr('错误码'), message: tr('说明'), issues: tr('问题'), excerpt: tr('摘录'), data: tr('结果'), ok: tr('成功'),
}));
const bodyLabels = localized(() => ({ content: tr('内容'), text: tr('内容'), diff: tr('差异'), patch: tr('补丁'), stdout: tr('标准输出'), stderr: tr('标准错误') } as const));
export const jobStatus = localized((): Record<BackgroundStatus, [string, Tone]> => ({
  running: [tr('执行中'), 'info'], stopping: [tr('正在停止'), 'warning'], completed: [tr('已完成'), 'success'],
  failed: [tr('失败'), 'error'], timed_out: [tr('已超时'), 'warning'], cancelled: [tr('已停止'), 'muted'],
  output_limit: [tr('输出超限'), 'warning'], interrupted: [tr('已中断'), 'warning'],
}));
const failureStatus = localized(() => new Map<string, [string, Tone]>([
  ['COMMAND_TIMEOUT', [tr('已超时'), 'warning']], ['COMMAND_ABORTED', [tr('已中止'), 'warning']], ['OUTPUT_LIMIT', [tr('输出超限'), 'warning']],
  ['CANCELLED_TOOL', [tr('已取消'), 'muted']], ['INTERRUPTED_TOOL', [tr('已中断'), 'warning']],
]));
const briefErrors = localized(() => new Map([
  ['ENOENT', tr('目标不存在')], ['ENOTDIR', tr('目标不是目录')], ['EACCES', tr('权限不足')], ['EPERM', tr('权限不足')],
  ['ARTIFACT_NOT_FOUND', tr('找不到归档证据')], ['OUTSIDE_WORKSPACE', tr('路径超出工作区')], ['INVALID_ARGUMENTS', tr('调用参数有误')],
]));

export function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function toolEnvelope(value: unknown): (Record<string, unknown> & { ok: boolean }) | undefined {
  const obj = object(value);
  return typeof obj?.ok === 'boolean' ? obj as Record<string, unknown> & { ok: boolean } : undefined;
}

export function archivedToolName(label: string): string | undefined {
  return /^([a-z][a-z0-9_]+) result$/.exec(label)?.[1];
}

export function archivedStructure(label: string, text: string): unknown {
  if (archivedToolName(label)) return toolEnvelope(parseJson(text));
  if (label === 'verification commands' || /^phase \d+: /.test(label)) {
    const entries = parseJson(text);
    return Array.isArray(entries) ? entries : undefined;
  }
  return undefined;
}

function labelFor(key: string): string {
  const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  if (Object.hasOwn(bodyLabels(), camel)) return bodyLabels()[camel as keyof ReturnType<typeof bodyLabels>];
  return Object.hasOwn(fieldLabels(), camel) ? fieldLabels()[camel]! : key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

function statusFor(value: unknown): [string, Tone] | undefined {
  return typeof value === 'string' && Object.hasOwn(jobStatus(), value) ? jobStatus()[value as BackgroundStatus] : undefined;
}

function scalar(value: unknown, key = ''): string {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? tr('是') : tr('否');
  if (typeof value === 'number' && /(?:Ms|_ms)$/.test(key)) return `${value} ms`;
  if (key === 'status') return statusFor(value)?.[0] ?? String(value);
  return value === '' ? tr('空字符串') : String(value);
}

function indent(rows: DisplayLine[], marker = '  '): DisplayLine[] {
  return rows.map((row, index) => styled([piece(index ? '  ' : marker, 'outline'), ...rowSpans(row)], row.anchor));
}

function preview(value: string, width: number, key: string, tone: Tone = 'normal'): DisplayLine[] {
  const safe = terminalText(value);
  const head = safe.slice(0, 1800).replace(/[\uD800-\uDBFF]$/, '');
  const padding = width >= 10 ? '  ' : '';
  const rows = prefixedLines(head.replace(/\n$/, '') || tr('空'), width, padding, tone, key);
  return head.length < safe.length || rows.length > 12
    ? [...rows.slice(0, 12), ...prefixedLines(tr('… 预览已截断'), width, padding, 'muted', key + ':more')]
    : rows;
}

function fields(value: unknown, width: number, key: string, depth = 0): DisplayLine[] {
  if (depth >= 6) return lines(tr('… 更多内容未展开'), width, 'muted', key);
  const inset = width >= 12 ? 2 : 0;
  if (Array.isArray(value)) {
    if (!value.length) return lines(tr('无'), width, 'muted', key);
    return [...value.slice(0, 6).flatMap((entry, index) => {
      const rows = fields(entry, width - inset, `${key}:${index}`, depth + 1);
      return inset ? indent(rows, '• ') : rows;
    }), ...(value.length > 6 ? lines(tr('… 另有 {0} 项', value.length - 6), width, 'muted', key + ':more') : [])];
  }
  const obj = object(value);
  if (!obj) return typeof value === 'string' ? preview(value, width, key) : lines(scalar(value), width, 'normal', key);
  const entries = displayEntries(obj);
  if (!entries.length) return lines(tr('无'), width, 'muted', key);
  return entries.flatMap(([name, item]) => {
    const label = oneLine(labelFor(name));
    const rowKey = `${key}:${name}`;
    if (name === 'args' && Array.isArray(item) && item.length && item.every(arg => typeof arg === 'string' && /^\S+$/.test(arg))
      && stringWidth(label + '  ' + item.join(' ')) <= width) {
      return [styled([piece(label + '  ', 'muted'), piece(terminalText(item.join(' ')))], { key: rowKey, offset: 0 })];
    }
    if (typeof item === 'string' && (item.includes('\n') || item.length > 150 || Object.hasOwn(bodyLabels(), name))) {
      return [...lines(label, width, 'muted', rowKey), ...preview(item, width, rowKey + ':text', name === 'stderr' ? 'warning' : 'normal')];
    }
    if (Array.isArray(item) || object(item)) {
      const body = fields(item, width - inset, rowKey + ':items', depth + 1);
      return [...lines(label, width, 'accent', rowKey), ...(inset ? indent(body) : body)];
    }
    const prefix = `${label}  `;
    const text = terminalText(scalar(item, name));
    if (stringWidth(prefix) <= width / 2) {
      return prefixedLines(text, width, prefix, 'normal', rowKey).map((row, index) => index ? row
        : styled([piece(prefix, 'muted'), piece(row.text.slice(prefix.length))], row.anchor));
    }
    return [...lines(label, width, 'muted', rowKey), ...prefixedLines(text, width, inset ? '  ' : '', 'normal', rowKey + ':value')];
  });
}

function errorFields(value: unknown): unknown {
  const error = object(value);
  if (!error || error.code !== 'INVALID_ARGUMENTS' || typeof error.message !== 'string') return value;
  const issues = parseJson(error.message);
  return Array.isArray(issues) ? { code: error.code, message: tr('调用参数未通过校验'), issues } : error;
}

function displayEntries(entry: Record<string, unknown>): [string, unknown][] {
  const { kind, label, text, reply, name, arguments: args } = entry;
  const message = kind === 'assistant' ? object(reply) : undefined;
  if (message) {
    return Object.entries({ ...(message.text ? { text: message.text } : {}),
      ...(Array.isArray(message.calls) && message.calls.length ? { calls: message.calls } : {}) });
  }
  if (typeof text === 'string') {
    const result = typeof label === 'string' ? archivedStructure(label, text)
      : kind === 'tool' ? toolEnvelope(parseJson(text)) : kind === 'notice' ? evidenceNotice(text)?.value : undefined;
    if (result !== undefined) return Object.entries({ ...entry, text: undefined, data: result }).filter(([, value]) => value !== undefined);
  }
  return Object.entries(entry).filter(([key]) => key !== 'preview' || entry.truncated !== true).map(([key, value]) => {
    if (key === 'error') return [key, errorFields(value)];
    if (key === 'arguments' && (typeof name === 'string' || typeof entry.server === 'string') && typeof args === 'string') {
      return [key, parseJson(args) ?? args];
    }
    return [key, value];
  });
}

export function toolErrorSummary(value: unknown, data?: unknown): string {
  const error = errorFields(value);
  const record = object(error);
  const message = record?.message ?? error;
  const code = String(record?.code ?? '');
  if (code === 'COMMAND_FAILED') {
    const exitCode = object(data)?.exitCode;
    const reported = typeof exitCode === 'number' ? String(exitCode) : /^Command exited with (-?\d+)\b/.exec(String(message))?.[1];
    return reported ? tr('退出码 {0}', reported) : tr('进程异常结束');
  }
  if (failureStatus().has(code)) return '';
  return briefErrors().get(code) ?? (typeof message === 'string' ? oneLine(message) : '');
}

export function toolStatus(envelope: ReturnType<typeof toolEnvelope>, ok = envelope?.ok): [string, Tone] | undefined {
  if (ok === false) return failureStatus().get(String(object(envelope?.error)?.code ?? '')) ?? [tr('失败'), 'error'];
  const data = object(envelope?.data);
  if (ok && data?.cached && (data.searchedAt || data.checkedAt)) return [tr('缓存复用'), 'muted'];
  if (ok && data?.searchedAt && Array.isArray(data.warnings) && data.warnings.length) return [tr('部分结果'), 'warning'];
  return statusFor(object(envelope?.data)?.status) ?? (ok === true ? [tr('已完成'), 'success'] : undefined);
}

export function toolCard(title: string, value: unknown, width: number, key: string, options: { args?: string; archiveId?: string; pending?: boolean } = {}): DisplayLine[] {
  const envelope = toolEnvelope(value);
  const data = envelope ? envelope.data : value;
  const record = object(data);
  const error = envelope?.error;
  const status: [string, Tone] | undefined = options.pending ? [tr('等待结果'), 'muted'] : toolStatus(envelope);
  const artifact = options.archiveId ?? (typeof envelope?.artifactId === 'string' ? envelope.artifactId : undefined);

  return framed(title, width, key, inner => {
    const rows: DisplayLine[] = [];
    const add = (title: string, name: string, body: DisplayLine[], tone: Tone = 'accent'): void => {
      if (rows.length) rows.push(blank);
      rows.push(section(title, inner, `${key}:${name}`, '', tone), ...body);
    };
    const args = options.args === undefined ? undefined : parseJson(options.args) ?? options.args;
    const parameters = object(args);
    if (args !== undefined && (!parameters || Object.keys(parameters).length > 0)) {
      add(tr('调用参数'), 'args', fields(args, inner, `${key}:args:fields`));
    }
    if (error) add(tr('错误'), 'error', fields(errorFields(error), inner, `${key}:error:fields`), 'error');

    const resultFields = record && Object.fromEntries(displayEntries(record));
    const outputNames = Object.entries(bodyLabels()).filter(([name]) =>
      typeof resultFields?.[name] === 'string' && (resultFields[name] !== '' || name !== 'stdout' && name !== 'stderr'));
    const metadata = resultFields && Object.fromEntries(Object.entries(resultFields).filter(([name, item]) =>
      !(Object.hasOwn(bodyLabels(), name) && typeof item === 'string') &&
      !(['timedOut', 'aborted', 'outputLimitReached'].includes(name) && item === false) && !(name === 'signal' && item === null)));
    if (metadata && envelope?.changeId) metadata.changeId = envelope.changeId;
    if (data !== undefined && (!metadata || Object.keys(metadata).length > 0 || !outputNames.length)) {
      add(tr('结果'), 'result', fields(metadata ?? data, inner, `${key}:result:fields`));
    }
    for (const [name, label] of outputNames) {
      add(label, name, preview(resultFields![name] as string, inner, `${key}:${name}:text`, name === 'stderr' ? 'warning' : 'normal'),
        name === 'stderr' ? 'warning' : 'accent');
    }

    if (artifact || envelope?.truncated || envelope?.archived || envelope?.changeId && !record) {
      const body: DisplayLine[] = [];
      if (envelope?.truncated || envelope?.archived) body.push(...lines(tr('这里显示的是结果预览。'), inner, 'muted', `${key}:excerpt`));
      if (envelope?.changeId && !record) body.push(...lines(tr('变更 ID  {0}', envelope.changeId), inner, 'muted', `${key}:change`));
      if (artifact) body.push(...lines(`/artifact ${artifact}${options.archiveId ? ' 0' : ''}`, inner, 'normal', `${key}:artifact`));
      add(options.archiveId ? tr('查看原文') : tr('归档证据'), 'evidence', body, 'muted');
    }
    return rows.length || options.pending ? rows : lines(tr('无返回内容'), inner, 'muted', `${key}:empty`);
  }, status);
}

const evidenceLabels = localized(() => [
  ['Harness file evidence ', tr('自动读取文件')],
  ['Harness search evidence.', tr('自动搜索文件')],
  ['Harness archive search evidence.', tr('自动检索历史')],
] as const);

export function evidenceTitle(text: string): string | undefined {
  return evidenceLabels().find(([prefix]) => text.startsWith(prefix))?.[1];
}

export function evidenceNotice(text: string): { title: string; value: unknown } | undefined {
  const title = evidenceTitle(text);
  const newline = text.indexOf('\n');
  if (!title || newline < 0) return undefined;
  const value = parseJson(text.slice(newline + 1));
  return value === undefined ? undefined : { title, value };
}

function readableText(value: unknown): string {
  if (Array.isArray(value)) return value.map(readableText).join('\n');
  const entry = object(value);
  return entry ? displayEntries(entry).map(([key, val]) => `${labelFor(key)}  ${readableText(val)}`).join('\n') : scalar(value);
}

/** Project the source before taking the keyword excerpt, so clipped JSON stays readable. */
export function searchText({ type, label, text }: { type: string; label: string; text: string }): string {
  let value: unknown = text;
  if (type === 'artifact') value = archivedStructure(label, text) ?? text;
  if (type === 'event') {
    value = parseJson(text) ?? text;
    const event = object(value);
    if (typeof event?.text === 'string') {
      if (event.kind === 'tool') value = parseJson(event.text) ?? event.text;
      else value = (event.kind === 'notice' ? evidenceNotice(event.text)?.value : undefined) ?? event.text;
    }
  }
  return terminalText(readableText(value));
}
