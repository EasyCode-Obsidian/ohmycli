import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, reply, call } from './helpers.js';
import { windowToolHistory } from '../src/history-window.js';
import { pendingCalls } from '../src/context.js';
import type { TurnItem } from '../src/types.js';

test('history window reduces old output without changing native calls, recent evidence or archive', t => {
  const f = fixture(); t.after(() => f.close());
  const items: TurnItem[] = [];
  for (let i = 0; i < 16; i++) {
    const result = { ok: i !== 1, data: { path: `file-${i}`, hash: 'a'.repeat(64), content: `evidence-${i} `.repeat(1000) } };
    const artifact = f.store.artifact(f.session.id, 'test evidence', JSON.stringify(result));
    items.push({ kind: 'assistant', reply: reply('', [call(`read-${i}`, 'file_read', {})]) },
      { kind: 'tool', callId: `read-${i}`, text: JSON.stringify({ ...result, artifactId: artifact.id }) });
  }
  items.push({ kind: 'assistant', reply: reply('', [call('reference', 'file_read', {})]) },
    { kind: 'tool', callId: 'reference', text: JSON.stringify({ ok: true, data: { contentFrom: { callId: 'read-0' } } }) });
  const before = JSON.stringify(items);
  const result = windowToolHistory(items, f.harness.tokens, 8000);
  assert.ok(result.savedTokens > 8000);
  assert.deepEqual(pendingCalls(result.items), []);
  assert.equal(JSON.stringify(items), before);
  assert.equal(result.items[1], items[1]); // Referenced read remains visible.
  assert.equal(result.items[3], items[3]); // Failed result remains visible.
  assert.deepEqual(result.items.slice(-8), items.slice(-8));
  const receipt = result.items[5];
  assert.equal(receipt?.kind, 'tool');
  if (receipt?.kind === 'tool') {
    const data = JSON.parse(receipt.text);
    assert.equal(data.archived, true);
    assert.match(f.store.getArtifact(f.session.id, data.artifactId).text, /evidence-2/);
  }
  assert.equal(windowToolHistory(result.items, f.harness.tokens, 8000).savedTokens, 0);
});

test('repeated checkpoints do not accumulate tool summaries into protected handoff', async t => {
  const f = fixture(); t.after(() => f.close());
  f.session.state.handoff = 'Implement the remaining public API and verify it.';
  for (let i = 0; i < 5; i++) {
    f.harness.context.append(f.session, { kind: 'assistant', reply: reply('', [call(`read-${i}`, 'file_read', { path: `file-${i}` })]) });
    f.harness.context.append(f.session, { kind: 'tool', callId: `read-${i}`, text: '{"ok":true}' });
    f.harness.checkpoint('next phase');
  }
  assert.equal(f.session.state.handoff, 'Implement the remaining public API and verify it.');
  assert.deepEqual(JSON.parse(f.session.frame.snapshot).recentTools.calls, ['file_read(file-4)']);
});
