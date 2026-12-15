import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fixture} from './helpers.js';

test('native ESM URL imports preload decoded files once with fresh content and scoped rules', t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('lib',true);w.write('lib/AGENTS.md','Keep value numeric.',null);
 w.write('lib/value file.mjs','export const value=7;',null);
 w.write('entry.mjs',[
  'import {value} from "./lib/value%20file.mjs?version=1#part";',
  'export {value as again} from "./lib/value%20file.mjs?version=2";',
  'console.log(value);',
 ].join('\n'),null);
 const native=spawnSync(process.execPath,['entry.mjs'],{cwd:f.root,encoding:'utf8'});
 assert.equal(native.status,0,native.stderr);assert.equal(native.stdout.trim(),'7');
 const preload=()=>{
  f.harness.context.primeFiles('Inspect entry.mjs');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice?.kind==='notice');
  const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.ok(entries.reduce((n:number,e:unknown)=>n+f.harness.tokens.count(e),0)<=1600);
  assert.equal(entries.filter((e:{path:string})=>e.path==='lib/value file.mjs').length,1);
  return entries.find((e:{path:string})=>e.path==='lib/value file.mjs');
 };
 const first=preload();assert.equal(first.content,w.read('lib/value file.mjs').text);
 assert.equal(first.dependencyOf,'entry.mjs');assert.equal(first.complete,true);
 assert.ok(f.session.guidance.some(g=>g.path==='lib/AGENTS.md'));
 w.write('lib/value file.mjs','export const value=9;',first.hash);
 const changed=preload();assert.notEqual(changed.hash,first.hash);assert.equal(changed.content,'export const value=9;');
});

test('ESM URL conversion excludes invalid encoded separators and preserves CommonJS literal names',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('lib',true);w.write('lib/value.mjs','export const value=1;',null);
 w.write('literal%20name.cjs','module.exports=2;',null);
 w.write('entry.mjs',[
  'import {value} from "./lib%2fvalue.mjs";',
  'import {value as other} from "./lib%5cvalue.mjs";',
  'await import("./lib%5Cvalue.mjs");',
  'import {value as broken} from "./%ZZ.mjs";',
  'import {value as directory} from "./lib/value.mjs/";',
  'const literal = require("./literal%20name.cjs");',
 ].join('\n'),null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:{path:string})=>e.path),['entry.mjs','literal%20name.cjs']);
});
