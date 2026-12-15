import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { fixture, reply, call } from './helpers.js';
import { AgentController } from '../src/controller.js';
import { buildPrompt } from '../src/prompts.js';
import { usageCost } from '../src/harness.js';
import { pendingCalls } from '../src/context.js';
import { redactSecrets, terminalText } from '../src/security.js';
import { Store } from '../src/store.js';
import type { RunEvent, RunRecord } from '../src/types.js';

test('workspace edits remain available with local command execution disabled', async t => {
  const f = fixture(); t.after(() => f.close());
  assert.ok(!f.harness.tools.definitions().some(tool => tool.name === 'command_run'));
  assert.equal((await f.harness.tools.execute('command_run', {})).ok, false);
  assert.equal((await f.harness.tools.execute('file_create', { path: 'allowed.txt', content: 'x' })).ok, true);
});

test('the shared prompt is versioned and adds project guidance deterministically', () => {
  const prompt = buildPrompt('Keep compatibility.');
  assert.deepEqual(buildPrompt('Keep compatibility.'), prompt);
  assert.notEqual(prompt.hash, buildPrompt().hash);
  assert.match(prompt.text, /(?:observed )?facts, hypotheses/);
  assert.match(prompt.text, /# Project guidance\nKeep compatibility\./);
});

test('nested project guidance is delivered to the model before its first mutation', async t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.workspace.mkdir('src', false);
  f.harness.workspace.write('src/AGENTS.md', 'For src: preserve the public function name.', null);
  const file = f.harness.workspace.write('src/math.ts', 'export const sum = 1;', null);
  const args = { path: 'src/math.ts', old_text: '= 1', new_text: '= 2', expected_count: 1, expected_hash: file.hash };
  f.provider.script.push(reply('', [call('first', 'file_edit', args)]), request => {
    assert.ok(request.items.some(item => item.kind === 'guidance' && item.text.includes('preserve the public function name')));
    assert.match(JSON.stringify(request.items), /PROJECT_GUIDANCE_CHANGED/);
    assert.equal(f.harness.workspace.read('src/math.ts').text, 'export const sum = 1;');
    return reply('', [call('second', 'file_edit', args)]);
  }, reply('done'));
  await f.harness.run('Change the value, keep the function name');
  assert.equal(f.harness.workspace.read('src/math.ts').text, 'export const sum = 2;');
  assert.equal(f.session.guidance[0]!.acknowledgedHash, f.session.guidance[0]!.hash);
});

test('strict patch creates a diff record and undo restores exact bytes', async t => {
  const f = fixture(); t.after(() => f.close());
  const before = '\uFEFFfirst\r\nold\r\n'; const after = '\uFEFFfirst\r\nnew\r\n';
  const file = f.harness.workspace.write('a.txt', before, null);
  const result = await f.harness.tools.execute('file_apply_patch', { path: 'a.txt', expected_hash: file.hash, patch: createTwoFilesPatch('a/a.txt', 'b/a.txt', before, after) });
  assert.equal(result.ok, true, result.full);
  assert.equal(f.harness.workspace.read('a.txt').text, after);
  const change = f.store.changes(f.session.id).find(c => c.status === 'applied')!;
  assert.match(f.harness.tools.changes.diff(change.id).diff, /\+new/);
  await f.harness.tools.changes.undo(change.id);
  assert.equal(f.harness.workspace.read('a.txt').text, before);
  assert.equal(f.store.getChange(f.session.id, change.id).status, 'undone');
});

test('batch edit prevalidates every match before touching any file', async t => {
  const f = fixture(); t.after(() => f.close());
  const a = f.harness.workspace.write('a.txt', 'old', null); const b = f.harness.workspace.write('b.txt', 'old', null);
  const result = await f.harness.tools.execute('file_batch_edit', { files: [
    { path: 'a.txt', expected_hash: a.hash, edits: [{ old_text: 'old', new_text: 'new', expected_count: 1 }] },
    { path: 'b.txt', expected_hash: b.hash, edits: [{ old_text: 'missing', new_text: 'new', expected_count: 1 }] },
  ] });
  assert.equal(result.ok, false); assert.equal(f.harness.workspace.read('a.txt').text, 'old'); assert.equal(f.harness.workspace.read('b.txt').text, 'old');
});

test('batch rollback restores already written files after a later write fails', async t => {
  const f = fixture(); t.after(() => f.close());
  const a = f.harness.workspace.write('a.txt', 'old', null); const b = f.harness.workspace.write('b.txt', 'old', null);
  const original = f.harness.workspace.write.bind(f.harness.workspace);
  let writes = 0;
  f.harness.workspace.write = (...args) => { writes++; if (writes === 2) throw new Error('simulated disk error'); return original(...args); };
  const result = await f.harness.tools.execute('file_batch_edit', { files: [a, b].map(file => ({ path: file.path, expected_hash: file.hash, edits: [{ old_text: 'old', new_text: 'new', expected_count: 1 }] })) });
  assert.equal(result.ok, false); assert.equal(f.harness.workspace.read('a.txt').text, 'old'); assert.equal(f.harness.workspace.read('b.txt').text, 'old');
});

test('undo refuses to overwrite later edits and does not partially restore other files', async t => {
  const f = fixture(); t.after(() => f.close());
  const a = f.harness.workspace.write('a.txt', 'old', null); const b = f.harness.workspace.write('b.txt', 'old', null);
  await f.harness.tools.execute('file_batch_edit', { files: [a, b].map(file => ({ path: file.path, expected_hash: file.hash, edits: [{ old_text: 'old', new_text: 'new', expected_count: 1 }] })) });
  const change = f.store.changes(f.session.id)[0]!;
  writeFileSync(join(f.root, 'b.txt'), 'user edit');
  await assert.rejects(f.harness.tools.changes.undo(change.id), /changed after/);
  assert.equal(f.harness.workspace.read('a.txt').text, 'new'); assert.equal(f.harness.workspace.read('b.txt').text, 'user edit');
});

test('Chinese search finds related evidence without requiring the entire sentence to match', t => {
  const f = fixture(); t.after(() => f.close());
  f.store.artifact(f.session.id, 'connection evidence', '连接池中的对象没有释放，导致内存增长。');
  f.store.artifact(f.session.id, 'unrelated', 'UI theme changed.');
  const result = f.store.search(f.session.id, '连接泄漏如何修复');
  assert.ok(result.some(item => item.label === 'connection evidence' && item.excerpt.includes('连接池')));
});

test('search respects gitignore and excludes credential files from broad scans', async t => {
  const f = fixture(); t.after(() => f.close());
  writeFileSync(join(f.root, '.gitignore'), 'ignored/\n'); mkdirSync(join(f.root, 'ignored'));
  writeFileSync(join(f.root, 'ignored', 'file.txt'), 'needle'); writeFileSync(join(f.root, '.env'), 'needle'); writeFileSync(join(f.root, 'visible.txt'), 'needle');
  const result = await f.harness.tools.execute('file_search', { path: '.', query: 'needle', case_sensitive: true, offset: null, limit: null });
  const matches = JSON.parse(result.full).data.matches;
  assert.deepEqual(matches.map((m: { path: string }) => m.path), ['visible.txt']);
});

test('queued steering cancels an unstarted mutation and is consumed exactly once', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture([async () => { await gate; return reply('', [call('stale-plan', 'file_create', { path: 'cancelled.txt', content: 'x' })]); }, request => {
    assert.match(JSON.stringify(request.items), /CANCELLED_TOOL/); assert.match(JSON.stringify(request.items), /不要创建/); return reply('已调整');
  }]); t.after(() => f.close());
  const running = f.harness.run('创建文件');
  f.store.enqueue(f.session.id, '不要创建文件，只解释方案'); release();
  await running;
  assert.equal(existsSync(join(f.root, 'cancelled.txt')), false);
  assert.equal(f.store.queued(f.session.id).length, 0);
  assert.equal(f.session.instructions.filter(i => i.text === '不要创建文件，只解释方案').length, 1);
  assert.deepEqual(pendingCalls(f.session.frame.items), []);
});

test('controller manages queued input, automatic titles, archive, export and deletion', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let releaseTitle!: () => void; const titleGate = new Promise<void>(resolve => { releaseTitle = resolve; });
  let titleStarted!: () => void; const titlePending = new Promise<void>(resolve => { titleStarted = resolve; });
  const f = fixture([async () => { await gate; return reply('first'); }, reply('second'), reply('并行指令'),
    reply('已切换任务'), async () => { titleStarted(); await titleGate; return reply('已被删除的标题'); }]);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  t.after(async () => { release(); releaseTitle(); await controller.close(); f.close(); });
  controller.submit('first request');
  assert.throws(() => controller.deleteSession(f.session.id), { code: 'SESSION_BUSY' });
  controller.submit('follow-up'); release(); await controller.waitForIdle();
  assert.equal(controller.session().instructions.length, 2);
  assert.equal(controller.session().status, 'idle');
  const exported = readFileSync(controller.exportSession(), 'utf8');
  assert.match(exported, /并行指令[\s\S]*## 当前任务\n\n阶段/);
  assert.doesNotMatch(exported, /```json/);
  controller.archive(); assert.equal(f.store.sessions().length, 0);
  assert.throws(() => controller.submit('no'), /恢复/);
  controller.archive(f.session.id, false); assert.equal(f.store.sessions().length, 1);
  controller.submit('下一个任务');
  await titlePending;
  controller.deleteSession(f.session.id);
  const replacement = controller.selectedId;
  releaseTitle(); await controller.waitForIdle();
  assert.notEqual(replacement, f.session.id);
  assert.equal(controller.session().title, '新会话');
  assert.deepEqual(f.store.sessions(true).map(item => item.id), [replacement]);
  assert.deepEqual(f.store.historyItems(f.session.id), []);
  assert.deepEqual(f.store.metrics(f.session.id), []);
  assert.deepEqual(f.store.runs(f.session.id), []);
});

test('run lifecycle events and token budget stop before an excessive request', async t => {
  const f = fixture([], { maxRunInputTokens: 1000 }); t.after(() => f.close());
  const events: RunEvent[] = [];
  await assert.rejects(f.harness.run('a task', { onEvent: event => events.push(event) }), /input-token budget/);
  assert.equal(f.provider.requests.length, 0); assert.equal(f.session.status, 'failed');
  assert.equal(f.store.runs(f.session.id)[0]!.status, 'failed');
  assert.ok(events.some(event => event.type === 'error'));
});

test('repeated identical failing tools stop with a valid recoverable chain', async t => {
  const f = fixture([0, 1, 2, 3].map(i => reply('', [call('fail-' + i, 'file_read', { path: 'missing', start_line: null, end_line: null, offset: null, limit: null })])), { repeatedFailureLimit: 2 }); t.after(() => f.close());
  await assert.rejects(f.harness.run('read missing'), /Repeated identical/);
  assert.deepEqual(pendingCalls(f.session.frame.items), []);
  assert.equal(f.store.runs(f.session.id)[0]!.status, 'failed');
});

test('legacy session JSON is normalized and interrupted runs are recovered on startup', t => {
  const f = fixture(); t.after(() => f.close());
  const legacy = JSON.parse(JSON.stringify(f.session));
  for (const key of ['title', 'archived', 'status', 'promptVersion', 'guidance']) delete legacy[key];
  legacy.profile = 'reviewer';
  f.store.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(legacy), f.session.id);
  const run: RunRecord = { id: 'interrupted-run', sessionId: f.session.id, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, error: null, inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 };
  f.store.saveRun(run);
  const reopened = new Store(f.root);
  try {
    assert.ok(!('profile' in reopened.getSession(f.session.id)));
    reopened.recoverRuns();
    assert.equal(reopened.getSession(f.session.id).status, 'interrupted');
    assert.equal(reopened.runs(f.session.id)[0]!.status, 'interrupted');
    assert.equal(Number(reopened.db.prepare('PRAGMA user_version').get()!.user_version), 2);
  } finally { reopened.close(); }
});

test('price accounting does not double count cached reads or writes', () => {
  const usage = { reported: true, inputTokens: 5000, outputTokens: 200, cachedTokens: 1000, cacheWriteTokens: 1000 };
  assert.equal(usageCost(usage, { input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 }), 0.00515);
  assert.equal(usageCost(usage, { input: 1, cachedInput: 0.1, output: 4, cacheWrite: null }), null);
  assert.equal(usageCost({ ...usage, reported: false }, { input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 }), null);
});

test('terminal output strips control codes and redacts credentials', () => {
  const secret = 'sk-' + 'a'.repeat(30);
  assert.equal(redactSecrets(secret), '[redacted]');
  assert.equal(terminalText('\u001b[31mred\u001b[0m\u202e\u0007'), 'red');
});

test('nonzero commands return failure with stdout and stderr still available', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const result = await f.harness.tools.execute('command_run', { executable: process.execPath, args: ['-e', 'console.error("assertion failed"); process.exitCode=1'], cwd: '.', timeout_ms: 3000 });
  const output = JSON.parse(result.full);
  assert.equal(result.ok, false); assert.equal(output.error.code, 'COMMAND_FAILED');
  assert.equal(output.data.exitCode, 1); assert.match(output.data.stderr, /assertion failed/);
});
