import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('multiline awaited imports keep exact bounded one-hop evidence',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.write('entry.mjs',[
  'await import(', ' "./ignored" + ".mjs"', ');',
  '// await import("./comment.mjs");',
  'await import(', ' "./secrets.mjs"', ');',
  'await import(', ' "./first%20module.mjs?q=1#x"', '); // startup',
  'const {value: renamed} = await import(', ' "./second.mjs"', ');',
  'await import("./third.mjs");',
  'await import(', ' "./fourth.mjs"', ');',
  'await import("./fifth.mjs");',
 ].join(String.fromCharCode(13,10)),null);
 for(const name of ['ignored','comment','secrets','first module','second','third','fourth','fifth','deep'])w.write(name+'.mjs','await import("./deep.mjs");'+String.fromCharCode(10)+'export const value=1;',null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
 assert.deepEqual(entries.map((e:{path:string})=>e.path),['entry.mjs','first module.mjs','second.mjs','third.mjs','fourth.mjs']);
 for(const e of entries){const file=w.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);if(e.path!=='entry.mjs')assert.equal(e.dependencyOf,'entry.mjs');}
 assert.ok(entries.reduce((n:number,e:unknown)=>n+f.harness.tokens.count(e),0)<=1600);
});
