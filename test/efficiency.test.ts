import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, reply, call } from './helpers.js';
import { toolOutput } from '../src/tool-output.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string, offset = 0, limit: number | null = null) => ({ path, start_line: null, end_line: null, offset, limit });

test('archived read dependency uses the same bytes as its excerpt during a concurrent edit', async t => {
  const f = fixture(); t.after(() => f.close());
  const original = f.harness.workspace.write('race.txt', 'original', null);
  const readFile = f.harness.workspace.read.bind(f.harness.workspace);
  let edited = false;
  f.harness.workspace.read = path => {
    const file = readFile(path);
    if (path === 'race.txt' && !edited) { edited = true; writeFileSync(join(f.root, path), 'external'); }
    return file;
  };
  const output = await f.harness.tools.execute('file_read', read('race.txt'));
  assert.equal(output.ok, true);
  assert.equal(JSON.parse(output.full).data.hash, original.hash);
  assert.equal(f.session.working[0]!.excerpt, 'original');
  assert.equal(f.session.working[0]!.dependencies[0]!.hash, original.hash);
  f.harness.context.invalidate(f.session);
  assert.equal(f.session.working[0]!.stale, true);
});

test('external edits invalidate checkpoint evidence and reject the old hash before mutation', async t => {
  const f = fixture(); t.after(() => f.close());
  const original = f.harness.workspace.write('code.txt', 'original', null);
  await f.harness.tools.execute('file_read', read('code.txt'));
  f.harness.checkpoint('investigation complete');
  const changed = f.harness.workspace.write('code.txt', 'external change', original.hash);
  const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(prepared.request.items.some(i => i.kind === 'notice' && i.text.includes('must be checked') && i.text.includes('code.txt')));
  const rejected = await f.harness.tools.execute('workspace_apply', {files:[{path:'code.txt',expected_hash:original.hash,content:'lost change',edits:null}],checks:null});
  assert.equal(rejected.ok, false);
  assert.match(rejected.full, /VERSION_CONFLICT/);
  assert.equal(f.harness.workspace.read('code.txt').text, 'external change');
  f.harness.checkpoint('exclude stale evidence');
  assert.ok(!(JSON.parse(f.session.frame.snapshot).workingContext ?? []).some((e: {id: string}) => e.id === f.session.working[0]!.id));
  await f.harness.tools.execute('file_read', read('code.txt'));
  f.harness.checkpoint('recover current evidence');
  assert.equal(JSON.parse(f.session.frame.snapshot).workingContext[0].dependencies[0].hash, changed.hash);
});

test('literal search returns the hit in a long Unicode line with recoverable columns', async t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const prefix = 'İ🙂'.repeat(400);
  const needle = 'release[2].* = READY';
  const line = prefix + needle + ' after '.repeat(200);
  f.harness.workspace.write('long.txt', line, null);
  const result = await f.harness.tools.execute('file_search', { path: 'long.txt', query: needle.toLowerCase(), case_sensitive: false, offset: null, limit: null });
  const data = JSON.parse(result.inline).data;
  assert.equal(data.total, 1);
  const match = data.matches[0];
  assert.ok(match.text.includes(needle));
  assert.equal(match.column, prefix.length + 1);
  assert.equal(match.lineCharacters, line.length);
  assert.equal(match.text, line.slice(match.excerptStartColumn - 1, match.excerptStartColumn - 1 + match.text.length));
  assert.ok(match.text.length <= 600);
  assert.ok(!(match.text.charCodeAt(0) >= 0xDC00 && match.text.charCodeAt(0) <= 0xDFFF));
});

test('a failed check does not invalidate matching writes, while external changes still require fresh evidence', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const file = f.harness.workspace.write('value.txt', 'old', null);
  await f.harness.tools.execute('file_read', read('value.txt'));
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  const args = { files: [{ path: 'value.txt', expected_hash: file.hash, content: 'new', edits: null }],
    checks: [{ executable: process.execPath, args: ['-e', 'process.exitCode = 1'], cwd: '.', timeout_ms: 10000 }] };
  const applied = await f.harness.tools.execute('workspace_apply', args);
  assert.equal(applied.ok, false);
  assert.equal(JSON.parse(applied.inline).data.verification, 'failed');
  f.harness.context.append(f.session, { kind: 'assistant', reply: reply('', [call('apply', 'workspace_apply', args)]) });
  f.harness.context.append(f.session, { kind: 'tool', callId: 'apply', text: applied.inline });
  const first = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(first.request.items.some(i => i.kind === 'notice' && i.text.includes('receipts identify the current written bytes')));
  assert.equal(f.session.working[0]!.stale, true);
  await f.harness.tools.execute('file_read', read('value.txt'));
  f.harness.workspace.write('value.txt', 'external', f.harness.workspace.read('value.txt').hash);
  const second = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(second.request.items.some(i => i.kind === 'notice' && i.text.includes('must be checked') && i.text.includes('value.txt')));
});

test('a large fresh checkpoint does not immediately request another checkpoint', t => {
  const f = fixture([], { phaseCheckpointTokens: 4000 }); t.after(() => f.close());
  f.session.instructions.push({ id: 'large', text: 'Mandatory requirement '.repeat(5000), active: true, replaces: null });
  f.harness.context.checkpoint(f.session, 'restore');
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(!f.session.frame.seenInvalidations.includes('budget-notice'));
  f.harness.context.append(f.session, { kind: 'notice', text: 'new investigation output '.repeat(2500) });
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.seenInvalidations.includes('budget-notice'));
});

test('initial and explicit checkpoints bound recall independently of archive size', async t => {
  const f = fixture([], { workingSetTokens: 2000, maxContextTokens: 1080000, modelContextTokens: 1_120_000 }); t.after(() => f.close());
  f.session.instructions.push({ id: 'directive', text: 'Investigate ledger rules; preserve public exports.', active: true, replaces: null });
  const text = 'ledger historical evidence '.repeat(400);
  for (let i = 0; i < 300; i++) {
    const artifact = f.store.artifact(f.session.id, 'ledger ' + i, text);
    f.session.working.push({ id: 'entry-' + i, artifactId: artifact.id, label: 'ledger ' + i, excerpt: text, dependencies: [], stale: false });
  }
  const saved = await f.harness.tools.execute('memory_save', { kind: 'decision', text: 'Preserve the invoice export.', evidence: [], files: [], pinned: true, replaces: null });
  assert.equal(saved.ok, true);
  f.harness.context.append(f.session, { kind: 'notice', text: 'Historical phase is available.' });
  for (const explicit of [false, true]) {
    if (explicit) { f.session.frame.checkpointRequested = true; f.session.frame.checkpointReason = 'continue'; }
    const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
    const snapshot = JSON.parse(prepared.request.snapshot);
    assert.ok((snapshot.workingContext ?? []).reduce((n: number, v: unknown) => n + f.harness.tokens.count(v), 0) <= 2000);
    assert.ok(prepared.estimatedTokens < 20000, String(prepared.estimatedTokens));
    assert.equal(snapshot.activeUserDirectives[0].text, f.session.instructions[0]!.text);
    assert.equal(snapshot.pinnedMemories[0].text, 'Preserve the invoice export.');
  }
  assert.equal(f.store.getArtifact(f.session.id, f.session.working[0]!.artifactId).text, text);
});

test('version searches retain identifiers and scoped searches expose coverage', async t => {
  const f = fixture(); t.after(() => f.close());
  f.store.artifact(f.session.id, 'old rule', 'shipping revision=1 threshold 7300');
  assert.deepEqual(f.store.search(f.session.id, 'revision=2'), []);
  f.store.artifact(f.session.id, 'new rule', 'shipping revision=2 threshold 9100');
  assert.equal(f.store.search(f.session.id, '"shipping revision=2"')[0]!.label, 'new rule');
  f.harness.workspace.write('rules.txt', 'shipping revision=1', null);
  const result = await f.harness.tools.execute('file_search', { path: '.', query: 'revision=2', case_sensitive: true, offset: null, limit: null });
  const data = JSON.parse(result.inline).data;
  assert.equal(data.total, 0);
  assert.equal(data.scannedFiles, 1);
  assert.equal(data.skippedFiles, 0);
  assert.equal(data.scope, '.');
  assert.equal(data.nextOffset, null);
});

test('bounded file pages keep hashes and cursors and reconstruct UTF-16 text exactly', async t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const text = '中文🙂 source "quoted" \\ path\n'.repeat(120);
  const file = f.harness.workspace.write('source.md', text, null);
  let offset: number | null = 0, recovered = '';
  while (offset !== null) {
    const output = await f.harness.tools.execute('file_read', read('source.md', offset, 20000));
    assert.ok(f.harness.tokens.count(output.inline) <= f.config.inlineToolTokens);
    const page = JSON.parse(output.inline).data;
    assert.equal(page.hash, file.hash);
    assert.equal(page.offset, offset);
    assert.ok(page.content.length > 0);
    assert.ok(!/[\uD800-\uDBFF]$/.test(page.content));
    recovered += page.content;
    offset = page.nextOffset;
  }
  assert.equal(recovered, text);
});

test('duplicate reads reference visible content but changed files and new phases return text', async t => {
  const args = read('code.txt');
  const f = fixture([
    reply('', [call('r1', 'file_read', args)]), reply('', [call('r2', 'file_read', args)]), reply('ready'),
    reply('', [call('r3', 'file_read', args)]), reply('changed'),
    reply('', [call('r4', 'file_read', args)]), reply('new phase'),
  ], { inlineToolTokens: 512 }); t.after(() => f.close());
  const original = 'source 中文🙂 '.repeat(500);
  f.harness.workspace.write('code.txt', original, null);
  await f.harness.run('read twice');
  const results = () => f.session.frame.items.filter(i => i.kind === 'tool').map(i => JSON.parse(i.text));
  const [first, second] = results();
  assert.ok(first.data.content.length > 0);
  assert.equal(second.data.unchanged, true);
  assert.equal(second.data.contentFrom.callId, 'r1');
  assert.equal(second.data.nextOffset, first.data.nextOffset);
  assert.equal(second.data.content, undefined);
  // Complete evidence is never replaced by the compact acknowledgement.
  assert.equal(JSON.parse(f.store.getArtifact(f.session.id, second.artifactId).text).data.content, original.slice(0, 6000));
  f.harness.workspace.write('code.txt', 'changed ' + original, f.harness.workspace.read('code.txt').hash);
  await f.harness.run('read changed file');
  assert.ok(results().at(-1).data.content.startsWith('changed '));
  f.harness.checkpoint('release old native tool results');
  await f.harness.run('read in new phase');
  assert.ok(results().at(-1).data.content.length > 0);
});

test('command excerpts retain failure status and diagnostic tails while full output is recoverable', t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const result = { ok: false, error: { code: 'COMMAND_FAILED', message: 'exited 1' }, data: {
    exitCode: 1, signal: null, timedOut: false, aborted: false, outputLimitReached: false,
    stdout: 'START\n' + 'progress output\n'.repeat(2000) + 'STDOUT-END',
    stderr: 'STDERR-START\n' + 'diagnostic detail\n'.repeat(1000) + 'ASSERTION-FAIL-END',
  } };
  const output = toolOutput('command_run', result, 'artifact_output', f.harness.tokens, 512, {}, []);
  const view = JSON.parse(output);
  assert.equal(view.ok, false);
  assert.equal(view.error.code, 'COMMAND_FAILED');
  assert.equal(view.data.exitCode, 1);
  assert.match(view.data.stdout, /^START/); assert.match(view.data.stdout, /STDOUT-END$/);
  assert.match(view.data.stderr, /^STDERR-START/); assert.match(view.data.stderr, /ASSERTION-FAIL-END$/);
  assert.ok(f.harness.tokens.count(output) <= 512);
});

test('search and directory pages advance by complete entries without skipping results', async t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const text = Array.from({ length: 60 }, (_, i) => `needle ${i} ${'context '.repeat(30)}`).join('\n');
  f.harness.workspace.write('many.txt', text, null);
  const seen: number[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const result = await f.harness.tools.execute('file_search', { path: '.', query: 'needle', case_sensitive: true, offset, limit: 200 });
    const page = JSON.parse(result.inline).data;
    assert.ok(page.matches.length > 0);
    seen.push(...page.matches.map((match: { line: number }) => match.line));
    offset = page.nextOffset;
  }
  assert.deepEqual(seen, Array.from({ length: 60 }, (_, i) => i + 1));
  const expected = ['many.txt'];
  for (let i = 0; i < 23; i++) {
    const path = `module-${i}-${'detail-'.repeat(8)}.txt`;
    expected.push(path); f.harness.workspace.write(path, 'text', null);
  }
  const paths: string[] = [];
  offset = 0;
  while (offset !== null) {
    const result = await f.harness.tools.execute('directory_list', { path: '.', recursive: false, offset, limit: 500 });
    const page = JSON.parse(result.inline).data;
    assert.ok(page.entries.length > 0);
    paths.push(...page.entries.map((entry: { path: string }) => entry.path));
    offset = page.nextOffset;
  }
  assert.deepEqual(paths.sort(), expected.sort());
});

test('state acknowledgements avoid echoing plans but preserve full durable state and evidence', async t => {
  const f = fixture(); t.after(() => f.close());
  const handoff = 'verified evidence and remaining acceptance criteria '.repeat(100);
  const result = await f.harness.tools.execute('task_update', { phase: 'verify', focus: 'fix', handoff, plan: [{ id: 'verify', text: 'run assertions', status: 'todo' }], open_questions: [] });
  assert.equal(JSON.parse(result.inline).data.saved, true);
  assert.equal(JSON.parse(result.full).data.handoff, handoff);
  assert.equal(f.store.getSession(f.session.id).state.handoff, handoff);
  assert.ok(f.harness.tokens.count(result.inline) < f.harness.tokens.count(result.full) / 5);
});

test('saved phase transitions compact accumulated history while retaining constraints and open work', async t => {
  const f = fixture([reply('ready')], { phaseCheckpointTokens: 4000 }); t.after(() => f.close());
  await f.harness.run('Keep public API compatibility and verify the fix.');
  for (let i = 0; i < 18; i++) f.harness.context.append(f.session, { kind: 'notice', text: `log ${i}: ` + 'investigation evidence '.repeat(800) });
  const before = f.session.frame.epoch;
  await f.harness.tools.execute('task_update', { phase: 'verify', focus: 'verify the fix', handoff: 'Cause: numeric sort uses lexicographic order. Fix comparator and run tests.', plan: [{ id: 'verify', text: 'run numeric regression assertions', status: 'todo' }], open_questions: ['check negative numbers'] });
  const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.epoch > before);
  assert.match(prepared.request.snapshot, /public API compatibility/);
  assert.match(prepared.request.snapshot, /lexicographic order/);
  assert.match(prepared.request.snapshot, /numeric regression assertions/);
  assert.match(prepared.request.snapshot, /negative numbers/);
  assert.equal(prepared.request.items.length, 0);
  const epoch = f.session.frame.epoch;
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(f.session.frame.epoch, epoch);
});

test('large mandatory instructions do not cause repeated automatic checkpoints', async t => {
  const f = fixture([reply('ready')], { phaseCheckpointTokens: 4000 }); t.after(() => f.close());
  await f.harness.run('protected directive '.repeat(12000));
  const epoch = f.session.frame.epoch;
  f.session.state.handoff = 'continue'; f.session.frame.phaseCheckpointHint = true;
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(f.session.frame.epoch, epoch);
});

test('automatic compaction bounds recalled material instead of expanding the next request', async t => {
  const f = fixture([reply('ready')], { phaseCheckpointTokens: 4000 }); t.after(() => f.close());
  await f.harness.run('Investigate numeric sorting and retain public exports.');
  for (let i = 0; i < 18; i++) f.harness.context.append(f.session, { kind: 'notice', text: 'old investigation trace '.repeat(900) });
  for (let i = 0; i < 30; i++) {
    const text = 'numeric sorting evidence '.repeat(300);
    const artifact = f.store.artifact(f.session.id, `numeric evidence ${i}`, text);
    f.session.working.push({ id: `entry-${i}`, artifactId: artifact.id, label: `numeric sorting ${i}`, excerpt: text, dependencies: [], stale: false });
  }
  const before = f.harness.context.prepare(f.session, f.harness.tools.definitions()).estimatedTokens;
  await f.harness.tools.execute('task_update', { phase: 'verify', focus: 'numeric sorting', handoff: 'Use numeric comparator; verify public export and unchanged inputs.', plan: [{ id: 'verify', text: 'run assertions', status: 'todo' }], open_questions: [] });
  const after = f.harness.context.prepare(f.session, f.harness.tools.definitions()).estimatedTokens;
  assert.ok(after <= before * 0.65, `${after} must be materially smaller than ${before}`);
});

test('a known edit and its verification can complete in the same model tool batch', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const file = f.harness.workspace.write('value.mjs', 'export const value = 1;\n', null);
  f.provider.script.push(reply('', [
    call('edit', 'file_edit', { path: 'value.mjs', old_text: '= 1', new_text: '= 2', expected_count: 1, expected_hash: file.hash }),
    call('verify', 'command_run', { executable: process.execPath, args: ['--input-type=module', '-e', 'import {value} from "./value.mjs"; if(value!==2) throw new Error("wrong value");'], cwd: '.', timeout_ms: 10000 }),
  ]), reply('done'));
  await f.harness.run('change to 2 and verify');
  const results = f.session.frame.items.filter(i => i.kind === 'tool').map(i => JSON.parse(i.text));
  assert.equal(results.length, 2); assert.ok(results.every(r => r.ok));
  assert.equal(f.provider.requests.length, 2);
});

test('failed edits cancel a following verification without executing its process', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const file = f.harness.workspace.write('value.txt', 'current', null);
  f.provider.script.push(reply('', [
    call('bad-edit', 'file_edit', { path: 'value.txt', old_text: 'missing', new_text: 'new', expected_count: 1, expected_hash: file.hash }),
    call('should-not-run', 'command_run', { executable: process.execPath, args: ['-e', 'require("node:fs").writeFileSync("ran.txt","bad")'], cwd: '.', timeout_ms: 10000 }),
  ]), reply('inspect error'));
  await f.harness.run('edit and verify');
  const results = f.session.frame.items.filter(i => i.kind === 'tool').map(i => JSON.parse(i.text));
  assert.equal(results[1].error.code, 'VERIFICATION_CANCELLED');
  assert.equal(f.harness.workspace.fileHash('ran.txt'), null);
});

test('cached input is still counted in the run token ceiling', async t => {
  const first = reply('', [call('stat', 'path_stat', { path: '.' })]);
  first.usage = { reported: true, inputTokens: 9000, cachedTokens: 8900, outputTokens: 20, cacheWriteTokens: 0 };
  const f = fixture([first, reply('must not request again')], { maxRunInputTokens: 10000 }); t.after(() => f.close());
  await assert.rejects(f.harness.run('inspect once then continue'), /Run input-token budget/);
  assert.equal(f.provider.requests.length, 1);
});
