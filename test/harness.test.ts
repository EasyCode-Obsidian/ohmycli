import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from '../src/harness.js';
import { Store } from '../src/store.js';
import { acquireWorkspaceLock } from '../src/lock.js';
import { fixture, call, reply } from './helpers.js';
import { runCommand } from '../src/command.js';

test('same-response plan persists before edits; failed state cancels later writes and commands', async t=>{
  for(const valid of [true,false]) {
    const plan={phase:'implement',focus:'Create verified result',handoff:'Write and check result.txt',plan:[{id:'write',text:'Create result.txt with expected content and verify',status:'doing'}],open_questions:[]};
    const f=fixture([reply('',[
      call('plan','task_update',valid?plan:{...plan,plan:[]}),
      call('apply','workspace_apply',{files:[{path:'result.txt',expected_hash:null,content:'done',edits:null}],checks:[{executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:10000}],complete_plan_items:['write']}),
      call('command','command_run',{executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:10000}),
    ]),reply('finished')],{allowCommands:true});t.after(()=>f.close());
    if(!valid)f.session.state.plan=[{id:'unfinished',text:'Must retain work',status:'todo'}];
    let savedBeforeApply=false;
    await f.harness.run('Create a verified result',{onEvent:event=>{
      if(event.type==='tool_start'&&event.name==='workspace_apply')savedBeforeApply=f.store.getSession(f.session.id).state.plan.some(item=>item.id==='write'&&item.status==='doing');
    }});
    assert.equal(existsSync(join(f.root,'result.txt')),valid);
    if(valid){assert.equal(savedBeforeApply,true);assert.equal(f.session.state.plan[0]?.status,'done');}
    else {
      assert.equal(f.session.state.plan[0]?.id,'unfinished');
      for(const id of ['apply','command'])assert.match(f.store.toolRun(f.session.id,id)!.result!,/TASK_STATE_FAILED/);
    }
  }
});

test('a real tool loop creates and edits a file, persists metrics, and resumes a saved session', async t => {
  const f = fixture([
    reply('', [call('create', 'file_create', { path: 'hello.txt', content: 'old' })]),
    request => {
      const last = request.items.at(-1)!;
      assert.equal(last.kind, 'tool');
      if (last.kind !== 'tool') throw new Error();
      const hash = JSON.parse(last.text).data.hash;
      return reply('', [call('edit', 'file_edit', { path: 'hello.txt', old_text: 'old', new_text: 'new', expected_count: 1, expected_hash: hash })]);
    }, reply('完成'), reply('恢复成功'),
  ]); t.after(() => f.close());
  assert.equal(await f.harness.run('创建并修改文件'), '完成');
  assert.equal(f.harness.workspace.read('hello.txt').text, 'new');
  assert.equal(f.store.metrics(f.session.id).length, 3);
  const reopened = new Store(f.root);
  try {
    const resumed = new Harness(reopened, f.config, f.provider, reopened.getSession(f.session.id));
    assert.equal(await resumed.run('继续'), '恢复成功');
    assert.equal(resumed.session.instructions.length, 2);
  } finally { reopened.close(); }
});

test('crash recovery never re-executes a mutation with unknown outcome', async t => {
  const f = fixture([request => { assert.match(JSON.stringify(request.items), /INTERRUPTED_TOOL/); return reply('需要检查文件'); }]); t.after(() => f.close());
  const tool = call('interrupted', 'file_create', { path: 'created.txt', content: 'first' });
  f.session.instructions.push({ id: 'user', text: 'create a file', active: true, replaces: null });
  f.harness.context.checkpoint(f.session, 'start');
  f.harness.context.append(f.session, { kind: 'assistant', reply: reply('', [tool]) });
  f.store.startTool(f.session.id, tool.id, tool.name, tool.arguments);
  f.harness.workspace.write('created.txt', 'written before crash', null);
  const resumed = new Harness(f.store, f.config, f.provider, f.store.getSession(f.session.id));
  await resumed.run(null);
  assert.equal(resumed.workspace.read('created.txt').text, 'written before crash');
  assert.equal(f.store.artifactIndex(f.session.id).some(a => a.label === 'file_create result'), false);
});

test('pending but unstarted tools are cancelled on resume before new user steering', async t => {
  const f = fixture([reply('取消成功')]); t.after(() => f.close());
  const tool = call('pending', 'file_create', { path: 'should-not-exist.txt', content: 'x' });
  f.harness.context.append(f.session, { kind: 'assistant', reply: reply('', [tool]) });
  await f.harness.run('不要创建那个文件');
  assert.equal(existsSync(join(f.root, 'should-not-exist.txt')), false);
  assert.match(JSON.stringify(f.provider.requests), /CANCELLED_TOOL/);
});

test('provider/model switches cannot replay incompatible native state', t => {
  const f = fixture(); t.after(() => f.close());
  f.provider.identity = 'chat:different-model';
  assert.throws(() => new Harness(f.store, f.config, f.provider, f.session), /same API endpoint/);
});

test('normal tool runs pass the former 60-round and five-million-token ceilings', async context => {
  const responses = Array.from({ length: 61 }, (_, index) => {
    const response = reply('', [call(`inspect-${index}`, 'path_stat', { path: '.' })]);
    response.usage.inputTokens = 100_000;
    return response;
  });
  const sample = fixture([...responses, reply('finished')]);
  context.after(() => sample.close());
  assert.equal(await sample.harness.run('check each result'), 'finished');
  assert.equal(sample.provider.requests.length, 62);
  assert.equal(sample.store.runs(sample.session.id)[0]?.toolCalls, 61);
});

test('round limit leaves a valid resumable tool chain', async t => {
  const f = fixture([reply('', [call('one', 'path_stat', { path: '.' })]), reply('done')], { maxToolRounds: 1 }); t.after(() => f.close());
  await assert.rejects(f.harness.run('inspect'), /model rounds/);
  assert.equal(await f.harness.run(null), 'done');
});

test('workspace lock rejects concurrent writers and releases cleanly', t => {
  const f = fixture(); t.after(() => f.close());
  const unlock = acquireWorkspaceLock(f.store.directory);
  assert.throws(() => acquireWorkspaceLock(f.store.directory), /Another ohmycli process/);
  unlock();
  acquireWorkspaceLock(f.store.directory)();
});

test('command tool is opt-in and captures exit status and literal arguments without a shell', async t => {
  const f = fixture(); t.after(() => f.close());
  assert.ok(!f.harness.tools.definitions().some(tool => tool.name === 'command_run'));
  const result = await runCommand(process.execPath, ['-e', 'process.stdout.write(process.argv[1]); process.stderr.write("err"); process.exitCode=7', '$(literal); & no-shell'], f.root, 3000);
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, '$(literal); & no-shell');
  assert.equal(result.stderr, 'err');
});

test('commands terminate on timeout and abort', async t => {
  const f = fixture(); t.after(() => f.close());
  const timed = await runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], f.root, 100);
  assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const promise = runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], f.root, 5000, controller.signal);
  setTimeout(() => controller.abort(), 100);
  const aborted = await promise;
  assert.equal(aborted.aborted, true);
});

test('tool name failures reduce tolerance across different arguments', async t => {
  const f = fixture([
    reply('', [call('c1', 'path_stat', { path: 'no_a' })]),
    reply('', [call('c2', 'path_stat', { path: 'no_b' })]),
    reply('', [call('c3', 'path_stat', { path: 'no_c' })]),
    reply('', [call('c4', 'path_stat', { path: 'no_d' })]),
    reply('', [call('c5', 'path_stat', { path: 'no_a' })]),
    reply('unreachable'),
  ], { repeatedFailureLimit: 2 }); t.after(() => f.close());
  await assert.rejects(f.harness.run('test'), /tool failures/);
  assert.equal(f.provider.script.length, 1, 'last reply should remain unconsumed');
});

test('multiple read-only tools in one turn resolve correctly via parallel path', async t => {
  const f = fixture([
    reply('', [
      call('a', 'path_stat', { path: '.' }),
      call('b', 'path_stat', { path: '.' }),
    ]),
    reply('both done'),
  ]); t.after(() => f.close());
  const result = await f.harness.run('stat twice');
  assert.equal(result, 'both done');
  const toolItems = f.session.frame.items.filter(i => i.kind === 'tool');
  assert.equal(toolItems.length, 2);
  for (const item of toolItems) {
    if (item.kind === 'tool') assert.equal(JSON.parse(item.text).ok, true);
  }
});
