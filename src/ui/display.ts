import wrapAnsi from 'wrap-ansi';
import stringWidth from 'string-width';
import { terminalText } from '../security.js';
import type { palette } from './colors.js';
import { truncateCells } from './layout.js';

export type Tone = keyof typeof palette;
export interface InlineSpan { text: string; tone?: Tone; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; code?: boolean; cursor?: boolean }
export interface DisplayLine {
  text: string; tone: Tone; bold?: boolean; decorative?: boolean; spans?: InlineSpan[];
  anchor?: { key: string; offset: number }; item?: number; selected?: boolean;
  chatPart?: 'userHeading' | 'assistantHeading' | 'toolSummary';
  sessionActions?: { id: string; archived: boolean; running: boolean };
  sessionFrame?: { part: 'top' | 'body' | 'bottom'; current: boolean };
}

export type Field = [label: string, value: string, tone?: Tone];
export const blank: DisplayLine = { text: '', tone: 'normal' };
export const number = (value: number): string => value >= 1000000 ? `${(value / 1000000).toFixed(1).replace(/\.0$/, '')}M` : value >= 10000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : Math.round(value).toLocaleString('en-US');

export function oneLine(text: string): string {
  return terminalText(text).replace(/\s+/g, ' ').trim();
}

export function lines(text: string, width: number, tone: Tone = 'normal', anchorKey?: string): DisplayLine[] {
  const source = terminalText(text);
  let offset = 0;
  return wrapAnsi(source, Math.max(1, width), { hard: true, trim: false }).split('\n').map(text => {
    const found = source.indexOf(text, offset);
    const start = found >= 0 ? found : offset;
    offset = start + text.length;
    if (source[offset] === '\n') offset++;
    return { text, tone, ...(anchorKey ? { anchor: { key: anchorKey, offset: start } } : {}) };
  });
}

export function prefixedLines(text: string, width: number, prefix: string, tone: Tone = 'normal', anchorKey?: string): DisplayLine[] {
  const indent = ' '.repeat(stringWidth(prefix));
  return lines(text, width - indent.length, tone, anchorKey).map((line, index) => ({ ...line, text: `${index ? indent : prefix}${line.text}` }));
}

export function piece(text: string, tone: Tone = 'normal', bold = false): InlineSpan {
  return { text, tone, bold };
}

export function styled(spans: InlineSpan[], anchor?: DisplayLine['anchor']): DisplayLine {
  return { text: spans.map(span => span.text).join(''), tone: 'normal', spans, ...(anchor ? { anchor } : {}) };
}

export function rowSpans(row: DisplayLine): InlineSpan[] {
  return row.spans ?? [piece(row.text, row.tone, row.bold)];
}

export function frameRows(rows: DisplayLine[], innerWidth: number, outline: Tone = 'outline'): DisplayLine[] {
  return rows.map(row => {
    const framed = styled([piece('│ ', outline), ...rowSpans(row),
      piece(' '.repeat(Math.max(0, innerWidth - stringWidth(row.text))) + ' │', outline)], row.anchor);
    if (row.item !== undefined) framed.item = row.item;
    return framed;
  });
}

export function section(title: string, width: number, key: string, hint = '', tone: Tone = 'heading'): DisplayLine {
  const label = truncateCells(oneLine(title), width);
  const labelWidth = stringWidth(label);
  const hintWidth = stringWidth(hint);
  const tail = hint && labelWidth + hintWidth + 5 <= width ? hint : '';
  const ruleWidth = width - labelWidth - (tail ? hintWidth + 2 : 0) - 2;
  return styled([piece(label, tone, true), ...(ruleWidth >= 2 ? [piece('  ' + '─'.repeat(ruleWidth), 'outline')] : []),
    ...(tail ? [piece('  ' + tail, 'muted')] : [])], { key, offset: 0 });
}

export function properties(fields: Field[], width: number, key: string): DisplayLine[] {
  return fields.flatMap(([label, value, tone = 'normal'], index) => {
    const valueText = oneLine(value);
    const gap = width - stringWidth(label) - stringWidth(valueText);
    const anchor = { key: `${key}:${index}`, offset: 0 };
    return gap >= 2
      ? [styled([piece(label, 'muted'), piece(' '.repeat(gap)), piece(valueText, tone)], anchor)]
      : [...lines(label, width, 'muted', anchor.key), ...prefixedLines(valueText, width, width >= 4 ? '  ' : '', tone, anchor.key + ':value')];
  });
}

export function framed(title: string, width: number, key: string, body: (innerWidth: number) => DisplayLine[], status?: [label: string, tone: Tone]): DisplayLine[] {
  const anchor = { key, offset: 0 };
  if (width < 22 || status && stringWidth(status[0]) + 10 > width) return [section(title, width, key),
    ...(status ? lines(status[0], width, status[1], key + ':status') : []), ...body(width)];
  const badge = status ? ` ${status[0]} ` : '';
  const label = ' ' + truncateCells(oneLine(title), width - stringWidth(badge) - 7) + ' ';
  const rule = '─'.repeat(width - stringWidth(label) - stringWidth(badge) - 3);
  return [
    styled([piece('╭─', 'outline'), piece(label, 'heading', true), piece(rule, 'outline'),
      ...(status ? [piece(badge, status[1], true)] : []), piece('╮', 'outline')], anchor),
    ...frameRows(body(width - 4), width - 4),
    { text: '╰' + '─'.repeat(width - 2) + '╯', tone: 'outline' },
  ];
}
