import type { TurnItem } from './types.js';
import type { TokenCounter } from './tokens.js';
import { sourceCalls } from './evidence.js';

/** Archive-backed receipts for old tool output. Native assistant items and call pairs stay intact. */
export function windowToolHistory(items: TurnItem[], tokens: TokenCounter, budget: number): { items: TurnItem[]; savedTokens: number; outputs: number } {
  const rounds = items.flatMap((item, index) => item.kind === 'assistant' ? [index] : []);
  const boundary = rounds.at(-4) ?? 0;
  // Recent rounds cannot be archived. Avoid parsing or tokenizing them merely
  // to discover that there is no old output over the window budget.
  const counts = new Map<string,number>();
  let oldTokens = 0;
  for (let index=0;index<boundary;index++) {
    const item=items[index]!;
    if(item.kind==='tool'){const count=tokens.count(item.text);counts.set(item.callId,count);oldTokens+=count;}
  }
  if(oldTokens<=budget)return {items,savedTokens:0,outputs:0};
  const protectedReads = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'notice' || !item.text.startsWith('Harness search evidence.')) continue;
    try {
      const payload = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1));
      for (const id of sourceCalls(payload?.data)) protectedReads.add(id);
    } catch { continue; }
  }
  for (const item of items) if (item.kind === 'notice' && item.text.startsWith('Harness file evidence')) {
    try {
      const entries = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1));
      for (const entry of entries) if (typeof entry.contentFrom?.callId === 'string') protectedReads.add(entry.contentFrom.callId);
    } catch { /* Ordinary notices do not reference reads. */ }
  }
  const references = new Map<string,string[]>();
  const candidates = new Map<string,{item:TurnItem;saving:number}>();
  for (const [index,item] of items.entries()) {
    if (item.kind !== 'tool') continue;
    try {
      const result = JSON.parse(item.text);
      const refs = sourceCalls(result.data);
      if (refs.length) references.set(item.callId,refs);
      if (index >= boundary || result.ok !== true || typeof result.artifactId !== 'string' || result.archived) continue;
      const data = result.data ?? {};
      const receipt: Record<string, unknown> = {};
      for (const key of ['path', 'hash', 'versionRef', 'changeId', 'exitCode', 'signal', 'timedOut', 'aborted', 'outputLimitReached', 'verification', 'checksSkipped', 'checksRef', 'checksFromCall', 'hashesArchived', 'completedPlanItems', 'nextOffset', 'id', 'phase']) {
        if (data[key] !== undefined) receipt[key] = data[key];
      }
      if (Array.isArray(data.files)) receipt.files = data.files.map((file: Record<string, unknown>) => ({ path: file.path, hash: file.hash, versionRef: file.versionRef,
        matchesRequestedContent: file.matchesRequestedContent, changedDuringChecks: file.changedDuringChecks }));
      if (Array.isArray(data.checks)) receipt.checks = data.checks.map((check: Record<string, unknown>) => ({ exitCode: check.exitCode, signal: check.signal,
        timedOut: check.timedOut, aborted: check.aborted, outputLimitReached: check.outputLimitReached }));
      const text = JSON.stringify({ ok: true, artifactId: result.artifactId, archived: true, data: receipt,
        next: 'Older output archived. Use artifact_read for its full evidence; read current files before new edits.' });
      const saving = counts.get(item.callId)! - tokens.count(text);
      // A small old reference may grow slightly when archived. Account for that
      // cost so it can release its much larger source in the same atomic window.
      if (saving >= 128 || refs.length) candidates.set(item.callId,{item:{...item,text},saving});
    } catch { /* Non-JSON recovery notices remain untouched. */ }
  }
  for (const [id,refs] of references) if (!candidates.has(id)) for (const ref of refs) protectedReads.add(ref);
  // A retained reference can itself reference an earlier receipt. Propagate
  // protection before replacing anything; notices are always retained.
  const queue=[...protectedReads];
  for (let i=0;i<queue.length;i++) {
    const id=queue[i]!;candidates.delete(id);
    for (const ref of references.get(id) ?? []) {
      if (!protectedReads.has(ref)) {protectedReads.add(ref);queue.push(ref);}
    }
  }
  const savedTokens=[...candidates.values()].reduce((n,c)=>n+c.saving,0);
  const outputs=candidates.size;
  const next=items.map(item=>item.kind==='tool'?candidates.get(item.callId)?.item??item:item);
  // Amortize prefix invalidation: reclaim a batch, never rewrite the prefix for tiny savings.
  return oldTokens > budget && savedTokens >= 2048 ? { items: next, savedTokens, outputs } : { items, savedTokens: 0, outputs: 0 };
}
