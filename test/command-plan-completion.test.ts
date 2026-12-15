import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './helpers.js';

test('command completes only named verified work and preserves continuation state on failure',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 f.session.state={phase:'verify',focus:'Preserve public API',handoff:'Keep the pending integration check',openQuestions:['integration input?'],plan:[{id:'edge',text:'Validate edges',status:'doing'},{id:'integration',text:'Check integration',status:'todo'},{id:'cancelled',text:'Cancelled work',status:'cancelled'}]};
 const original=structuredClone(f.session.state);
 const run=(args:string[],ids:string[])=>f.harness.tools.execute('command_run',{executable:process.execPath,args,cwd:'.',timeout_ms:10000,complete_plan_items:ids});
 const failed=await run(['-e','process.exit(1)'],['edge']);
 assert.equal(failed.ok,false);assert.deepEqual(JSON.parse(failed.full).data.completedPlanItems,[]);assert.deepEqual(f.session.state,original);
 const timeout=await f.harness.tools.execute('command_run',{executable:process.execPath,args:['-e','setTimeout(()=>{},10000)'],cwd:'.',timeout_ms:100,complete_plan_items:['edge']});
 assert.equal(timeout.ok,false);assert.equal(JSON.parse(timeout.full).data.timedOut,true);assert.deepEqual(f.session.state,original);
 const controller=new AbortController();controller.abort(new Error('cancelled'));
 const cancelled=await f.harness.tools.execute('command_run',{executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:10000,complete_plan_items:['edge']},controller.signal);
 assert.equal(cancelled.ok,false);assert.deepEqual(f.session.state,original);
 for(const id of ['missing','cancelled']){
  const invalid=await run(['-e','require("fs").writeFileSync("ran","bad")'],[id]);
  assert.equal(JSON.parse(invalid.full).error.code,'INVALID_PLAN_ITEM');assert.equal(existsSync(join(f.root,'ran')),false);
 }
 const passed=await run(['-e','if(2+2!==4)process.exit(1)'],['edge','edge']);
 assert.equal(passed.ok,true);assert.deepEqual(JSON.parse(passed.full).data.completedPlanItems,['edge']);
 original.plan[0]!.status='done';assert.deepEqual(f.session.state,original);
 assert.deepEqual(f.store.getSession(f.session.id).state,original);
});

test('command completion does not leak into reusable verification suites',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 f.session.state.plan=[{id:'edge',text:'Verify numbers',status:'doing'}];
 const command={executable:process.execPath,args:['-e','const assert=require("node:assert/strict");'+Array.from({length:30},(_,i)=>'assert.equal('+i+','+i+');').join('')],cwd:'.',timeout_ms:10000};
 const result=await f.harness.tools.execute('command_run',{...command,complete_plan_items:['edge']});
 const ref=JSON.parse(result.full).data.checksRef;assert.equal(typeof ref,'string');
 assert.deepEqual(JSON.parse(f.store.getArtifact(f.session.id,ref).text),[command]);
 f.session.state.plan[0]!.status='doing';
 const apply=await f.harness.tools.execute('workspace_apply',{files:[{path:'value.txt',content:'ok',edits:null,expected_hash:null}],checks:ref});
 assert.equal(apply.ok,true,apply.full);assert.equal(f.session.state.plan[0]!.status,'doing');
});
