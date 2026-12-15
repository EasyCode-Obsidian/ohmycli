import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

const args=(path:string)=>({path,start_line:null,end_line:null,offset:null,limit:20000});
test('concurrent reads commit complete evidence and failed result archival rolls back working references',async t=>{
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.write('a.txt','first content',null);f.harness.workspace.write('b.txt','second content',null);
 const outputs=await Promise.all(['a.txt','b.txt'].map(path=>f.harness.tools.execute('file_read',args(path))));
 for(const output of outputs){
  assert.equal(output.ok,true);const full=JSON.parse(output.full);
  assert.equal(f.store.getArtifact(f.session.id,output.artifactId).text,output.full);
  assert.equal(f.store.getArtifact(f.session.id,full.data.artifactId).text,full.data.content);
 }
 assert.equal(f.store.getSession(f.session.id).working.length,2);
 const working=structuredClone(f.session.working),count=Number(f.store.db.prepare('SELECT count(*) AS n FROM artifacts').get()!.n);
 const artifact=f.store.artifact.bind(f.store);let fail=true;
 f.store.artifact=(id,label,text)=>{if(label==='file_read result'&&fail){fail=false;throw new Error('injected result storage failure');}return artifact(id,label,text);};
 const failed=await f.harness.tools.execute('file_read',args('a.txt'));
 assert.equal(failed.ok,false);assert.match(failed.full,/injected result storage failure/);
 assert.deepEqual(f.session.working,working);assert.deepEqual(f.store.getSession(f.session.id).working,working);
 assert.equal(Number(f.store.db.prepare('SELECT count(*) AS n FROM artifacts').get()!.n),count+1);
 const retry=await f.harness.tools.execute('file_read',args('a.txt'));assert.equal(retry.ok,true);
});
