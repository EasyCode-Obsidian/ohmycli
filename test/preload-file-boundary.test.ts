import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, reply, call} from './helpers.js';

for (const mode of ['phase', 'hard-cap'] as const) test(mode + ' compaction preserves explicitly requested complete file evidence', async t => {
  const f = fixture([], {workingSetTokens:1600, phaseCheckpointTokens:mode === 'phase' ? 4000 : 12000,
    ...(mode === 'hard-cap' ? {maxContextTokens:12000} : {})});
  t.after(() => f.close());
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  const text = 'export const values = [' + Array.from({length:180}, (_, i) => i).join(',') + '];\n';
  const file = f.harness.workspace.write('values.mjs', text, null);
  const args = {path:'values.mjs', start_line:null, end_line:null, offset:null, limit:null};
  const read = await f.harness.tools.execute('file_read', args);
  assert.equal(read.ok, true);
  f.harness.context.append(f.session, {kind:'assistant', reply:reply('', [call('old-file','file_read',args)])});
  f.harness.context.append(f.session, {kind:'tool', callId:'old-file', text:read.inline});
  f.harness.context.append(f.session, {kind:'assistant', reply:reply(Array.from({length:7000}, (_, i) => 'historical' + i).join(' '))});
  f.harness.context.append(f.session, {kind:'user', text:'Inspect values.mjs for numeric behavior.'});
  f.session.state.focus = 'numeric behavior';
  f.session.state.handoff = 'Inspect the requested file before deciding the next edit.';
  f.session.frame.phaseCheckpointHint = mode === 'phase';
  const epoch = f.session.frame.epoch;
  f.harness.context.primeFiles('Inspect values.mjs');
  const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.epoch > epoch);
  assert.ok(prepared.estimatedTokens <= prepared.breakdown.hardLimit);
  const snapshot = JSON.parse(prepared.request.snapshot);
  const snapshotHasFullFile = (snapshot.workingContext ?? []).some((e:{excerpt:string;dependencies:{hash:string}[]}) =>
    e.excerpt === text && e.dependencies.some(d => d.hash === file.hash));
  const fullNotice = prepared.request.items.filter(i => i.kind === 'notice' && i.text.startsWith('Harness file evidence'))
    .flatMap(i => JSON.parse((i as {text:string}).text.split(String.fromCharCode(10)).slice(1).join(String.fromCharCode(10))))
    .some(e => e.path === 'values.mjs' && e.complete && e.content === text && e.hash === file.hash);
  assert.ok(snapshotHasFullFile || fullNotice, 'current complete bytes must survive the preparation boundary');
});
