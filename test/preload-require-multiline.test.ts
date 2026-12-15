import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('multiline literal require preloads exact one-hop dependencies in source order',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 const nl=String.fromCharCode(13,10);
 w.write('entry.cjs',[
  'const ignored = require(variable);',
  'require(', '  "./secrets.js"', ');',
  'require(', '  "./startup.js"', '); // launch',
  'const {run: execute} = require(', ' "./runner.js"', ');',
  'module.exports = require(', ' "./public.js"', ');',
  'const fourth = require(', ' "./fourth.js"', ');',
  'require(', ' "./fifth.js"', ');',
 ].join(nl),null);
 for(const name of ['secrets','startup','runner','public','fourth','fifth'])w.write(name+'.js','require("./deep.js");'+nl+'module.exports={run:1};',null);
 w.write('deep.js','module.exports=1;',null);
 f.harness.context.primeFiles('Inspect entry.cjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['entry.cjs','startup.js','runner.js','public.js','fourth.js']);
 for(const e of entries){const file=w.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);if(e.path!=='entry.cjs')assert.equal(e.dependencyOf,'entry.cjs');}
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
