import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('verification-only apply reruns the exact suite without a file change and retains failed plan work',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 const w=f.harness.workspace;
 const source=w.write('value.txt','ok',null);
 const command={executable:process.execPath,args:['-e','const fs=require("node:fs");fs.appendFileSync("runs.txt","run"+String.fromCharCode(10));if(fs.readFileSync("value.txt","utf8")!=="ok")process.exit(1);'],cwd:'.',timeout_ms:10000};
 const ref=f.store.artifact(f.session.id,'verification commands',JSON.stringify([command])).id;
 f.session.state.plan=[{id:'verify',text:'Run exact verification',status:'doing'}];
 const run=()=>f.harness.tools.execute('workspace_apply',{files:[],checks:ref,complete_plan_items:['verify']});
 const first=await run();assert.equal(first.ok,true,first.full);
 const data=JSON.parse(first.full);assert.equal(data.data.verification,'passed');
 assert.deepEqual(data.data.files,[]);assert.equal(data.changeId,undefined);
 assert.equal(w.fileHash('value.txt'),source.hash);assert.equal(f.session.state.plan[0]!.status,'done');
 f.session.state.plan[0]!.status='doing';w.write('value.txt','changed externally',source.hash);
 const failed=await run();assert.equal(failed.ok,false,failed.full);
 assert.equal(JSON.parse(failed.full).data.verification,'failed');assert.equal(f.session.state.plan[0]!.status,'doing');
 assert.equal(w.read('value.txt').text,'changed externally');assert.equal(w.read('runs.txt').text,'run\nrun\n');
 assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM changes").get()!.n,0);
});

test('empty apply requires actual checks and still obeys command permissions',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 for(const checks of [null,[]]){
  const r=await f.harness.tools.execute('workspace_apply',{files:[],checks});
  assert.equal(r.ok,false);assert.equal(JSON.parse(r.full).error.code,'INVALID_CHANGE');
 }
 const off=fixture();t.after(()=>off.close());
 const r=await off.harness.tools.execute('workspace_apply',{files:[],checks:[{executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:1000}]});
 assert.equal(r.ok,false);assert.equal(JSON.parse(r.full).error.code,'INVALID_ARGUMENTS');
});
