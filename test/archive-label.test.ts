import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('archive search finds an old command suite by label without crossing sessions or losing body matches',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 const command={executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:10000};
 const suite=f.store.artifact(f.session.id,'verification commands',JSON.stringify([command]));
 const foreign=f.store.createSession(f.provider.identity);
 const hidden=f.store.artifact(foreign.id,'verification commands','private foreign suite');
 for(let i=0;i<120;i++)f.store.artifact(f.session.id,'noise '+i,'unrelated output '+i);
 const body=f.store.artifact(f.session.id,'observations','BODY_TARGET_529');
 assert.ok(!f.store.artifactIndex(f.session.id,8).some(a=>a.id===suite.id));
 const found=f.store.search(f.session.id,'"VERIFICATION COMMANDS"');
 assert.equal(found[0]?.id,suite.id);assert.equal(found[0]?.excerpt,JSON.stringify([command]));
 assert.ok(!found.some(a=>a.id===hidden.id));
 assert.equal(f.store.search(f.session.id,'BODY_TARGET_529')[0]?.id,body.id);
 const read=JSON.parse((await f.harness.tools.execute('artifact_read',{id:suite.id,offset:0,limit:16000})).full).data;
 assert.equal(read.checksRef,suite.id);assert.equal(read.text,JSON.stringify([command]));
 const other=JSON.parse((await f.harness.tools.execute('artifact_read',{id:body.id,offset:0,limit:16000})).full).data;
 assert.equal(other.checksRef,undefined);
 const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'result.txt',expected_hash:null,content:'ok',edits:null}],checks:found[0]!.id});
 assert.equal(JSON.parse(result.full).data.verification,'passed');
 assert.equal(JSON.parse(result.full).data.checks.length,1);
});
