import type { TokenCounter } from './tokens.js';
import type { TurnItem } from './types.js';

type Page = {
  path: string; hash: string; content: string; startLine: number; endLine: number;
  offset: number; nextOffset: number | null;
};

function overlap(page: Page, previous: Page) {
  if (page.path !== previous.path || page.hash !== previous.hash || !previous.content) return;
  if (page.startLine === previous.startLine) {
    const first = Math.max(page.offset, previous.offset);
    const last = Math.min(page.offset + page.content.length, previous.offset + previous.content.length);
    const start = first - previous.offset;
    const end = last - previous.offset;
    if (first >= last || page.content.slice(first - page.offset, last - page.offset) !== previous.content.slice(start, end)) return;
    return { prefixText: page.content.slice(0, first - page.offset), suffixText: page.content.slice(last - page.offset),
      slice: { utf16: [start, end] }, unit: 'zero-based UTF-16 [start,end) in earlier content' };
  }
  if (page.offset || previous.offset || page.nextOffset !== null || previous.nextOffset !== null) return;
  const first = Math.max(page.startLine, previous.startLine);
  const last = Math.min(page.endLine, previous.endLine);
  if (first > last) return;
  const lines = page.content.split('\n');
  const before = lines.slice(0, first - page.startLine);
  const after = lines.slice(last - page.startLine + 1);
  const shared = previous.content.split('\n').slice(first - previous.startLine, last - previous.startLine + 1).join('\n');
  const prefixText = before.length ? before.join('\n') + '\n' : '';
  const suffixText = after.length ? '\n' + after.join('\n') : '';
  if (prefixText + shared + suffixText !== page.content) return;
  return { prefixText, suffixText, slice: { lines: [first, last] }, unit: 'inclusive file lines joined with LF' };
}

export function reuseOverlap(result: Record<string, unknown>, items: TurnItem[], tokens: TokenCounter, budget: number) {
  const page = result.data as Page;
  if (!items.length || !page?.hash || typeof page.content !== 'string' || page.content.length < 256 || page.content.length > budget * 24) return result;
  const { content, ...metadata } = page;
  let best = result;
  let cost: number | undefined;
  for (const item of items.slice(-64)) {
    if (item.kind !== 'tool') continue;
    let previous;
    try { previous = JSON.parse(item.text); } catch { continue; }
    if (!previous?.ok || previous.truncated || previous.archived || !previous.artifactId || typeof previous.data?.content !== 'string') continue;
    const match = overlap(page, previous.data);
    if (!match) continue;
    cost ??= Math.min(tokens.count(result) - 16, budget + 1);
    const candidate = { ...result, data: { ...metadata, unchanged: true,
      contentFrom: { callId: item.callId, artifactId: previous.artifactId, ...match.slice },
      prefixText: match.prefixText, suffixText: match.suffixText,
      assembly: `Exact page = prefixText + contentFrom (${match.unit}) + suffixText. Full page in result artifact.` } };
    const size = tokens.count(candidate);
    if (size < cost) { cost = size; best = candidate; }
  }
  return best;
}
