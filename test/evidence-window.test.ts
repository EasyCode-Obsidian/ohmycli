import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEvidence } from '../src/evidence.js';
import { digest } from '../src/store.js';
import { windowToolHistory } from '../src/history-window.js';
import type { TurnItem } from '../src/types.js';
import { call, fixture, reply } from './helpers.js';

function receipt(items: TurnItem[], id: string) {
  const row = items.find(item => item.kind === 'tool' && item.callId === id);
  assert.ok(row?.kind === 'tool');
  return JSON.parse(row.text);
}

test('a checkpoint excerpt only backs a whole-file reference when its bytes match the complete hash', () => {
  const text = 'first\nsecond';
  const snapshot = (excerpt: string, stale = false) => JSON.stringify({ workingContext: [
    { artifactId: 'file', excerpt, stale, dependencies: [{ path: 'example', hash: digest(text) }] },
  ] });
  const input: TurnItem[] = [{ kind: 'tool', callId: 'read', text: JSON.stringify({ ok: true, artifactId: 'page',
    data: { complete: true, unchanged: true, contentFrom: { artifactId: 'file' } } }) }];
  assert.equal(resolveEvidence(input, snapshot(text)), input);
  for (const state of [snapshot('second'), snapshot(text, true), snapshot('other')]) {
    const result = receipt(resolveEvidence(input, state), 'read').data;
    assert.ok(!result.complete && !result.contentFrom && !result.unchanged);
    assert.match(result.retrieval, /file_read/);
  }
  assert.ok(receipt(input, 'read').data.unchanged);
  const partial: TurnItem = { kind: 'notice', text: 'Harness file evidence.\n' + JSON.stringify([
    { artifactId: 'file', complete: false, content: 'first' },
  ]) };
  assert.equal(receipt(resolveEvidence([partial, ...input]), 'read').data.complete, false);
});

test('a nested search reference keeps the original read visible across history eviction', async context => {
  const paths = Array.from({ length: 9 }, (_, index) => `module-${index}.ts`);
  const sample = fixture([
    ...paths.map((path, index) => reply('', [call('read' + index, 'file_read', { path })])),
    reply('', [call('search', 'file_search', { path: paths[0], query: 'key0_0' })]), reply('done'),
  ], { preloadFiles: false, toolHistoryTokens: 30000 });
  context.after(() => sample.close());
  for (const [index, path] of paths.entries()) {
    sample.harness.workspace.write(path, Array.from({ length: 85 }, (_, line) => `export const key${index}_${line} = ${line};`).join('\n'), null);
  }
  await sample.harness.run('inspect');
  const { items } = sample.session.frame;
  const before = receipt(items, 'read0');
  assert.equal(receipt(items, 'search').data.source.contentFrom.callId, 'read0');
  const result = windowToolHistory(items, sample.harness.tokens, 4000);
  assert.ok(result.savedTokens >= 2048);
  assert.equal(receipt(result.items, 'read0').data.content, before.data.content);
  assert.equal(resolveEvidence(result.items), result.items);
  const missing = result.items.filter(item => item.kind !== 'tool' || item.callId !== 'read0');
  const repaired = receipt(resolveEvidence(missing), 'search');
  assert.equal(repaired.data.source.complete, false);
  assert.equal(repaired.data.source.contentFrom, undefined);
  assert.deepEqual(repaired.data.matches, receipt(items, 'search').data.matches);
  assert.equal(receipt(missing, 'search').data.source.contentFrom.callId, 'read0');
});

test('partially overlapping ranges reconstruct exact CRLF text and expire with their version', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const path = 'policy.ts';
  const lines = Array.from({ length: 84 }, (_, index) => `export const price${index} = "🌳 证据 ${index}";`);
  const file = sample.harness.workspace.write(path, lines.join('\r\n'), null);
  const read = (start_line: number, end_line: number) => sample.harness.tools.execute('file_read', { path, start_line, end_line });
  const first = await read(11, 60);
  sample.session.frame.items.push({ kind: 'assistant', reply: reply('', [call('original', 'file_read', { path, start_line: 11, end_line: 60 })]) },
    { kind: 'tool', callId: 'original', text: first.inline });
  const second = await read(4, 68);
  const page = JSON.parse(second.inline).data;
  assert.equal(page.contentFrom.callId, 'original');
  assert.deepEqual(page.contentFrom.lines, [11, 60]);
  assert.equal(page.prefixText + JSON.parse(first.inline).data.content + page.suffixText, JSON.parse(second.full).data.content);
  assert.ok(sample.harness.tokens.count(second.inline) < sample.harness.tokens.count(second.full));
  sample.harness.workspace.write(path, lines.join('\r\n') + '\r\nother', file.hash);
  assert.equal(JSON.parse((await read(4, 68)).inline).data.contentFrom, undefined);
});

test('page overlap uses UTF-16 offsets without losing the full result, classic mode does not project slices', async context => {
  for (const mode of ['hybrid', 'classic'] as const) {
    const sample = fixture([], { contextAssembly: mode, inlineToolTokens: 5000 });
    context.after(() => sample.close());
    const path = 'example.txt';
    sample.harness.workspace.write(path, '🌳ab'.repeat(700), null);
    const read = (offset: number) => sample.harness.tools.execute('file_read', { path, offset, limit: 1800 });
    const first = await read(0);
    sample.session.frame.items.push({ kind: 'assistant', reply: reply('', [call('first', 'file_read', { path })]) },
      { kind: 'tool', callId: 'first', text: first.inline });
    const next = await read(400);
    const page = JSON.parse(next.inline).data;
    const expected = JSON.parse(sample.store.getArtifact(sample.session.id, next.artifactId).text).data.content;
    if (mode === 'classic') assert.equal(page.content, expected);
    else {
      const [start, end] = page.contentFrom.utf16;
      assert.equal(page.prefixText + JSON.parse(first.inline).data.content.slice(start, end) + page.suffixText, expected);
      assert.equal(page.nextOffset, 2200);
    }
  }
});
