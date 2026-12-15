import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, reply, call } from './helpers.js';

const create = (path: string, content: string) => ({ path, content, expected_hash: null, edits: null });
const check = (code: string) => ({ executable: process.execPath, args: ['-e', code], cwd: '.', timeout_ms: 10000 });

test('check references rerun exact commands and fail against a new regression', async t=>{
  const f=fixture([],{allowCommands:true});t.after(()=>f.close());
  const first=await f.harness.tools.execute('workspace_apply',{files:[create('value.txt','42')],checks:[check('if(require("node:fs").readFileSync("value.txt","utf8")!=="42")process.exit(1)')]});
  assert.equal(first.ok,true);const ref=JSON.parse(first.full).data.checksRef;
  const second=await f.harness.tools.execute('workspace_apply',{files:[{...create('value.txt','wrong'),expected_hash:f.harness.workspace.fileHash('value.txt')}],checks:ref});
  assert.equal(second.ok,false);assert.equal(JSON.parse(second.full).data.checks[0].exitCode,1);
  assert.equal(JSON.parse(second.full).data.checksRef,ref);
  const other=f.store.createSession(f.provider.identity);
  assert.throws(()=>f.store.getArtifact(other.id,ref),/Unknown artifact/);
  const fake=f.store.artifact(f.session.id,'file_read result','[]');
  for(const invalid of [fake.id,'missing-suite']) {
    const result=await f.harness.tools.execute('workspace_apply',{files:[create('unwritten.txt','x')],checks:invalid});
    assert.equal(result.ok,false);assert.equal(f.harness.workspace.fileHash('unwritten.txt'),null);
  }
});

test('apply saves supplied state before mutation and retains it after failed verification', async t=>{
  for(const succeeds of [true,false]) {
    const f=fixture([],{allowCommands:true});t.after(()=>f.close());
    const state={phase:'implement',focus:'Write result',handoff:'Write then verify value',plan:[{id:'fix',text:'Write 42 and verify',status:'doing'}],open_questions:['deployment remains undecided']};
    const apply=f.harness.tools.changes.applyContents.bind(f.harness.tools.changes);
    let saved=false;
    f.harness.tools.changes.applyContents=files=>{
      const persisted=f.store.getSession(f.session.id).state;
      assert.equal(persisted.plan[0]?.status,'doing');assert.equal(persisted.handoff,state.handoff);
      assert.equal(f.harness.workspace.fileHash('value.txt'),null);saved=true;
      return apply(files);
    };
    const result=await f.harness.tools.execute('workspace_apply',{task_state:state,files:[create('value.txt','42')],checks:[check(succeeds?'process.exit(0)':'process.exit(1)')],complete_plan_items:['fix']});
    assert.equal(result.ok,succeeds,result.full);assert.equal(saved,true);
    assert.equal(JSON.parse(result.full).data.taskStateSaved,true);
    assert.equal(f.session.state.plan[0]?.status,succeeds?'done':'doing');
    assert.deepEqual(f.store.getSession(f.session.id).state.openQuestions,state.open_questions);
  }
});

test('apply rejects invalid supplied state or files without replacing saved work', async t=>{
  for(const scenario of ['unfinished','duplicate','bad-file','unknown-id']) {
    const f=fixture([]);t.after(()=>f.close());
    f.session.state.plan=[{id:'keep',text:'Preserve unfinished work',status:'todo'}];f.store.saveSession(f.session);
    const original=structuredClone(f.session.state);
    const item={id:'keep',text:'Preserve unfinished work',status:'doing'};
    const state={phase:'implement',focus:'Change',handoff:'Verify',plan:scenario==='unfinished'?[]:scenario==='duplicate'?[item,item]:[item],open_questions:[]};
    const result=await f.harness.tools.execute('workspace_apply',{task_state:state,files:[scenario==='bad-file'?{...create('value.txt','42'),expected_hash:'f'.repeat(64)}:create('value.txt','42')],checks:null,complete_plan_items:scenario==='unknown-id'?['missing']:null});
    assert.equal(result.ok,false,scenario);assert.equal(f.harness.workspace.fileHash('value.txt'),null);
    assert.deepEqual(f.session.state,original);assert.deepEqual(f.store.getSession(f.session.id).state,original);
  }
});

test('verified apply completes only requested plan items and persists their state', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  f.session.state.plan = [{ id: 'fix', text: 'write 42 and verify', status: 'doing' }, { id: 'review', text: 'review', status: 'todo' }];
  f.session.state.openQuestions = ['deployment target'];
  const result = await f.harness.tools.execute('workspace_apply', { files: [create('value.txt', '42')],
    checks: [check('if(require("node:fs").readFileSync("value.txt","utf8")!=="42")process.exitCode=1')], complete_plan_items: ['fix'] });
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.inline).data.completedPlanItems, ['fix']);
  assert.deepEqual(f.session.state.plan.map(item => item.status), ['done', 'todo']);
  assert.deepEqual(f.session.state.openQuestions, ['deployment target']);
  assert.ok(f.store.events(f.session.id).some(e => e.kind === 'task_state' && (e.data as typeof f.session.state).plan[0]?.status === 'done'));
  const schema = f.harness.tools.definitions().find(tool => tool.name === 'workspace_apply')!.parameters;
  assert.ok((schema.required as string[]).includes('complete_plan_items'));
});

test('apply cannot complete plan items after missing/failed checks, changed content or invalid IDs', async t => {
  for (const scenario of ['unchecked', 'failed', 'changed', 'unknown', 'cancelled']) {
    const f = fixture([], { allowCommands: true }); t.after(() => f.close());
    f.session.state.plan = [{ id: 'fix', text: 'verified change', status: scenario === 'cancelled' ? 'cancelled' : 'todo' }];
    const result = await f.harness.tools.execute('workspace_apply', { files: [create('value.txt', '42')],
      checks: scenario === 'unchecked' ? null : [check(scenario === 'failed' ? 'process.exitCode=1' : scenario === 'changed' ? 'require("node:fs").writeFileSync("value.txt","unexpected")' : '')],
      complete_plan_items: [scenario === 'unknown' ? 'missing' : 'fix'] });
    assert.equal(f.session.state.plan[0]!.status, scenario === 'cancelled' ? 'cancelled' : 'todo', scenario);
    if (scenario === 'unknown' || scenario === 'cancelled') {
      assert.match(result.full, /INVALID_PLAN_ITEM/);
      assert.equal(f.harness.workspace.fileHash('value.txt'), null);
    } else assert.deepEqual(JSON.parse(result.inline).data.completedPlanItems, []);
  }
});

test('combined operation edits and creates files before running its assertions in one tool call', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const original = f.harness.workspace.write('existing.txt', 'old', null);
  const result = await f.harness.tools.execute('workspace_apply', { files: [
    { path: 'existing.txt', expected_hash: original.hash, content: null, edits: [{ old_text: 'old', new_text: 'new', expected_count: 1 }] },
    create('src/new.txt', 'created'),
  ], checks: [check('const fs=require("node:fs"),assert=require("node:assert/strict");assert.equal(fs.readFileSync("existing.txt","utf8"),"new");assert.equal(fs.readFileSync("src/new.txt","utf8"),"created");console.log("passed");')] });
  assert.equal(result.ok, true);
  const data = JSON.parse(result.inline).data;
  assert.equal(data.files.length, 2); assert.equal(data.checks[0].exitCode, 0);
  assert.match(data.files[0].diff, /-old/); assert.match(data.files[0].diff, /\+new/);
  assert.equal(data.files[0].diffTruncated, false);
  assert.equal(data.files[1].created, true);
  assert.equal(data.files[1].matchesRequestedContent, true);
  assert.equal(data.verification, 'passed');
  assert.ok(data.files.every((file: { hash: string }) => /^[a-f0-9]{64}$/.test(file.hash)));
  const journal = f.store.changes(f.session.id).find(change => change.status === 'applied')!;
  await f.harness.tools.changes.undo(journal.id);
  assert.equal(f.harness.workspace.read('existing.txt').text, 'old');
  assert.equal(f.harness.workspace.fileHash('src/new.txt'), null);
});

test('combined operation rejects a bad later file before changing earlier files or running checks', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const original = f.harness.workspace.write('existing.txt', 'old', null);
  const result = await f.harness.tools.execute('workspace_apply', { files: [create('first.txt', 'first'),
    { path: 'existing.txt', expected_hash: original.hash, content: null, edits: [{ old_text: 'missing', new_text: 'new', expected_count: 1 }] },
  ], checks: [check('require("node:fs").writeFileSync("ran.txt","bad")')] });
  assert.equal(result.ok, false); assert.match(result.full, /MATCH_COUNT/);
  assert.equal(f.harness.workspace.fileHash('first.txt'), null);
  assert.equal(f.harness.workspace.fileHash('ran.txt'), null);
  assert.equal(f.harness.workspace.read('existing.txt').text, 'old');
});

test('failed combined checks retain edits and diagnostics, skip subsequent checks, and never imply success', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const result = await f.harness.tools.execute('workspace_apply', { files: [create('new.txt', 'kept for diagnosis')], checks: [
    check('console.error("diagnostic-end");process.exitCode=7'), check('require("node:fs").writeFileSync("ran.txt","bad")'),
  ] });
  assert.equal(result.ok, false);
  const output = JSON.parse(result.inline);
  assert.equal(output.error.code, 'COMMAND_FAILED'); assert.equal(output.data.checksSkipped, 1);
  assert.equal(output.data.verification, 'failed');
  assert.match(output.data.checks[0].stderr, /diagnostic-end/);
  assert.equal(f.harness.workspace.read('new.txt').text, 'kept for diagnosis');
  assert.equal(f.harness.workspace.fileHash('ran.txt'), null);
});

test('combined verification respects command opt-in and safe working directories', async t => {
  const f = fixture(); t.after(() => f.close());
  assert.equal((await f.harness.tools.execute('workspace_apply', { files: [create('new.txt', 'text')], checks: [check('')] })).ok, false);
  assert.equal(f.harness.workspace.fileHash('new.txt'), null);
  const unchecked = await f.harness.tools.execute('workspace_apply', { files: [create('./new.txt', 'text')], checks: null });
  assert.equal(unchecked.ok, true);
  assert.equal(JSON.parse(unchecked.inline).data.verification, 'not_run');
  const enabled = fixture([], { allowCommands: true }); t.after(() => enabled.close());
  assert.equal((await enabled.harness.tools.execute('workspace_apply', { files: [create('blocked.txt', 'text')], checks: [{ ...check(''), cwd: '../outside' }] })).ok, false);
  assert.equal(enabled.harness.workspace.fileHash('blocked.txt'), null);
});

test('combined process startup failures preserve successful file changes and report failed verification', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const result = await f.harness.tools.execute('workspace_apply', { files: [create('new.txt', 'text')], checks: [{ ...check(''), executable: 'nonexistent-ohmycli-test-command' }] });
  assert.equal(result.ok, false);
  assert.equal(JSON.parse(result.inline).data.checks[0].exitCode, null);
  assert.equal(f.harness.workspace.read('new.txt').text, 'text');
});

test('combined operation is a default coding tool and closes a full edit/verify loop in two model calls', async t => {
  const f = fixture([reply('', [call('apply', 'workspace_apply', { files: [create('value.txt', '42')], checks: [check('if(require("node:fs").readFileSync("value.txt","utf8")!=="42")process.exitCode=1')] })]), reply('done')], { allowCommands: true }); t.after(() => f.close());
  await f.harness.run('create and verify');
  assert.ok(f.provider.requests[0]!.tools.some(tool => tool.name === 'workspace_apply'));
  assert.equal(f.provider.requests.length, 2);
  assert.equal(f.session.status, 'idle');
});

test('a phase transition hint is consumed even when its notice was already shown', async t => {
  const f = fixture([reply('ready')]); t.after(() => f.close());
  await f.harness.run('keep current work');
  f.session.frame.seenInvalidations.push('phase-checkpoint');
  f.session.frame.phaseCheckpointHint = true;
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(f.session.frame.phaseCheckpointHint, false);
});

test('a large verified edit keeps structured evidence in the next model request', async t => {
  const f = fixture([], { allowCommands: true, phaseCheckpointTokens: 4000, workingSetTokens: 256, inlineToolTokens: 1400 });
  t.after(() => f.close());
  const edits = Array.from({ length: 16 }, (_, i) => {
    const path = `module-${i}.mjs`;
    const original = `// module ${i}\nexport const value = 0;\n`;
    const expected_hash = f.harness.workspace.write(path, original, null).hash;
    const replacement = Array.from({ length: 20 }, (_, line) => `export const value${line} = ${i + line};\n`).join('');
    if (i === 2) return { path, expected_hash, content: replacement, edits: null };
    return { path, expected_hash, content: null, edits: i === 0
      ? [{ old_text: original, new_text: replacement, expected_count: 1 }]
      : [{ start_line: 1, delete_count: 2, new_text: replacement }] };
  });
  f.provider.script.push(
    reply('', edits.map(({ path }, i) => call(`read-${i}`, 'file_read', { path }))),
    reply('', [call('apply-all', 'workspace_apply', {
      files: edits, checks: [check('console.log("all modules verified")')],
      task_state: { phase: 'verification', focus: 'finish changes', handoff: 'Review the module edits and check results.', plan: [], open_questions: [] },
    })]),
    request => {
      const item = request.items.find(item => item.kind === 'tool' && item.callId === 'apply-all');
      assert.ok(item?.kind === 'tool');
      const receipt = JSON.parse(item.text);
      assert.equal(receipt.data.verification, 'passed');
      assert.equal(receipt.data.checksFromCall, true);
      assert.equal(receipt.data.checks[0].exitCode, 0);
      assert.equal(receipt.data.files.length, edits.length);
      assert.ok(receipt.data.files.every((file: { path: string; hash: string; matchesRequestedContent: boolean }) =>
        file.matchesRequestedContent && file.hash === f.harness.workspace.fileHash(file.path)));
      assert.equal(receipt.data.files[0].diffFromEdits, true);
      assert.equal(receipt.data.files[1].diffTruncated, true);
      assert.equal(receipt.data.files[2].contentFromCall, true);
      assert.equal(receipt.data.files[2].diffArchived, true);
      const archived = JSON.parse(f.store.getArtifact(f.session.id, receipt.artifactId).text);
      assert.match(archived.data.files[0].diff, /\+export const value19/);
      assert.equal(archived.data.files[1].diffTruncated, false);
      assert.match(archived.data.files[2].diff, /\+export const value19/);
      assert.ok(f.harness.tokens.count(item.text) <= f.config.inlineToolTokens);
      return reply('done');
    },
  );
  await f.harness.run('Update the modules and verify the changes.');
  assert.equal(f.session.frame.epoch, 1);
});

test('tight verified batches keep every file outcome and recover the exact hashes', async t => {
  const f = fixture([], { allowCommands: true, inlineToolTokens: 1050 });
  t.after(() => f.close());
  const files = Array.from({ length: 16 }, (_, i) => {
    const path = `module-${i}.mjs`;
    const expected_hash = f.harness.workspace.write(path, `export const value = ${i};\n`, null).hash;
    return { path, expected_hash, content: `export const value = ${i + 100};\n`, edits: null };
  });
  f.provider.script.push(
    reply('', [call('apply', 'workspace_apply', { files, checks: [check('console.log("verified")')] })]),
    request => {
      const item = request.items.find(item => item.kind === 'tool' && item.callId === 'apply');
      assert.ok(item?.kind === 'tool');
      const receipt = JSON.parse(item.text);
      assert.equal(receipt.data.hashesArchived, true);
      assert.equal(receipt.data.files.length, files.length);
      assert.equal(receipt.data.checksFromCall, true);
      const full = JSON.parse(f.store.getArtifact(f.session.id, receipt.artifactId).text).data;
      for (const [index, file] of files.entries()) {
        const hash = f.harness.workspace.fileHash(file.path);
        assert.equal(full.files[index].hash, hash);
        const { path, versionRef, matchesRequestedContent } = receipt.data.files[index];
        assert.deepEqual({ path, versionRef, matchesRequestedContent }, {
          path: file.path, versionRef: 'v:' + hash?.slice(0, 12), matchesRequestedContent: true,
        });
      }
      assert.ok(request.items.some(item => item.kind === 'notice' && item.text.includes('receipts identify the current written bytes')));
      assert.ok(f.harness.tokens.count(item.text) <= f.config.inlineToolTokens);
      return reply('done');
    },
  );
  await f.harness.run('Update module-0.mjs and the other modules. Verify the edits.');
});

test('existing sessions discover the combined operation without dropping their enabled tool prefix', async t => {
  const f = fixture([reply('ready'), reply('still ready')]); t.after(() => f.close());
  f.session.frame.toolNames = ['file_read', 'file_edit', 'tools_enable'];
  await f.harness.run('continue existing session');
  assert.deepEqual(f.provider.requests[0]!.tools.map(tool => tool.name), ['file_read', 'file_edit', 'tools_enable', 'workspace_apply']);
  await f.harness.run('continue again');
  assert.deepEqual(f.provider.requests[1]!.tools, f.provider.requests[0]!.tools);
});

test('large edit diffs are explicitly partial while the complete difference stays recoverable', async t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const before = Array.from({ length: 80 }, (_, i) => `old-${i} ${'evidence '.repeat(8)}\n`).join('');
  const file = f.harness.workspace.write('large.txt', before, null);
  const after = before.replaceAll('old-', 'new-');
  const result = await f.harness.tools.execute('workspace_apply', { files: [{ path: 'large.txt', expected_hash: file.hash, content: after, edits: null }], checks: null });
  assert.equal(result.ok, true);
  const output = JSON.parse(result.inline);
  assert.equal(output.data.files[0].diffTruncated, true);
  assert.equal(JSON.parse(result.full).data.files[0].diffTruncated, false);
  const complete = f.harness.tools.changes.diff(output.changeId).diff;
  assert.match(complete, /old-79/); assert.match(complete, /new-79/);
  assert.ok(f.harness.tokens.count(result.inline) <= 512);
});

test('uneven file diffs share the total receipt budget before truncation', async t => {
  const f = fixture([], { inlineToolTokens: 1400 }); t.after(() => f.close());
  const first = f.harness.workspace.write('small.txt', 'old', null);
  const second = f.harness.workspace.write('larger.txt', 'old', null);
  const content = Array.from({length: 60}, (_,i) => 'new value '+i).join(String.fromCharCode(10));
  const result = await f.harness.tools.execute('workspace_apply', {files:[
    {path:'small.txt',expected_hash:first.hash,content:'new',edits:null},
    {path:'larger.txt',expected_hash:second.hash,content,edits:null},
  ],checks:null});
  const receipt=JSON.parse(result.inline);
  assert.equal(result.ok,true);
  assert.ok(f.harness.tokens.count(receipt.data.files[1].diff)>280);
  assert.equal(receipt.data.files[1].diffTruncated,false);
  assert.match(receipt.data.files[1].diff,/new value 59/);
  assert.ok(f.harness.tokens.count(result.inline)<=1400);
});

test('diffs describe actual files even when a verification command rewrites a file', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const file = f.harness.workspace.write('value.txt', 'old\n', null);
  const result = await f.harness.tools.execute('workspace_apply', { files: [{ path: 'value.txt', expected_hash: file.hash, content: 'intermediate\n', edits: null }], checks: [check('require("node:fs").writeFileSync("value.txt","formatted\\n")')] });
  assert.equal(result.ok, true);
  const data = JSON.parse(result.inline).data.files[0];
  assert.equal(data.changedDuringChecks, true);
  assert.equal(data.matchesRequestedContent, false);
  assert.match(data.diff, /\+formatted/);
  assert.ok(!data.diff.includes('+intermediate'));
  assert.equal(data.hash, f.harness.workspace.read('value.txt').hash);
  const followUp = await f.harness.tools.execute('workspace_apply', {
    files: [{ path: 'value.txt', expected_hash: data.versionRef, content: 'next\n', edits: null }], checks: null,
  });
  assert.equal(followUp.ok, true);
});

test('verbose successful verification retains complete status without flagging the entire result as truncated', async t => {
  const f = fixture([], { allowCommands: true }); t.after(() => f.close());
  const result = await f.harness.tools.execute('workspace_apply', { files: [create('module.mjs', 'export const value = 42;')],
    checks: [check('console.log("successful fixture\\n".repeat(400));console.log("ASSERTIONS_PASSED")')] });
  const output = JSON.parse(result.inline);
  assert.equal(result.ok, true);
  assert.equal(output.truncated, undefined);
  assert.equal(output.data.verification, 'passed');
  assert.equal(output.data.files[0].matchesRequestedContent, true);
  assert.equal(output.data.checks[0].exitCode, 0);
  assert.ok(output.data.checks[0].logExcerpt.stdoutOmittedCharacters > 0);
  assert.match(output.data.checks[0].stdout, /ASSERTIONS_PASSED/);
  assert.ok(JSON.parse(result.full).data.checks[0].stdout.length > output.data.checks[0].stdout.length);
  assert.ok(f.harness.tokens.count(result.inline) <= f.config.inlineToolTokens);
});
