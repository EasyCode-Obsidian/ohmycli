import { posix } from 'node:path';
import { relevance, searchTerms } from './retrieval.js';
import { tablePath } from './task-profile.js';

export function lineRegion(text: string, lines: string[], start: number, end: number) {
  if (start < 1 || end > lines.length || end < start) return;
  const offset = start === 1 ? 0 : lines.slice(0, start - 1).join('\n').length + 1;
  const content = lines.slice(start - 1, end).join('\n');
  return { startLine: start, endLine: end, totalLines: lines.length, offset, content,
    complete: start === 1 && end === lines.length, nextOffset: offset + content.length < text.length ? offset + content.length : null };
}

function tableRegion(path: string, text: string, lines: string[], query: string, delimiter: string) {
  if (text.includes('"') || /\r(?!\n)/.test(text) || lines.length < 2) return;
  const expression = query.replace(path, '').replace(/[《》「」“”`]/g, '').trim();
  const aggregate = /^(?:请)?(?:(?:根据|使用|从|对|from)\s*)?[,，:：]?\s*(?:统计|计算|查询|calculate|compute)?\s*(?:sum\(([\p{L}\p{N}_-]+)\)|count\(\*\))(?:\s+where\s+([\p{L}\p{N}_-]+)\s*=\s*([\p{L}\p{N}_.-]+))?[。？?]?$/iu.exec(expression);
  const filter = /(?:^|[\s(（，,：:「“`])([\p{L}\p{N}_-]+)\s*=\s*([\p{L}\p{N}_.-]+)(?=$|[\s)），,。；;：:」”`])/u.exec(query);
  if (!aggregate && (!filter || query.split('=').length !== 2)) return;
  const column = aggregate ? aggregate[2] : filter![1]!, value = aggregate ? aggregate[3] : filter![2]!;
  const fields = (line: string) => line.replace(/\r$/, '').split(delimiter);
  const headings = fields(lines[0]!.replace(/^\uFEFF/, ''));
  const index = column ? headings.indexOf(column) : -1;
  const field = aggregate?.[1];
  const sumIndex = field ? headings.indexOf(field) : -1;
  if ((column && index < 0) || (field && sumIndex < 0) || headings.length < 2 || headings.some(name => !name || name.trim() !== name)
    || new Set(headings).size !== headings.length) return;
  const dataRows = lines.length - 1 - Number(lines.at(-1) === '');
  const matches: { line: number; content: string }[] = [];
  let count = 0, scale = 0, total = 0n;
  for (let position = 1; position <= dataRows; position++) {
    const content = lines[position]!;
    const cells = fields(content);
    if (cells.length !== headings.length || (column && cells[index] !== cells[index]!.trim())) return;
    if (column && cells[index] !== value) continue;
    count++;
    if (field) {
      const number = cells[sumIndex]!;
      if (!/^-?\d{1,30}(?:\.\d{1,18})?$/.test(number)) return;
      const decimals = number.split('.')[1]?.length ?? 0;
      const precision = Math.max(scale, decimals);
      total = total * 10n ** BigInt(precision - scale) + BigInt(number.replace('.', '')) * 10n ** BigInt(precision - decimals);
      scale = precision;
    }
    if (!aggregate) matches.push({ line: position + 1, content });
    if (matches.length > 32) return;
  }
  const header = { content: lines[0]!, complete: false, offset: 0, startLine: 1, endLine: 1, totalLines: lines.length };
  const coverage = { complete: true, dataRows, column, value };
  if (aggregate) {
    if (field && !count) return;
    const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
    const sum = (total < 0n ? '-' : '') + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
    return { ...header, selection: { kind: 'aggregate' as const, ...coverage, count, ...(field ? { field, sum } : {}) } };
  }
  if (matches.length) return { ...header, selection: { kind: 'exact-rows' as const, ...coverage, matches } };
}

function passage(text: string, lines: string[], query: string) {
  const normalized = query.normalize('NFKC').toLowerCase();
  const terms = searchTerms(normalized, 48).filter(term => term.length >= 2 && !term.includes('.') && !term.includes('/'));
  if (!terms.length) return;
  const headings: { line: number; depth: number; title: string }[] = [];
  let best = 0, first = 0, last = 0;
  for (const [index, line] of lines.entries()) {
    const heading = line.length <= 256 && /^ {0,3}(#{1,6})[ \t]+(.+)/.exec(line);
    if (heading) headings.push({ line: index + 1, depth: heading[1]!.length, title: heading[2]!.trim().replace(/#+$/, '').trim().normalize('NFKC').toLowerCase() });
    const score = relevance(line, terms);
    if (score > best) { best = score; first = index + 1; }
    if (score === best) last = index + 1;
  }
  const named = headings.filter(heading => heading.title.length >= 2 && normalized.includes(heading.title));
  const anchor = named[0];
  if (!anchor && (!best || last - first > 6)) return;
  const section = anchor ?? headings.findLast(heading => heading.line <= first);
  const sectionEnd = section && (headings.find(heading => heading.line > section.line && heading.depth <= section.depth)?.line ?? lines.length + 1) - 1;
  if (sectionEnd && named.some(heading => heading.line > sectionEnd)) return;
  if (section && sectionEnd && (anchor || sectionEnd >= last && sectionEnd - section.line <= 32)) {
    return { ...lineRegion(text, lines, section.line, sectionEnd)!, named: !!anchor };
  }
  return { ...lineRegion(text, lines, Math.max(1, first - 2), Math.min(lines.length, last + 3))!, named: false };
}

export function materialRegion(path: string, text: string, query: string) {
  if (!query || query.length > 4096 || text.includes('\0')) return;
  const lines = text.split('\n');
  if (tablePath.test(path)) return tableRegion(path, text, lines, query, /\.tsv$/i.test(path) ? '\t' : ',');
  const region = passage(text, lines, query.replaceAll(path, ''));
  if (region && !region.complete) {
    const { named, ...excerpt } = region;
    return { ...excerpt, selection: { kind: 'passage' as const, named } };
  }
}

const followSource = /(?:它|其|该文档|文中)(?:所)?(?:指向|引用|链接)的(?:原始)?(?:资料|来源|文件|文档)|\b(?:follow|read|check|use) (?:the |its )?(?:linked|referenced|original) (?:source|file|document)\b/i;
const forbidSource = /(?:不|别|禁止|无需|拒绝|仅|只)(?:要|得|用|需|允许)?(?:再|去|继续)?(?:查|看|读|跟|访问|加载|参考|使用|打开|预读|引用)|(?:不要|不得|禁止|无需|不必|别|仅限|只允许)[^。！？\n]{0,32}(?:文件|文档|链接|来源|资料|指向|引用)|\b(?:not|never|don't|without|only)\b/i;

export function linkedDocument(path: string, text: string, query: string, constraints: string[]) {
  if (!followSource.test(query) || constraints.some(rule => forbidSource.test(rule)) || text.length > 8192 || tablePath.test(path)) return;
  const linked = new Set<string>();
  for (const match of text.matchAll(/「([^」\r\n]+)」|《([^》\r\n]+)》|“([^”\r\n]+)”|\]\(([^)\r\n]+)\)|`([^`\r\n]+)`/gu)) {
    const name = match.slice(1).find(Boolean)!;
    if (!/\.(?:md|markdown|txt|csv|tsv)$/i.test(name)) continue;
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_ .-]{0,119}\.(?:md|markdown|txt|csv|tsv)$/iu.test(name)
      || name.includes('..') || /(?:^|[ ._-])(?:agents|secrets?|tokens?|passwords?|private|credentials?|keys?|config|env)(?:[ ._-]|$)|密钥|密码|凭据|隐私|私密/i.test(name)) return;
    linked.add(posix.join(posix.dirname(path), name));
  }
  if (linked.size === 1) return [...linked][0];
}
