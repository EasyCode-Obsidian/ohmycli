import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './helpers.js';

test('shared handoff preserves durable state and provenance through reload, stale evidence and retirement', async t => {
  const f=fixture();t.after(()=>f.close());
  const text='Cause: default sort is lexical. Preserve named export and caller input. Next: after authorization recheck current source, add numeric comparator and run Node verification. '.repeat(4);
  writeFileSync(join(f.root,'numbers.mjs'),'original');
  const hash=f.harness.workspace.fileHash('numbers.mjs');
  const evidence=f.store.artifact(f.session.id,'observed source','original');
  f.session.state.plan=[{id:'verify',text:'Verify after implementation',status:'todo'}];
  f.session.state.openQuestions=['Implementation authorized?'];
  const saved=await f.harness.tools.execute('memory_save',{kind:'decision',text,handoff:true,evidence:[evidence.id],files:[{path:'numbers.mjs',hash}],pinned:true,replaces:null});
  assert.equal(saved.ok,true);
  const memory=f.store.memories(f.session.id)[0]!;
  assert.equal(f.store.getSession(f.session.id)!.state.handoff,text);
  f.harness.checkpoint();
  let snapshot=JSON.parse(f.session.frame.snapshot);
  assert.ok(snapshot.task.handoff.includes(memory.id));
  assert.equal(snapshot.pinnedMemories[0].text,text);
  assert.deepEqual(snapshot.pinnedMemories[0].evidence,[evidence.id]);
  assert.equal(snapshot.pinnedMemories[0].dependencies[0].hash,hash);
  assert.deepEqual(snapshot.task.plan,f.session.state.plan);
  assert.deepEqual(snapshot.task.openQuestions,f.session.state.openQuestions);
  assert.equal(f.session.state.handoff,text);
  writeFileSync(join(f.root,'numbers.mjs'),'external change');
  f.harness.checkpoint();
  snapshot=JSON.parse(f.session.frame.snapshot);
  assert.equal(snapshot.pinnedMemories[0].stale,true);
  assert.equal(snapshot.task.handoff,text);
  assert.equal((await f.harness.tools.execute('memory_retire',{id:memory.id,reason:'superseded'})).ok,true);
  f.harness.checkpoint();
  snapshot=JSON.parse(f.session.frame.snapshot);
  assert.equal(snapshot.pinnedMemories.length,0);
  assert.equal(snapshot.task.handoff,text);
});

test('short or unpinned handoffs stay inline and explicit corrections remain authoritative',async t=>{
  const f=fixture();t.after(()=>f.close());
  for(const pinned of [false,true]) {
    assert.equal((await f.harness.tools.execute('memory_save',{kind:'decision',text:'Next: verify',handoff:true,evidence:[],files:[],pinned,replaces:null})).ok,true);
    f.harness.checkpoint();
    assert.equal(JSON.parse(f.session.frame.snapshot).task.handoff,'Next: verify');
  }
  f.session.state.handoff='Corrected next step';
  f.harness.checkpoint();
  assert.equal(JSON.parse(f.session.frame.snapshot).task.handoff,'Corrected next step');
});

test('advertised shared handoff accepts new calls while older explicit calls and null remain compatible',async t=>{
  const f=fixture();t.after(()=>f.close());
  const tool=f.harness.tools.definitions().find(t=>t.name==='memory_save')!;
  const schema=(tool.parameters.properties as Record<string,any>).handoff;
  assert.deepEqual(schema.anyOf,[{type:'boolean',enum:[true]},{type:'null'}]);
  const args={kind:'decision',text:'Observed finding',evidence:[],files:[],pinned:true,replaces:null};
  assert.equal((await f.harness.tools.execute('memory_save',{...args,handoff:'Existing explicit next step'})).ok,true);
  assert.equal(f.session.state.handoff,'Existing explicit next step');
  assert.equal((await f.harness.tools.execute('memory_save',{...args,handoff:null})).ok,true);
  assert.equal(f.session.state.handoff,'Existing explicit next step');
  assert.equal((await f.harness.tools.execute('memory_save',{...args,text:'New finding; next verify',handoff:true})).ok,true);
  assert.equal(f.store.getSession(f.session.id)!.state.handoff,'New finding; next verify');
});
