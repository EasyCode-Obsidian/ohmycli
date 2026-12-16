import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fixture} from './helpers.js';

test('explicit Unicode paths preload exact current bytes and scoped guidance',t=>{
 const f=fixture();t.after(()=>f.close());
 const workspace=f.harness.workspace;
 workspace.mkdir('源码',true);
 workspace.write('源码/AGENTS.md','Preserve the exported amount function.',null);
 const composed='源码/café.mjs';
 const decomposed=composed.normalize('NFD');
 const paths=['源码/金额.mjs',composed];
 const writeAmount=(path:string,index:number)=>workspace.write(path,'export const amount = '+index+';',null).hash;
 const hashes=paths.map(writeAmount);
 const aliasesComposed=existsSync(workspace.path(decomposed));
 if(aliasesComposed){
  assert.equal(workspace.read(decomposed).hash,hashes[1]);
  assert.throws(()=>writeAmount(decomposed,2),{code:'ALREADY_EXISTS'});
 }
 const thirdPath=aliasesComposed?'源码/alt-café.mjs'.normalize('NFD'):decomposed;
 hashes.push(writeAmount(thirdPath,paths.length));
 paths.push(thirdPath);
 workspace.write('secret.txt','HIDDEN',null);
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
