import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, reply, call } from './helpers.js';
import { Harness } from '../src/harness.js';
import { responsesInput, chatMessages } from '../src/provider.js';
import { TokenCounter } from '../src/tokens.js';
import { pendingCalls } from '../src/context.js';

const read = (path: string) => ({ path, start_line: null, end_line: null, offset: null, limit: null });

test('discovering and changing scoped rules preserves the system and earlier native chain', async t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.workspace.write('AGENTS.md', 'Root: keep public exports.', null);
  mkdirSync(join(f.root, 'src'));
  f.harness.workspace.write('src/AGENTS.md', 'Nested: preserve the function name.', null);
  f.harness.workspace.write('root.txt', 'root', null);
  const file = f.harness.workspace.write('src/value.txt', 'old', null);
  const edit = { path: 'src/value.txt', old_text: 'old', new_text: 'new', expected_count: 1, expected_hash: file.hash };
  f.provider.script.push(
    reply('', [call('root', 'file_read', read('root.txt'))]),
    reply('', [call('nested', 'file_read', read('src/value.txt'))]),
    request => {
      assert.ok(request.items.some(i => i.kind === 'guidance' && i.text.includes('Nested: preserve')));
      writeFileSync(join(f.root, 'src/AGENTS.md'), 'Nested: preserve the function name and verify new rules.');
      return reply('', [call('deferred', 'file_edit', edit)]);
    },
    request => {
      assert.match(JSON.stringify(request.items), /PROJECT_GUIDANCE_CHANGED/);
      assert.ok(request.items.some(i => i.kind === 'guidance' && i.text.includes('verify new rules')));
      assert.equal(f.harness.workspace.read('src/value.txt').text, 'old');
      return reply('', [call('applied', 'file_edit', edit)]);
    }, reply('done'),
  );
  await f.harness.run('read and change');
  const [first] = f.provider.requests;
  for (let i = 1; i < f.provider.requests.length; i++) {
    const previous = f.provider.requests[i - 1]!, current = f.provider.requests[i]!;
    assert.equal(current.system, first!.system);
    assert.equal(current.snapshot, first!.snapshot);
    assert.deepEqual(current.items.slice(0, previous.items.length), previous.items);
  }
  assert.equal(f.harness.workspace.read('src/value.txt').text, 'new');
  const third = f.provider.requests[2]!;
  assert.ok(responsesInput(third).some(i => 'role' in i && i.role === 'developer' && 'content' in i && JSON.stringify(i.content).includes('Nested: preserve')));
  assert.ok(chatMessages(third).some(i => i.role === 'system' && JSON.stringify(i.content).includes('Nested: preserve')));
  assert.ok(f.store.metrics(f.session.id).slice(1).every(m => m.cache?.systemChanged === false));
});

test('rule delivery persists across reload, is repeated after checkpoint, and announces deletion', async t => {
  const f = fixture([reply('ready')]); t.after(() => f.close());
  f.harness.workspace.write('AGENTS.md', 'Keep compatibility.', null);
  await f.harness.run('start');
  const persisted = f.store.getSession(f.session.id);
  const resumed = new Harness(f.store, f.config, f.provider, persisted);
  const countRules = () => persisted.frame.items.filter(i => i.kind === 'guidance').length;
  const before = countRules();
  resumed.context.prepare(persisted, resumed.tools.definitions());
  assert.equal(countRules(), before);
  resumed.checkpoint('new phase');
  const prepared = resumed.context.prepare(persisted, resumed.tools.definitions());
  assert.ok(prepared.request.items.some(i => i.kind === 'guidance' && i.text.includes('Keep compatibility')));
  unlinkSync(join(f.root, 'AGENTS.md'));
  resumed.context.prepare(persisted, resumed.tools.definitions());
  assert.ok(persisted.frame.items.some(i => i.kind === 'guidance' && i.text.includes('was removed')));
  assert.equal(persisted.guidance.length, 0);
});

test('workspace cache keys survive new sessions and session-isolation remains configurable', async t => {
  const f = fixture([reply('first'), reply('second')]); t.after(() => f.close());
  await f.harness.run('first session');
  const second = f.store.createSession(f.provider.identity);
  await new Harness(f.store, f.config, f.provider, second).run('second session');
  assert.equal(f.provider.requests[0]!.cacheKey, f.provider.requests[1]!.cacheKey);
  const isolated = fixture([reply('ready')], { promptCacheScope: 'session' }); t.after(() => isolated.close());
  await isolated.harness.run('isolated');
  assert.equal(isolated.provider.requests[0]!.cacheKey, `ohmycli:${isolated.session.id}`);
});

test('stable tool schemas and prepared requests reuse their token counts and diagnose real invalidations', async t => {
  const f = fixture([reply('ready')]); t.after(() => f.close());
  await f.harness.run('start');
  assert.equal(f.harness.tools.definitions(), f.harness.tools.definitions());
  const before = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  const stable = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(before.request.tools, stable.request.tools);
  assert.equal(stable.cache.appendOnly, true);
  assert.ok(stable.cache.reusableInputTokensEstimate > 0);
  assert.equal(stable.estimatedTokens, before.estimatedTokens);
  await f.harness.tools.execute('tools_enable', { names: ['file_apply_patch'] });
  const changed = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(changed.cache.toolsChanged, true);
  f.harness.checkpoint('new snapshot');
  assert.equal(f.harness.context.prepare(f.session, f.harness.tools.definitions()).cache.snapshotChanged, true);
});

test('archive diagnostics never tokenize the full large output; actual request tokens remain exact', t => {
  const f = fixture(); t.after(() => f.close());
  const text = 'log 中文 result '.repeat(60000);
  const count = f.harness.tokens.count.bind(f.harness.tokens);
  let maximum = 0;
  f.harness.tokens.count = value => {
    const encoded = typeof value === 'string' ? value : JSON.stringify(value);
    maximum = Math.max(maximum, encoded.length);
    assert.ok(encoded.length <= 4096);
    return count(value);
  };
  const estimate = f.harness.context.archivedToolTokens('large', text);
  assert.ok(estimate > 100000); assert.ok(maximum <= 4096);
  f.harness.tokens.count = count;
  const actual = f.harness.context.itemTokens({ kind: 'tool', callId: 'actual', text: 'complete request text' });
  assert.ok(actual > 0);
});

test('clipping large multilingual text preserves a valid prefix within its exact token budget', () => {
  const tokens = new TokenCounter();
  for (const text of ['source 中文🙂 quoted\\path\n'.repeat(100000), 'a'.repeat(100000)]) {
    const clipped = tokens.clip(text, 256);
    assert.ok(text.startsWith(clipped)); assert.ok(tokens.count(clipped) <= 256);
    assert.ok(!clipped.endsWith('\uFFFD')); assert.ok(clipped.length > 0);
  }
  assert.equal(tokens.clip('small', 256), 'small'); assert.equal(tokens.clip('none', 0), '');
});

test('parallel read completion commits one session snapshot with matching ledger and event records', async t => {
  const f = fixture([reply('', [call('a', 'path_stat', { path: '.' }), call('b', 'path_stat', { path: '.' }), call('c', 'path_stat', { path: '.' })]), reply('done')]); t.after(() => f.close());
  const save = f.store.saveSession.bind(f.store);
  let readBatchSnapshots = 0;
  f.store.saveSession = session => { if (session.frame.items.at(-1)?.kind === 'tool') readBatchSnapshots++; save(session); };
  await f.harness.run('inspect three independent paths');
  assert.equal(readBatchSnapshots, 2); // One batch commit, then the next preparation's budget snapshot.
  assert.deepEqual(pendingCalls(f.session.frame.items), []);
  for (const id of ['a', 'b', 'c']) assert.equal(f.store.toolRun(f.session.id, id)?.status, 'finished');
  assert.equal(f.store.events(f.session.id, 0, 100).filter(e => e.kind === 'tool_result').length, 3);
});

test('new coding sessions offer inline task state and load standalone state tools alongside reads', async t => {
  const f = fixture([
    reply('', [call('load', 'tools_enable', { names: ['memory_save'] }), call('read', 'file_read', read('source.txt'))]),
    request => {
      const names = request.tools.map(t => t.name);
      assert.ok(names.includes('memory_save') && names.includes('task_update'));
      return reply('ready');
    },
  ]); t.after(() => f.close());
  f.harness.workspace.write('source.txt', 'evidence', null);
  await f.harness.run('investigate and maintain a substantive plan');
  const initial = f.provider.requests[0]!.tools.map(t => t.name);
  assert.ok(initial.includes('workspace_apply') && initial.includes('file_read'));
  assert.ok(!initial.includes('task_update') && !initial.includes('memory_save') && !initial.includes('path_stat'));
  const apply=f.provider.requests[0]!.tools.find(tool=>tool.name==='workspace_apply')!;
  assert.ok((apply.parameters.properties as Record<string,unknown>).task_state);
  assert.deepEqual(f.provider.requests[1]!.tools.slice(0, initial.length).filter(t=>t.name!=='tools_enable'), f.provider.requests[0]!.tools.filter(t=>t.name!=='tools_enable'));
  const loader = f.provider.requests[1]!.tools.find(t=>t.name==='tools_enable')!;
  const options = (loader.parameters.properties as Record<string, {items: {enum: string[]}}>).names!.items.enum;
  assert.ok(!options.includes('task_update') && !options.includes('memory_save'));
  assert.ok(options.includes('memory_search'));
  f.harness.checkpoint('continue');
  const next=f.harness.context.prepare(f.session,f.harness.tools.definitions());
  // A checkpoint handoff restores the full state interface; other tools stay stable.
  assert.deepEqual(next.request.tools.filter(t=>t.name!=='workspace_apply'),f.provider.requests[1]!.tools.filter(t=>t.name!=='workspace_apply'));
  const restored=next.request.tools.find(t=>t.name==='workspace_apply')!.parameters.properties as Record<string,{anyOf:Array<{required?:string[]}>}>;
  assert.ok(restored.task_state!.anyOf.some(branch=>branch.required?.includes('handoff')));
  assert.equal(f.store.memories(f.session.id).length, 0);
  assert.equal(f.session.state.plan.length, 0);
});

test('planning uses the same small initial tool set as implementation', async t => {
  const f = fixture([reply('ready')], { allowCommands: true }); t.after(() => f.close());
  await f.harness.run('inspect and maintain a plan');
  const names = f.provider.requests[0]!.tools.map(t => t.name);
  assert.ok(names.includes('workspace_apply') && names.includes('command_run'));
  assert.ok(!names.includes('task_update') && !names.includes('memory_save') && !names.includes('memory_search'));
});
