import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('CommonJS directory preloads follow package main and index resolution without executing modules',t=>{
 const f=fixture();t.after(()=>f.close());const ws=f.harness.workspace;
 for(const dir of ['plain','package','package/lib','shadow','json','sensitive'])ws.mkdir(dir,true);
 ws.write('entry.cjs',['require("./plain/");','require("./package");','require("./shadow");','require("./json");','require("./sensitive");','require("./absent");'].join('\n'),null);
 const body='throw new Error("Preloading must not execute modules");';
 ws.write('plain/index','throw new Error("Extensionless index must not shadow index.js");',null);
 for(const path of ['plain/index.js','package/lib/start.cjs','package/index.js','shadow.js','shadow/index.js','json/index.js','sensitive/secrets.js'])ws.write(path,body,null);
 ws.write('package/package.json','{"main":"./lib/start.cjs"}',null);
 ws.write('json.json','{}',null);
 ws.write('sensitive/package.json','{"main":"./secrets.js"}',null);
 f.harness.context.primeFiles('Inspect entry.cjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['entry.cjs','plain/index.js','package/lib/start.cjs','shadow.js','json.json']);
 for(const e of entries.slice(1)){const file=ws.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);assert.equal(e.dependencyOf,'entry.cjs');}
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});

test('directory preload sees changed main and falls back only when Node would',t=>{
 const f=fixture();t.after(()=>f.close());const ws=f.harness.workspace;
 ws.mkdir('pkg',true);ws.mkdir('pkg/nested',true);
 ws.write('entry.cjs','require("./pkg");',null);
 for(const file of ['a.js','b.js','index.js','nested/index.js'])ws.write('pkg/'+file,'module.exports=1;',null);
 ws.write('pkg/package.json',JSON.stringify({main:'a.js'}),null);
 const inspect=()=>{
  f.harness.context.primeFiles('Inspect entry.cjs');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  return JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1)).filter((e:any)=>e.dependencyOf).map((e:any)=>e.path);
 };
 const main=(value:string)=>ws.write('pkg/package.json',JSON.stringify({main:value}),ws.read('pkg/package.json').hash);
 assert.deepEqual(inspect(),['pkg/a.js']);main('b.js');assert.deepEqual(inspect(),['pkg/b.js']);
 main('nested');assert.deepEqual(inspect(),['pkg/nested/index.js']);
 ws.write('pkg/nested.js','module.exports=2;',null);
 main('nested/');assert.deepEqual(inspect(),['pkg/nested.js']);
 main('./nested/');assert.deepEqual(inspect(),['pkg/nested.js']);
 main('missing');assert.deepEqual(inspect(),['pkg/index.js']);
 ws.write('pkg/package.json','{invalid',ws.read('pkg/package.json').hash);assert.deepEqual(inspect(),[]);
});
