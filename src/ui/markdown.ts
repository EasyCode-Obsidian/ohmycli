import { locale, tr } from '../i18n.js';
import { marked, type Token, type Tokens } from 'marked';
import { common, createLowlight } from 'lowlight';
import { decodeHTML } from 'entities';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import { terminalText } from '../security.js';
import { truncateCells } from './layout.js';
import type { DisplayLine, InlineSpan, Tone } from './view.js';

const highlighter = createLowlight(common);
type Style = Omit<InlineSpan, 'text'>;
const span = (text: string, style: Style = {}): InlineSpan => ({ text: terminalText(text), ...style });
const plain = (spans: InlineSpan[]): string => spans.map(item => item.text).join('');

/** Tolerate common assistant labels such as **注意：**正文 without changing stored Markdown. */
function assistantLabels(text: string, style: Style): InlineSpan[] | null {
  if (text.includes('`')) return null;
  const pattern = /(?<![\\*\p{L}\p{N}_])\*\*([^\s*](?:[^*`\n]{0,158}?[^\s*])?)([ \t]*)\*\*/gu;
  const result: InlineSpan[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const body = match[1]!;
    const trailing = match[2]!;
    if (!trailing && !/[：:。！？!?；;，,）)】\]]$/u.test(body)) continue;
    const index = match.index!;
    if (index > cursor) result.push(span(decodeHTML(text.slice(cursor, index)).replace(/\n/g, ' '), style));
    result.push(...inline(marked.Lexer.lexInline(body), { ...style, bold: true, tone: style.tone ?? 'markdownStrong' }, false));
    if (trailing) result.push(span(trailing, style));
    cursor = index + match[0].length;
  }
  if (!result.length) return null;
  if (cursor < text.length) result.push(span(decodeHTML(text.slice(cursor)).replace(/\n/g, ' '), style));
  return result;
}

function inline(tokens: Token[], style: Style = {}, tolerantLabels = false): InlineSpan[] {
  const result: InlineSpan[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'strong': result.push(...inline((token as Tokens.Strong).tokens, { ...style, bold: true, tone: style.tone ?? 'markdownStrong' }, tolerantLabels)); break;
      case 'em': result.push(...inline((token as Tokens.Em).tokens, { ...style, italic: true }, tolerantLabels)); break;
      case 'del': result.push(...inline((token as Tokens.Del).tokens, { ...style, strike: true }, tolerantLabels)); break;
      case 'codespan': result.push(span((token as Tokens.Codespan).text, { ...style, code: true, tone: 'markdownCode' })); break;
      case 'br': result.push(span('\n', style)); break;
      case 'link': {
        const link = token as Tokens.Link;
        const label = inline(link.tokens, { ...style, underline: true, tone: 'markdownLink' }, tolerantLabels);
        result.push(...label);
        const url = terminalText(decodeHTML(link.href));
        if (url && url !== plain(label)) result.push(span(` (${url})`, { ...style, tone: 'muted' }));
        break;
      }
      case 'image': {
        const image = token as Tokens.Image;
        result.push(span(tr('[图片: {0}] ({1})', decodeHTML(image.text || 'image'), decodeHTML(image.href)), { ...style, tone: 'muted' })); break;
      }
      case 'html': {
        const value = String(token.text ?? token.raw);
        result.push(span(/^<br\s*\/?\s*>$/i.test(value) ? '\n' : decodeHTML(value), style)); break;
      }
      default: {
        const generic = token as Tokens.Generic;
        if (Array.isArray(generic.tokens)) result.push(...inline(generic.tokens, style, tolerantLabels));
        else {
          const text = String(generic.text ?? generic.raw ?? '');
          const repaired = tolerantLabels && token.type === 'text' && !generic.escaped && !generic.raw.includes('\\*') ? assistantLabels(text, style) : null;
          result.push(...(repaired ?? [span(decodeHTML(text).replace(/\n/g, ' '), style)]));
        }
      }
    }
  }
  return result;
}

/** Wrap plain text once, then project styles back by character ranges. No terminal escapes are accepted. */
function wrap(spans: InlineSpan[], width: number, key: string, wordWrap = true): DisplayLine[] {
  let source = plain(spans);
  const safe = terminalText(source);
  // Also redact secrets assembled across Markdown token boundaries.
  if (safe !== source) { source = safe; spans = [span(safe)]; }
  let end = 0;
  const ranges = spans.map(item => { const start = end; end += item.text.length; return { start, end, item }; });
  let cursor = 0;
  return wrapAnsi(source, Math.max(1, width), { hard: true, trim: false, wordWrap }).split('\n').map(text => {
    const found = source.indexOf(text, cursor); const start = found >= 0 ? found : cursor;
    const finish = start + text.length;
    cursor = finish + (source[finish] === '\n' ? 1 : 0);
    const styled = ranges.filter(range => range.end > start && range.start < finish).map(range => ({ ...range.item, text: source.slice(Math.max(start, range.start), Math.min(finish, range.end)) }));
    return { text, spans: styled, tone: 'normal', anchor: { key, offset: start } };
  });
}

function prefix(rows: DisplayLine[], first: string, rest = ' '.repeat(stringWidth(first)), tone: Tone = 'muted'): DisplayLine[] {
  return rows.map((row, index) => {
    const text = index === 0 ? first : rest;
    return { ...row, text: text + row.text, spans: [span(text, { tone }), ...(row.spans ?? [span(row.text, { tone: row.tone })])] };
  });
}

interface HighlightNode { type: string; value?: string; properties?: { className?: unknown }; children?: HighlightNode[] }
function codeSpans(text: string, language: string): InlineSpan[] {
  if (!language || text.length > 100000 || !highlighter.registered(language)) return [span(text)];
  try {
    const root = highlighter.highlight(language, text) as unknown as HighlightNode;
    const result: InlineSpan[] = [];
    const visit = (node: HighlightNode, style: Style): void => {
      if (node.type === 'text') { result.push(span(node.value ?? '', style)); return; }
      const classes = Array.isArray(node.properties?.className) ? node.properties.className.join(' ') : '';
      const tone: Tone = /comment|meta/.test(classes) ? 'muted' : /string|regexp|addition/.test(classes) ? 'success'
        : /number|literal|attribute/.test(classes) ? 'markdownStrong' : /keyword/.test(classes) ? 'accent'
        : /built_in|title|type/.test(classes) ? 'info' : /deletion/.test(classes) ? 'error' : style.tone ?? 'normal';
      for (const child of node.children ?? []) visit(child, { ...style, tone });
    };
    visit(root, {}); return result;
  } catch { return [span(text)]; }
}

function renderTable(table: Tokens.Table, width: number, key: string, tolerantLabels: boolean): DisplayLine[] {
  const headers = table.header.map(cell => inline(cell.tokens, {}, tolerantLabels));
  const records = table.rows.map(row => row.map(cell => inline(cell.tokens, {}, tolerantLabels)));
  const count = headers.length;
  if (!count) return [];
  const frameWidth = 3 * count + 1;
  const available = width - frameWidth;
  if (available < count * 4) {
    const output: DisplayLine[] = [];
    records.forEach((row, rowIndex) => {
      if (rowIndex) output.push({ text: '', tone: 'normal' });
      let rowLine = 0;
      row.forEach((cell, column) => output.push(...wrap([span(`${plain(headers[column] ?? []) || tr('列 {0}', column + 1)}: `, { bold: true, tone: 'markdownHeading' }), ...cell], width, `${key}:row:${rowIndex}`).map(line => ({ ...line, anchor: { key: `${key}:row:${rowIndex}`, offset: rowLine++ } }))));
    });
    return output.length ? output : wrap(headers.flatMap((header, index) => index ? [span(' / '), ...header] : header), width, key);
  }
  const desired = headers.map((header, column) => Math.max(3, stringWidth(plain(header)), ...records.map(row => stringWidth(plain(row[column] ?? [])))));
  const sizes = desired.map(size => Math.min(size, Math.floor(available / count)));
  let remaining = available - sizes.reduce((sum, size) => sum + size, 0);
  while (remaining > 0) {
    let grew = false;
    for (let i = 0; i < count && remaining > 0; i++) if (sizes[i]! < desired[i]!) { sizes[i] = sizes[i]! + 1; remaining--; grew = true; }
    if (!grew) break;
  }
  const output: DisplayLine[] = [];
  const segments = sizes.map(size => '─'.repeat(size + 2));
  const rule = (left: string, joint: string, right: string, offset: number): DisplayLine => ({
    text: left + segments.join(joint) + right, tone: 'outline', anchor: { key: `${key}:rule`, offset },
  });
  const renderRow = (cells: InlineSpan[][], rowIndex: number, heading: boolean): void => {
    const wrapped = sizes.map((size, column) => wrap((cells[column] ?? []).map(item => heading ? { ...item, bold: true, tone: item.tone ?? 'markdownHeading' } : item), size, `${key}:row:${rowIndex}:cell:${column}`));
    const height = Math.max(1, ...wrapped.map(cell => cell.length));
    for (let line = 0; line < height; line++) {
      const spans: InlineSpan[] = [span('│ ', { tone: 'outline' })];
      for (let column = 0; column < count; column++) {
        if (column) spans.push(span(' │ ', { tone: 'outline' }));
        const cell = wrapped[column]![line];
        const padding = Math.max(0, sizes[column]! - stringWidth(cell?.text ?? ''));
        const left = table.align[column] === 'right' ? padding : table.align[column] === 'center' ? Math.floor(padding / 2) : 0;
        spans.push(span(' '.repeat(left)), ...(cell?.spans ?? []), span(' '.repeat(padding - left)));
      }
      spans.push(span(' │', { tone: 'outline' }));
      output.push({ text: plain(spans), spans, tone: 'normal', anchor: { key: `${key}:row:${rowIndex}`, offset: line } });
    }
  };
  output.push(rule('╭', '┬', '╮', 0));
  renderRow(headers, -1, true);
  records.forEach((row, index) => {
    output.push(rule('├', '┼', '┤', index + 1));
    renderRow(row, index, false);
  });
  output.push(rule('╰', '┴', '╯', records.length + 1));
  return output;
}

export type MarkdownCache = Array<{signature: string; rows: DisplayLine[]} | undefined>;

function blocks(tokens: Token[], width: number, key: string, depth: number, tolerantLabels: boolean, proseWidth: number, cache?: MarkdownCache): DisplayLine[] {
  if (cache) cache.length = tokens.length;
  const textWidth = Math.min(width, proseWidth);
  if (depth > 16) return wrap([span(tokens.map(token => token.raw).join(''))], textWidth, key);
  const output: DisplayLine[] = [];
  const gap = (): void => { if (output.length && output.at(-1)!.text !== '') output.push({ text: '', tone: 'normal' }); };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!; const blockKey = `${key}:block:${index}`;
    if (token.type === 'space' || token.type === 'def') { if (token.type === 'space') gap(); continue; }
    if (output.length) gap();
    const signature = cache ? JSON.stringify([key, width, tolerantLabels, proseWidth, locale(), token]) : '';
    const existing = cache?.[index];
    if (existing && existing.signature === signature) {
      output.push(...existing.rows);
      continue;
    }
    const start = output.length;
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading;
        output.push(...wrap(inline(heading.tokens, { bold: true, underline: heading.depth === 1, tone: 'markdownHeading' }, tolerantLabels), textWidth, blockKey));
        break;
      }
      case 'paragraph': case 'text': output.push(...wrap(inline(token.tokens ?? marked.Lexer.lexInline(String(token.text ?? token.raw)), {}, tolerantLabels), textWidth, blockKey)); break;
      case 'code': {
        const code = token as Tokens.Code; const language = (code.lang ?? '').split(/\s/)[0] ?? '';
        if (width < 14) {
          output.push(...wrap(codeSpans(code.text, language), width, blockKey, false));
          break;
        }
        const body = wrap(codeSpans(code.text, language), width - 4, blockKey, false);
        const label = language ? ` ${truncateCells(language, width - 6)} ` : '';
        const frameWidth = body.reduce((widest, line) => Math.max(widest, stringWidth(line.text) + 4), Math.max(12, stringWidth(label) + 3));
        const topSpans = [span('╭─', { tone: 'outline' }), span(label, { tone: 'markdownCode' }),
          span('─'.repeat(frameWidth - stringWidth(label) - 3) + '╮', { tone: 'outline' })];
        output.push({ text: plain(topSpans), tone: 'outline', spans: topSpans, anchor: { key: `${blockKey}:start`, offset: 0 } });
        for (const line of body) {
          const spans = [span('│ ', { tone: 'outline' }), ...(line.spans ?? [span(line.text)]),
            span(' '.repeat(frameWidth - stringWidth(line.text) - 4) + ' │', { tone: 'outline' })];
          output.push({ ...line, text: plain(spans), spans });
        }
        output.push({ text: '╰' + '─'.repeat(frameWidth - 2) + '╯', tone: 'outline', anchor: { key: `${blockKey}:end`, offset: 0 } });
        break;
      }
      case 'blockquote': {
        const marker = width >= 4 ? '│ ' : '';
        output.push(...prefix(blocks((token as Tokens.Blockquote).tokens, width - marker.length,
          blockKey, depth + 1, tolerantLabels, Math.max(1, textWidth - marker.length)), marker, marker, 'markdownQuote'));
        break;
      }
      case 'list': {
        const list = token as Tokens.List;
        list.items.forEach((item, itemIndex) => {
          const marker = item.task ? item.checked ? '☑ ' : '☐ ' : list.ordered ? `${Number(list.start) + itemIndex}. ` : '• ';
          const markerTone = item.task && item.checked ? 'success' : 'accent';
          const itemKey = `${blockKey}:item:${itemIndex}`;
          const markerWidth = stringWidth(marker);
          const indent = markerWidth + 2 <= width ? markerWidth : 0;
          const body = blocks(item.tokens.filter(child => child.type !== 'checkbox'), width - indent,
            itemKey, depth + 1, tolerantLabels, Math.max(1, textWidth - indent));
          if (indent) output.push(...prefix(body.length ? body : [{ text: '', tone: 'normal' }], marker, undefined, markerTone));
          else output.push(...wrap([span(marker.trimEnd(), { tone: markerTone })], width, `${itemKey}:marker`), ...body);
        }); break;
      }
      case 'table': output.push(...renderTable(token as Tokens.Table, width, blockKey, tolerantLabels)); break;
      case 'hr': output.push({ text: '─'.repeat(Math.max(1, Math.min(width, 60))), tone: 'muted', anchor: { key: blockKey, offset: 0 } }); break;
      case 'html': output.push(...wrap([span(decodeHTML(String(token.text ?? token.raw)))], textWidth, blockKey)); break;
      default: output.push(...wrap([span(decodeHTML(String((token as Tokens.Generic).text ?? token.raw)))], textWidth, blockKey));
    }
    if (cache) cache[index] = {signature, rows: output.slice(start)};
  }
  while (output.at(-1)?.text === '') output.pop();
  return output;
}

export function markdownLines(source: string, width: number, anchorKey = 'markdown', options: { tolerantLabels?: boolean; proseWidth?: number; cache?: MarkdownCache | undefined } = {}): DisplayLine[] {
  const text = terminalText(source);
  const proseWidth = Math.min(width, options.proseWidth ?? width);
  try { return blocks(marked.lexer(text, { gfm: true, breaks: true }), Math.max(1, width), anchorKey, 0, options.tolerantLabels ?? false, Math.max(1, proseWidth), options.cache); }
  catch { return wrap([span(text)], proseWidth, anchorKey); }
}
