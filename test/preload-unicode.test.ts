import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('explicit Unicode paths preload exact current bytes and scoped guidance',t=>{
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.mkdir('源码',true);
 f.harness.workspace.write('源码/AGENTS.md','Preserve the exported amount function.',null);
 const paths=['源码/金额.mjs','源码/café.mjs','源码/cafe\u0301.mjs'];
 const hashes=paths.map((path,i)=>f.harness.workspace.write(path,'export const amount = '+i+';',null).hash);
 f.harness.workspace.write('secret.txt','HIDDEN',null);
 f.harness.context.primeFiles('Inspect '+paths.join(' ')+' ./源码/金额.mjs 源码\\金额.mjs https://example.com/源码/远程.mjs ../越界.mjs secret.txt');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),paths);
 for(const [i,e] of entries.entries()){
  assert.equal(e.hash,hashes[i]);assert.equal(e.complete,true);
  assert.equal(e.content,'export const amount = '+i+';');
  assert.equal(f.store.getArtifact(f.session.id,e.artifactId).text,e.content);
 }
 assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Preserve the exported amount function.')));
});
