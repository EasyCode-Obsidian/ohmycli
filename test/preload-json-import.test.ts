import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fixture} from './helpers.js';

test('native JSON import attributes preload exact dependencies with current rules and bytes',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('config',true);
 w.write('config/AGENTS.md','Keep label unchanged.',null);
 w.write('config/options.json','{"value":7,"label":"中文😀"}',null);
 w.write('entry.mjs',[
  'import options from "./config/options.json" with {',
  '  type: "json",',
  '};',
  'console.log(options.value);',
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
  return entries.find((e:{path:string})=>e.path==='config/options.json');
 };
 const first=preload();assert.ok(first);assert.equal(first.content,w.read('config/options.json').text);
 assert.equal(first.complete,true);assert.equal(first.dependencyOf,'entry.mjs');
 assert.ok(f.session.guidance.some(g=>g.path==='config/AGENTS.md'));
 w.write('config/options.json','{"value":9,"label":"中文😀"}',first.hash);
 const next=preload();assert.equal(next.content,w.read('config/options.json').text);assert.notEqual(next.hash,first.hash);
});

test('JSON hints remain literal, attribute-qualified, ordered and capped',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.write('entry.mjs',[
  '// import x from "./comment.json" with { type: "json" };',
  'const promise = import("./dynamic.json", {with:{type:"json"}});',
  'import bare from "./bare.json";',
  'import secret from "./secrets.json" with {type:"json"};',
  'import a from "./a.json" with {"type":"json"};',
  'export { default as b } from "./b.json" with { type: "json" };',
  'import * as c from "./c.json" with {type:"json"};',
  'import "./d.json" with {type:"json"}; // allowed',
  'import e from "./e.json" with {type:"json"};',
 ].join('\n'),null);
 for(const name of ['comment','dynamic','bare','secrets','a','b','c','d','e'])w.write(name+'.json','{}',null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:{path:string})=>e.path),['entry.mjs','a.json','b.json','c.json','d.json']);
});
