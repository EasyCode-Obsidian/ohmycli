import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('initial execution plan preserves durable focus and failure state before edits',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 f.session.state.focus='User acceptance and constraints';
 const definitions=f.harness.tools.definitions();
 const schema=()=>f.harness.context.advertisedTools(f.session,definitions).find(x=>x.name==='workspace_apply')!.parameters as any;
 const initial=schema().properties.task_state.anyOf;
 assert.equal(initial.filter((x:any)=>x.type==='object').length,1);
 assert.deepEqual(initial.find((x:any)=>x.type==='object').required,['plan','open_questions']);
 const plan=[{id:'fix',text:'Create a.txt and verify it',status:'doing'}];
 const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'a.txt',content:'hello',expected_hash:null,edits:null}],checks:[{executable:process.execPath,args:['-e','process.exit(1)'],cwd:'.',timeout_ms:1000}],task_state:{plan,open_questions:[]},complete_plan_items:['fix']});
 assert.equal(result.ok,false);const saved=f.store.getSession(f.session.id).state;
 assert.equal(saved.focus,'User acceptance and constraints');assert.equal(saved.phase,'start');assert.equal(saved.plan[0]!.status,'doing');
 f.session.state.handoff='Unresolved continuation evidence';
 const later=schema().properties.task_state.anyOf.find((x:any)=>x.type==='object');
 assert.ok(later.required.includes('handoff'));
});
