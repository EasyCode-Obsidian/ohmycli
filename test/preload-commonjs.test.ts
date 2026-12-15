import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {createRequire} from 'node:module';
import {join} from 'node:path';

test('extensionless require preloads a regular .js before a same-name directory, but after an exact file',t=>{
 const f=fixture();t.after(()=>f.close());
 const ws=f.harness.workspace,nl=String.fromCharCode(10);
 ws.mkdir('src',true);ws.mkdir('src/folder',true);
 const source=[
  'require("./exact");',
  'require("./folder");',
  'require("./trailing/");',
  'require("./onlycjs");',
  'require("./onlyts");',
  'require("./onlyjson");',
  'require("./secrets");',
  'import "./esm";',
  'const {run} = require("./main");',
  'require("./启动");',
 ].join(nl);
 ws.write('src/index.cjs',source,null);
 for(const path of ['exact','exact.js','folder.js','folder/index.js','trailing.js','onlycjs.cjs','onlyts.ts','secrets.js','esm.js','main.js','启动.js'])
  ws.write('src/'+path,'module.exports={run:1};',null);
 for(const path of ['main.json','onlyjson.json'])ws.write('src/'+path,'{}',null);
 const resolve=createRequire(join(f.root,'src/index.cjs')).resolve;
 assert.equal(resolve('./main'),join(f.root,'src/main.js'));
 assert.equal(resolve('./exact'),join(f.root,'src/exact'));
 assert.equal(resolve('./folder'),join(f.root,'src/folder.js'));
 f.harness.context.primeFiles('Inspect src/index.cjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(nl)+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['src/index.cjs','src/folder.js','src/onlyjson.json','src/main.js','src/启动.js']);
 for(const e of entries.slice(1)){
  const file=ws.read(e.path);
  assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);
  assert.equal(e.complete,true);assert.equal(e.dependencyOf,'src/index.cjs');
 }
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});

test('literal CommonJS dependencies preload in source order within one-hop limits',t=>{
 const f=fixture();t.after(()=>f.close());
 const nl=String.fromCharCode(10);
 f.harness.workspace.mkdir('src',true);
 f.harness.workspace.write('src/index.cjs',[
  '// require("./comment.cjs");',
  'const dynamic = require(moduleName);',
  'const secret = require("./secrets.cjs");',
  'const builtin = require("node:fs");',
  'require("./启动.cjs");',
  'const {run: execute} = require("./runner.cjs");',
  'let helper = require("./helper.cjs");',
  'var fourth = require("./fourth.cjs");',
  'require("./fifth.cjs");',
 ].join(String.fromCharCode(13)+nl),null);
 for(const name of ['comment','secrets','启动','runner','helper','fourth','fifth'])
  f.harness.workspace.write('src/'+name+'.cjs','require("./deep.cjs");',null);
 f.harness.workspace.write('src/deep.cjs','module.exports=1;',null);
 f.harness.context.primeFiles('Inspect src/index.cjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(nl)+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['src/index.cjs','src/启动.cjs','src/runner.cjs','src/helper.cjs','src/fourth.cjs']);
 for(const e of entries){
  const file=f.harness.workspace.read(e.path);
  assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);
  if(e.path!=='src/index.cjs')assert.equal(e.dependencyOf,'src/index.cjs');
 }
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
