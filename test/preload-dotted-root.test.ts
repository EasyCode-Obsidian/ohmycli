import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('explicit root filenames with multiple dots preload once without accepting URLs or parent paths',t=>{
 const f=fixture();t.after(()=>f.close());
 const paths=['numbers.core.mjs','numbers.test.mjs','金额.规格.mjs'];
 for(const path of paths)f.harness.workspace.write(path,'export const value = 1;\n',null);
 f.harness.context.primeFiles('Fix numbers.core.mjs; inspect ./numbers.core.mjs and numbers.test.mjs. Read 金额.规格.mjs, never https://example.com/remote.spec.mjs or ../outside.spec.mjs or secret.local.json or credentials.test.json.');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),paths);
 for(const e of entries){
  assert.equal(e.complete,true);assert.equal(e.content,'export const value = 1;\n');
  assert.equal(e.hash,f.harness.workspace.read(e.path).hash);
 }
});
