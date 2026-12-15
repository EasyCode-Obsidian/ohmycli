import { tr, locale, localized } from '../i18n.js';
import stringWidth from 'string-width';
import { defaultAssistantName, defaultUserName } from '../config.js';
import { cacheReadRatio } from '../metrics.js';
import type { TurnSpeed, Usage } from '../types.js';
import { speedLabel } from './speed.js';
import { blank, frameRows, lines, number, oneLine, piece, rowSpans, styled, type DisplayLine, type Tone } from './display.js';
import { truncateCells } from './layout.js';
import { markdownLines, type MarkdownCache } from './markdown.js';

const minimumMessageCardWidth = 8;

export type MessageDetails = {
  proseWidth?: number;
  timestamp: string | number | undefined;
  assistantName?: string | undefined;
  userName?: string | undefined;
  tools?: DisplayLine[];
  estimatedTokens?: number | undefined;
  runDurationMs?: number | undefined;
  turnSpeed?: TurnSpeed | undefined;
  usage?: Usage | undefined;
  pending?: boolean;
  streaming?: boolean;
  streamCache?: MarkdownCache;
  roomy?: boolean;
  compact?: boolean;
  expanded?: boolean;
};

const messageDate = localized(() => new Intl.DateTimeFormat(locale() === 'zh' ? 'zh-CN' : 'en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}));

function messageDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

function messageTimes(timestamp: MessageDetails['timestamp']): string[] {
  const date = new Date(timestamp ?? NaN);
  if (Number.isNaN(date.getTime())) return [];
  const stamp = messageDate().format(date).replace(', ', ' ');
  const today = new Date();
  const clock = stamp.slice(-8);
  const value = date.toDateString() === today.toDateString() ? clock : date.getFullYear() === today.getFullYear() ? stamp.slice(5) : stamp;
  return [value, clock, clock.slice(0, 5)];
}

function messageMetadata(details: MessageDetails, width: number, key: string): DisplayLine[] {
  const fields: [label: string, value: string, unit?: string][] = [];
  if (details.estimatedTokens !== undefined) fields.push([tr('估算'), number(details.estimatedTokens), 'Token']);
  if (details.usage?.reported) {
    fields.push([tr('输入'), number(details.usage.inputTokens), 'Token'], [tr('输出'), number(details.usage.outputTokens), 'Token']);
  }
  if (details.runDurationMs !== undefined) fields.push([tr('总耗时'), messageDuration(details.runDurationMs)]);

  const rows: DisplayLine[] = [];
  for (const [index, [name, value, unit]] of fields.entries()) {
    const suffix = unit ? ` ${unit}` : '';
    const field = `${name} ${value}${suffix}`;
    const fieldWidth = stringWidth(field);
    if (fieldWidth > width) {
      rows.push(...lines(field, width, 'muted', `${key}:${index}`));
      continue;
    }

    const bracketed = fieldWidth + 4 <= width;
    const parts = [piece(`${name} `, 'muted'), piece(value, 'secondary'), piece(suffix, 'muted')];
    const label = bracketed ? [piece('[ ', 'muted'), ...parts, piece(' ]', 'muted')] : parts;
    const labelWidth = fieldWidth + (bracketed ? 4 : 0);
    const previous = rows.at(-1);
    if (previous?.anchor?.key === key && stringWidth(previous.text) + 1 + labelWidth <= width) {
      rows[rows.length - 1] = styled([...rowSpans(previous), piece(' '), ...label], previous.anchor);
    } else {
      rows.push(styled(label, { key, offset: index }));
    }
  }
  if (details.turnSpeed) rows.push(...lines(speedLabel(details.turnSpeed), width, 'secondary', key + ':speed'));
  return rows;
}

export function messageInnerWidth(width: number): number {
  return width >= minimumMessageCardWidth ? width - 4 : width;
}

function chatTime(timestamp: MessageDetails['timestamp'], available: number): string {
  const [stamp, clock] = messageTimes(timestamp);
  if (!stamp || !clock) return '';
  return [stamp.slice(0, -3), clock.slice(0, -3)].find(value => stringWidth(value) <= available) ?? '';
}

function chatMetadata(details: MessageDetails, width: number, key: string): DisplayLine[] {
  const fields: [string, string, Tone][] = [];
  const { usage, runDurationMs } = details;
  if (runDurationMs !== undefined) fields.push([tr('耗时'), messageDuration(runDurationMs), 'secondary']);
  if (usage?.reported) {
    fields.push([tr('输入'), number(usage.inputTokens), 'input'], [tr('输出'), number(usage.outputTokens), 'output']);
    const ratio = cacheReadRatio(usage);
    if (ratio !== null) fields.push([tr('缓存'), ratio > 0 && ratio < 0.01 ? '<1%' : `${Math.round(ratio * 100)}%`, ratio ? 'success' : 'muted']);
  }
  const rows: DisplayLine[] = [];
  for (const [index, [label, value, tone]] of fields.entries()) {
    const field = `${label} ${value}`;
    const parts = [piece(`${label} `, 'muted'), piece(value, tone)];
    const previous = rows.at(-1);
    if (previous && stringWidth(previous.text + '  ·  ' + field) <= width) {
      rows[rows.length - 1] = styled([...rowSpans(previous), piece('  ·  ', 'muted'), ...parts], previous.anchor);
    } else if (stringWidth(field) <= width) {
      rows.push(styled(parts, { key: `${key}:metadata:${index}`, offset: 0 }));
    } else rows.push(...lines(field, width, 'muted', `${key}:metadata:${index}`));
  }
  if (details.turnSpeed) rows.push(...lines(speedLabel(details.turnSpeed), width, 'secondary', key + ':speed'));
  return rows;
}

function chatMessage(title: string, assistant: boolean, width: number, details: MessageDetails, key: string,
  body: DisplayLine[], plain: boolean): DisplayLine[] {
  const mark = plain ? '' : assistant ? '◆ ' : '› ';
  const indent = ' '.repeat(stringWidth(mark));
  const clock = chatTime(details.timestamp, width - stringWidth(mark + title) - 2);
  const time = clock ? '  ' + clock : '';
  const tone = details.pending ? 'muted' : assistant ? 'assistantTitle' : 'userTitle';
  const heading = styled([piece(mark + title, tone, true), piece(time, 'muted')],
    { key: `${key}:heading`, offset: 0 });
  if (!plain) heading.chatPart = assistant ? 'assistantHeading' : 'userHeading';
  const rows = [heading];
  if (details.roomy !== false && !plain && body[0]?.text) rows.push(blank);
  for (const row of body) rows.push(styled([piece(indent), ...rowSpans(row)], row.anchor));
  const tools = details.tools ?? [];
  for (const [index, row] of tools.entries()) {
    const branch = details.expanded ? indent : index === tools.length - 1 ? '  ╰ ' : '  │ ';
    const activity = plain ? row : styled([piece(branch, 'assistantOutline'), ...rowSpans(row)], row.anchor);
    if (!details.expanded && !plain) activity.chatPart = 'toolSummary';
    rows.push(activity);
  }
  if (details.expanded) {
    for (const row of chatMetadata(details, width - indent.length, key)) {
      rows.push(styled([piece(indent), ...rowSpans(row)], row.anchor));
    }
  }
  return rows;
}

export function messageLines(text: string, width: number, role: 'user' | 'assistant', key: string,
  details: MessageDetails = { timestamp: undefined }): DisplayLine[] {
  const assistant = role === 'assistant';
  const framed = width >= minimumMessageCardWidth;
  const plain = !framed || process.env.INK_SCREEN_READER === 'true';
  const inner = details.compact && plain ? width : messageInnerWidth(width);
  const outline = assistant ? 'assistantOutline' : 'userOutline';
  const dividerTone = assistant ? 'assistantDivider' : 'userDivider';
  const defaultName = assistant ? defaultAssistantName : defaultUserName;
  const name = assistant ? details.assistantName : details.userName;
  const fallback = assistant ? tr('助手') : tr('你');
  const label = details.pending ? tr('待处理') : !name || name === defaultName ? fallback : oneLine(name) || fallback;
  const title = truncateCells(label, inner);
  const headKey = `${key}:heading`;

  // Reserve the assistant cursor cell during streaming and after completion.
  const bodyWidth = Math.max(1, inner - Number(assistant));
  const body = markdownLines(text, bodyWidth, key, { tolerantLabels: assistant, proseWidth: details.proseWidth ?? 120, cache: details.streamCache });
  if (!body.length && !details.tools?.length) body.push(blank);
  if (assistant && details.streaming && inner > 1 && body.length) {
    const last = body.at(-1)!;
    body[body.length - 1] = styled([...rowSpans(last), { text: ' ', cursor: true }], last.anchor);
  }
  if (details.compact) return chatMessage(title, assistant, width, details, key, body, plain);
  const titleWidth = stringWidth(title);
  const titleTone = details.pending ? 'muted' : assistant ? 'assistantTitle' : 'userTitle';
  const times = messageTimes(details.timestamp);
  const time = times.find(value => titleWidth + 1 + stringWidth(value) <= inner);
  const timestamp = (value: string, space: number) => piece(' '.repeat(space - stringWidth(value)) + value, 'muted');
  const header = [styled([piece(title, titleTone, true),
    ...(time ? [timestamp(time, inner - titleWidth)] : [])], { key: headKey, offset: 0 })];
  if (!time) {
    const next = times.find(value => stringWidth(value) <= inner);
    if (next) header.push(styled([timestamp(next, inner)], { key: headKey, offset: 1 }));
  }
  const tools = details.tools?.length ? [styled([piece(truncateCells(tr('工具调用'), inner), 'muted', true)],
    { key: `${key}:tools`, offset: 0 }), ...details.tools] : [];
  const footer = messageMetadata(details, inner, `${key}:metadata`);
  const paddedBody = framed && details.roomy !== false && body.length ? [blank, ...body, blank] : body;
  const sections = [header, paddedBody, tools, footer].filter(section => section.length);
  if (!framed) return sections.flat();
  const rule = '─'.repeat(inner);
  const divider = { ...styled([piece('│ ', outline), piece(rule, dividerTone), piece(' │', outline)]), decorative: true };
  return [
    { text: `╭─${rule}─╮`, tone: outline, decorative: true },
    ...sections.flatMap((section, index) => [...(index ? [divider] : []), ...frameRows(section, inner, outline)]),
    { text: `╰─${rule}─╯`, tone: outline, decorative: true },
  ];
}

export function appendMessage(result: DisplayLine[], message: DisplayLine[], width: number, roomy: boolean): void {
  if (!message.length) return;
  const heading = message[0]!.chatPart;
  const continuation = result.at(-1)?.chatPart === 'toolSummary' && heading === 'assistantHeading';
  const rows = continuation ? message.slice(1) : message;
  const previousHeading = heading === 'userHeading'
    ? result.findLast(row => row.chatPart === 'userHeading' || row.chatPart === 'assistantHeading')
    : undefined;
  if (previousHeading?.chatPart === 'assistantHeading') {
    result.push({ text: '─'.repeat(width), tone: 'turnDivider', decorative: true });
  } else if (roomy && result.at(-1)?.text && rows[0]?.text) result.push(blank);
  result.push(...rows);
}
