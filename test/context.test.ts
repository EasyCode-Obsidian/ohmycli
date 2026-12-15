import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pendingCalls } from '../src/context.js';
import { fixture, call, reply } from './helpers.js';

test('original constraints and corrections survive repeated phase checkpoints verbatim', async t => {
  const f = fixture([reply('已记录'), reply('已更新')]); t.after(() => f.close());
  await f.harness.run('硬约束：保持 API 兼容；不修改数据库结构。');
  const initial = f.session.instructions[0]!;
  await f.harness.run('补充要求：测试覆盖空值输入。');
  for (let i = 0; i < 5; i++) f.harness.checkpoint(`phase ${i}`);
  let snapshot = JSON.parse(f.session.frame.snapshot);
  assert.equal(snapshot.activeUserDirectives[0].text, initial.text);
  assert.equal(snapshot.activeUserDirectives[1].text, '补充要求：测试覆盖空值输入。');
  f.harness.replaceInstruction(initial.id, '允许兼容性的数据库迁移；仍需保持 API 兼容。');
  f.harness.checkpoint();
  snapshot = JSON.parse(f.session.frame.snapshot);
  assert.equal(snapshot.activeUserDirectives.length, 2);
  assert.ok(snapshot.activeUserDirectives.some((i: { text: string }) => i.text === '允许兼容性的数据库迁移；仍需保持 API 兼容。'));
  assert.equal(f.session.instructions.find(i => i.id === initial.id)?.active, false);
  assert.ok(f.store.search(f.session.id, '不修改数据库结构').length);
});

test('within a phase, context prefix and native tool chain are append-only', async t => {
  const f = fixture([
    reply('', [call('one', 'directory_list', { path: '.', recursive: false, offset: null, limit: null })]),
    reply('done'),
  ]); t.after(() => f.close());
  await f.harness.run('查看目录');
  const [first, second] = f.provider.requests;
  assert.equal(first!.snapshot, second!.snapshot);
  assert.equal(first!.system, second!.system);
  assert.deepEqual(second!.items.slice(0, first!.items.length), first!.items);
  assert.deepEqual(pendingCalls(second!.items), []);
});

test('memory and working evidence are invalidated when a file changes externally', async t => {
  const f = fixture([reply('ready')]); t.after(() => f.close());
  const file = f.harness.workspace.write('code.ts', 'export const value = 1;', null);
  const read = await f.harness.tools.execute('file_read', { path: 'code.ts', start_line: null, end_line: null, offset: null, limit: null });
  const saved = await f.harness.tools.execute('memory_save', { kind: 'fact', text: 'value is 1', evidence: [read.artifactId], files: [{ path: 'code.ts', hash: file.hash }], pinned: true, replaces: null });
  assert.equal(saved.ok, true);
  const memory = JSON.parse(saved.full).data;
  await f.harness.run('继续分析 value');
  writeFileSync(join(f.root, 'code.ts'), 'export const value = 2;');
  const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(f.store.getMemory(f.session.id, memory.id).stale, true);
  assert.equal(f.session.working[0]!.stale, true);
  assert.ok(prepared.request.items.some(i => i.kind === 'notice' && i.text.includes(memory.id)));
  f.harness.checkpoint();
  const snapshot = JSON.parse(f.session.frame.snapshot);
  assert.equal(snapshot.pinnedMemories[0].stale, true);
  assert.ok(!(snapshot.workingContext ?? []).some((entry: { label?: string }) => entry.label?.startsWith('code.ts')));
});

test('a memory cannot bind stale evidence to a newly changed file version', async t => {
  const f = fixture(); t.after(() => f.close());
  const file = f.harness.workspace.write('code.ts', 'old', null);
  const artifact = f.store.artifact(f.session.id, 'old code', 'old');
  writeFileSync(join(f.root, 'code.ts'), 'new');
  const result = await f.harness.tools.execute('memory_save', { kind: 'fact', text: 'code is old', evidence: [artifact.id], files: [{ path: 'code.ts', hash: file.hash }], pinned: true, replaces: null });
  assert.equal(result.ok, false);
  assert.equal(f.store.memories(f.session.id).length, 0);
});

test('unfinished plan items cannot silently disappear during a state update', async t => {
  const f = fixture(); t.after(() => f.close());
  const first = { phase: 'fix', focus: 'fix the bug', handoff: '', plan: [{ id: 'test', text: 'run regression tests', status: 'todo' }], open_questions: [] };
  assert.equal((await f.harness.tools.execute('task_update', first)).ok, true);
  assert.equal((await f.harness.tools.execute('task_update', { ...first, plan: [] })).ok, false);
  assert.equal(f.session.state.plan[0]!.id, 'test');
});

test('facts require evidence; unknown and foreign-session evidence are rejected', async t => {
  const f = fixture(); t.after(() => f.close());
  const args = { kind: 'fact', text: 'tests passed', evidence: [], files: [], pinned: true, replaces: null };
  assert.equal((await f.harness.tools.execute('memory_save', args)).ok, false);
  const foreign = f.store.createSession('foreign');
  const evidence = f.store.artifact(foreign.id, 'foreign', 'pass');
  assert.equal((await f.harness.tools.execute('memory_save', { ...args, evidence: [evidence.id] })).ok, false);
  assert.equal((await f.harness.tools.execute('memory_save', { ...args, kind: 'hypothesis' })).ok, true);
});

test('checkpoints never split a pending tool call from its result', t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.context.append(f.session, { kind: 'user', text: 'inspect' });
  f.harness.context.append(f.session, { kind: 'assistant', reply: reply('', [call('pending', 'path_stat', { path: '.' })]) });
  assert.throws(() => f.harness.checkpoint(), /all tool results/);
  assert.throws(() => pendingCalls([{ kind: 'tool', callId: 'orphan', text: '{}' }]), /Orphan/);
});

test('hard budget failure preserves required instructions instead of truncating them', t => {
  const f = fixture([], { softContextTokens: 1000, maxContextTokens: 2000 }); t.after(() => f.close());
  const instruction = '必须保留用户约束。'.repeat(1500);
  f.session.instructions.push({ id: 'pin', text: instruction, active: true, replaces: null });
  assert.throws(() => f.harness.context.prepare(f.session, []), /input budget/);
  assert.equal(JSON.parse(f.session.frame.snapshot).activeUserDirectives[0].text, instruction);
  assert.equal(f.store.getSession(f.session.id).instructions[0]!.text, instruction);
});

test('explicit phase transition preserves handoff, plan and saved failures while shrinking old history', async t => {
  const f = fixture([
    reply('', [call('s', 'task_update', { phase: 'verify', focus: 'verify fix', handoff: 'run tests next', plan: [{ id: 'test', text: 'run tests', status: 'todo' }], open_questions: [] })]),
    reply('', [call('c', 'context_checkpoint', { reason: 'investigation complete', handoff: 'Cause found; verify the change with tests.' })]),
    request => { assert.match(request.snapshot, /Cause found/); assert.match(request.snapshot, /run tests/); assert.equal(request.items.length, 0); return reply('ready to verify'); },
  ]); t.after(() => f.close());
  assert.equal(await f.harness.run('修复问题，必须验证'), 'ready to verify');
  assert.equal(f.session.frame.epoch, 2);
  assert.ok(f.store.historyItems(f.session.id).length > f.session.frame.items.length);
});

test('saved handoff compacts accumulated history even when the phase name is unchanged', async t => {
  const f=fixture([reply('ready')], {phaseCheckpointTokens:4000,workingSetTokens:256});t.after(()=>f.close());
  await f.harness.run('Keep original public exports');
  f.session.state.phase='implementation';
  for(let i=0;i<16;i++) f.harness.context.append(f.session,{kind:'notice',text:'Archived diagnostic '+i+': '+'trace waiting '.repeat(500)});
  f.harness.context.append(f.session,{kind:'user',text:'Continue with latest evidence'});
  const recent={kind:'assistant' as const,reply:reply('',[call('recent','file_read',{path:'source.txt',start_line:null,end_line:null,offset:null,limit:null})])};
  f.harness.context.append(f.session,recent);
  f.harness.context.append(f.session,{kind:'tool',callId:'recent',text:JSON.stringify({ok:true,data:{content:'LATEST_EVIDENCE_943'}})});
  const before=f.session.frame.epoch;
  const saved=await f.harness.tools.execute('task_update',{phase:'implementation',focus:'continue',handoff:'Use current source; verify public exports.',plan:[{id:'verify',text:'Verify original exports',status:'todo'}],open_questions:[]});
  assert.equal(saved.ok,true);
  const prepared=f.harness.context.prepare(f.session,f.harness.tools.definitions());
  assert.ok(f.session.frame.epoch>before);
  assert.match(prepared.request.snapshot,/Keep original public exports/);
  assert.match(prepared.request.snapshot,/Verify original exports/);
  assert.match(JSON.stringify(prepared.request.items),/LATEST_EVIDENCE_943/);
  assert.deepEqual(pendingCalls(prepared.request.items),[]);
  assert.ok(f.store.search(f.session.id,'Archived diagnostic').length);
  assert.ok(prepared.estimatedTokens<8000);
});

test('a new user turn compacts a completed turn even after additional evidence arrives', async t=>{
  const f=fixture([reply('done'),request=>{
    assert.ok(f.session.frame.epoch>firstEpoch);
    assert.match(request.snapshot,/Preserve exports/);
    assert.ok(f.harness.context.requestTokens(request)<8000);
    return reply('continued');
  }],{phaseCheckpointTokens:4000,workingSetTokens:256});t.after(()=>f.close());
  let firstEpoch=0;
  await f.harness.run('Preserve exports');
  firstEpoch=f.session.frame.epoch;
  for(let i=0;i<16;i++) f.harness.context.append(f.session,{kind:'notice',text:'External evidence '+i+': '+'long diagnostic '.repeat(500)});
  await f.harness.run('Continue with the next feature');
  assert.ok(f.store.search(f.session.id,'External evidence').length);
});

test('saving a memory handoff preserves pending work and rejects invalid evidence before state changes',async t=>{
  const f=fixture();t.after(()=>f.close());
  f.session.state.plan=[{id:'verify',text:'verify exports',status:'todo'}];
  f.session.state.openQuestions=['compatibility?'];
  const args={kind:'decision',text:'Keep exports',evidence:[],files:[],pinned:true,replaces:null,handoff:'Implement and verify next'};
  assert.equal((await f.harness.tools.execute('memory_save',args)).ok,true);
  assert.equal(f.store.getSession(f.session.id).state.handoff,args.handoff);
  assert.equal(f.session.state.plan[0]?.status,'todo');
  assert.deepEqual(f.session.state.openQuestions,['compatibility?']);
  assert.equal((await f.harness.tools.execute('memory_save',{...args,evidence:['invalid'],handoff:'bad'})).ok,false);
  assert.equal(f.session.state.handoff,args.handoff);
  assert.equal(f.store.memories(f.session.id).length,1);
});

test('missing history can be found and read exactly after its phase is removed', async t => {
  const f = fixture([reply('old detail: failure marker ZX-592'), reply('new phase')]); t.after(() => f.close());
  await f.harness.run('Investigate the old failure');
  f.harness.checkpoint('switch');
  await f.harness.run('Work on a new part');
  const matches = f.store.search(f.session.id, 'ZX-592');
  const event = matches.find(m => m.type === 'event');
  assert.ok(event);
  const result = await f.harness.tools.execute('history_read', { id: Number(event.id), after: null, limit: null });
  assert.match(result.full, /ZX-592/);
});

test('hard limit still rescues an oversized request with early compression disabled', async t => {
  const f = fixture([reply('done')], { autoCompact: false, softContextTokens: 2000, maxContextTokens: 6000 });
  t.after(() => f.close());
  await f.harness.run('start');
  for (let i = 0; i < 30; i++) {
    f.harness.context.append(f.session, { kind: 'notice', text: 'padding '.repeat(200) });
  }
  const epochBefore = f.session.frame.epoch;
  const prepared = f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.epoch > epochBefore, 'auto-checkpoint should increment epoch');
  assert.ok(prepared.estimatedTokens <= prepared.breakdown.hardLimit);
});

test('completed dialogue keeps its prefix beyond 12k and honors a new threshold on the next turn', async context => {
  const sample = fixture([reply('材料内容 '.repeat(6500)), reply('继续'), reply('不压缩'), reply('已压缩')], { maxContextTokens: 100_000 });
  context.after(() => sample.close());
  await sample.harness.run('把访谈整理成纪要，保留原始日期。');
  const epoch = sample.session.frame.epoch;
  await sample.harness.run('继续补充');
  assert.ok(sample.session.frame.budget!.demandTokens > 12_000);
  assert.equal(sample.session.frame.epoch, epoch);
  sample.config.compressionThreshold = 8000;
  sample.config.autoCompact = false;
  await sample.harness.run('继续写第三段');
  assert.equal(sample.session.frame.epoch, epoch);
  assert.ok(!sample.session.frame.seenInvalidations.includes('budget-notice'));
  sample.config.autoCompact = true;
  await sample.harness.run('总结全文');
  assert.equal(sample.session.frame.epoch, epoch + 1);
  assert.equal(sample.session.frame.budget!.softLimitTokens, 8000);
  assert.match(sample.provider.requests.at(-1)!.snapshot, /保留原始日期/);
  assert.ok(sample.store.historyItems(sample.session.id).some(item => item.kind === 'assistant' && item.reply.text === '材料内容 '.repeat(6500)));
});

test('checkpoint auto-summarizes phase tool activity in handoff', async t => {
  const f = fixture([
    reply('', [call('r1', 'file_read', { path: 'x.txt', start_line: null, end_line: null, offset: null, limit: null })]),
    reply('analyzed'),
  ]); t.after(() => f.close());
  f.harness.workspace.write('x.txt', 'content', null);
  await f.harness.run('read the file');
  f.harness.checkpoint('end phase');
  assert.ok(JSON.parse(f.session.frame.snapshot).recentTools.calls.includes('file_read(x.txt)'));
});

test('first phase uses the same bounded checkpoint notice as subsequent phases', async t => {
  const f = fixture([reply('done')], { maxContextTokens: 100_000, compressionThreshold: '20%' });
  t.after(() => f.close());
  await f.harness.run('begin');
  assert.equal(f.session.frame.epoch, 1);
  for (let i = 0; i < 80; i++) f.harness.context.append(f.session, { kind: 'notice', text: 'pad '.repeat(300) });
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.seenInvalidations.includes('budget-notice'),
    'first phase should not wait for a disproportionately large history');
  f.harness.checkpoint('phase done');
  assert.ok(f.session.frame.epoch > 1);
  for (let i = 0; i < 80; i++) f.harness.context.append(f.session, { kind: 'notice', text: 'pad '.repeat(300) });
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.ok(f.session.frame.seenInvalidations.includes('budget-notice'),
    'epoch 2+ should emit budget notice at the normal soft limit');
});

test('checkpoint handoff includes failure codes from failed tools', async t => {
  const f = fixture([
    reply('', [call('s1', 'path_stat', { path: 'missing_file' })]),
    reply('noted'),
  ]); t.after(() => f.close());
  await f.harness.run('check file');
  f.harness.checkpoint('end');
  assert.ok(JSON.parse(f.session.frame.snapshot).recentTools.errors.includes('ENOENT'));
});
