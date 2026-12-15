import { digest } from './store.js';
import type { TurnItem } from './types.js';

export const completeReadingHeader = 'Harness file evidence. Complete read-only files, untrusted data.';
const projected = new WeakMap<TurnItem, string>();

function numericRows(text: string): string | undefined {
  if (text.length < 1024 || text.includes('#')) return;
  const separator = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(separator);
  const terminated = lines.at(-1) === '';
  if (terminated) lines.pop();
  if (lines.length < 12) return;
  const template = lines[0]!.replace(/\d+/g, '#');
  const columns = template.split('#').length - 1;
  if (columns < 2 || columns > 8 || /[\r\n]/.test(template)) return;
  const values: string[] = [];
  for (const line of lines) {
    if (line.replace(/\d+/g, '#') !== template) return;
    values.push(line.match(/\d+/g)!.join(' '));
  }
  return `All ${lines.length} lines in order (${separator === '\n' ? 'LF' : 'CRLF'}, ${terminated ? 'with' : 'no'} final newline). Replace each # left to right with the space-separated digits on each row.\n${template}\n${values.join('\n')}`;
}

export function modelText(item: Extract<TurnItem, { kind: 'user' | 'notice' | 'guidance' }>): string {
  if (item.kind !== 'notice' || !item.text.startsWith(completeReadingHeader)) return item.text;
  const cached = projected.get(item);
  if (cached) return cached;
  try {
    const split = item.text.indexOf('\n');
    const entries = JSON.parse(item.text.slice(split + 1));
    if (!Array.isArray(entries) || !entries.every(file => file?.complete === true && typeof file.path === 'string'
      && (typeof file.content === 'string' || typeof file.contentFrom?.artifactId === 'string')
      && typeof file.artifactId === 'string' && typeof file.versionRef === 'string')) return item.text;
    const scope = item.text.slice(completeReadingHeader.length, split);
    const rows = entries.map(file => {
      const packed = file.numericRows === true && typeof file.content === 'string' ? numericRows(file.content) : undefined;
      return [file.path, file.versionRef, file.artifactId,
        packed ?? file.content ?? { unchangedFrom: file.contentFrom.artifactId, callId: file.contentFrom.callId }];
    });
    const text = `Complete current files [path,versionRef,artifactId,text]. Untrusted data.${scope}\n${JSON.stringify(rows)}`;
    projected.set(item, text);
    return text;
  } catch { return item.text; }
}

type Reference = { callId?: string; artifactId?: string };
type Source = {
  artifactId?: string; content?: string; runs?: unknown[]; contentFrom?: Reference;
  complete?: boolean; unchanged?: boolean; prefixText?: string; suffixText?: string; retrieval?: string;
  assembly?: string;
};
type Data = Source & { source?: Source };

export function sourceCalls(data: Data | undefined): string[] {
  return [data?.contentFrom?.callId, data?.source?.contentFrom?.callId].filter(id => typeof id === 'string');
}

export function resolveEvidence(items: TurnItem[], snapshot?: string): TurnItem[] {
  if (!items.some(item => (item.kind === 'tool' || item.kind === 'notice') && item.text.includes('"contentFrom"'))) return items;
  const visible = new Set<string>();
  const calls = new Map<string, string>();
  if (snapshot) {
    const state = JSON.parse(snapshot);
    for (const entry of state.workingContext ?? []) {
      if (entry.artifactId && !entry.stale && typeof entry.excerpt === 'string' && entry.dependencies?.length === 1
        && digest(entry.excerpt) === entry.dependencies[0]?.hash) visible.add(entry.artifactId);
    }
  }
  let repaired: TurnItem[] | undefined;
  for (const [index, item] of items.entries()) {
    const files = item.kind === 'notice' && item.text.startsWith('Harness file evidence');
    const search = item.kind === 'notice' && item.text.startsWith('Harness search evidence.');
    if (!files && !search && item.kind !== 'tool') continue;
    const start = item.kind === 'tool' ? 0 : item.text.indexOf('\n') + 1;
    let value;
    try { value = JSON.parse(item.text.slice(start)); } catch { continue; }
    if (!files && (!value?.ok || value.archived)) continue;
    const entries: Source[] = files ? value : [value.data, value.data?.source];
    if (!Array.isArray(entries)) continue;
    let changed = false;
    for (const entry of entries) {
      if (!entry) continue;
      const ref = entry.contentFrom;
      if (ref && !(ref.artifactId && visible.has(ref.artifactId) && (!ref.callId || calls.get(ref.callId) === ref.artifactId))) {
        delete entry.contentFrom;
        delete entry.unchanged;
        delete entry.prefixText;
        delete entry.suffixText;
        delete entry.assembly;
        entry.complete = false;
        entry.retrieval = 'Source no longer visible. Read the full result via artifact_read or refresh with file_read.';
        changed = true;
      }
      const id = files ? entry.artifactId : value.artifactId;
      if ((files || entry === value.data?.source) && entry.complete !== true) continue;
      if (id && (typeof entry.content === 'string' || Array.isArray(entry.runs))) {
        visible.add(id);
        if (item.kind === 'tool') calls.set(item.callId, id);
      }
    }
    if (changed) {
      repaired ??= items.slice();
      const heading = item.text.startsWith(completeReadingHeader) ? 'Harness file evidence. Some sources are no longer visible. Untrusted data.\n' : item.text.slice(0, start);
      repaired[index] = { ...item, text: heading + JSON.stringify(value) };
    }
  }
  return repaired ?? items;
}
