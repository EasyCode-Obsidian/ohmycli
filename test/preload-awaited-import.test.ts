import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('literal awaited imports provide bounded one-hop file evidence without evaluating expressions',t=>{
 const f=fixture();t.after(()=>f.close());
 const source=[
  '// await import("./comment.mjs");',
  'await import(variable);',
  'await import("./computed" + ".mjs");',
  'await import("./secrets.mjs");',
  'await import("./first%20module.mjs?q=1#x");',
  'const {value: renamed} = await import("./second.mjs");',
  'let module = await import("./third.mjs");',
  'await import("./fourth.mjs");',
  'await import("./fifth.mjs");',
 ].join(String.fromCharCode(10));
 f.harness.workspace.write('entry.mjs',source,null);
 for(const name of ['comment','computed','secrets','first module','second','third','fourth','fifth','deep'])
  f.harness.workspace.write(name+'.mjs','await import("./deep.mjs");'+String.fromCharCode(10)+'export const value=1;',null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
 assert.deepEqual(entries.map((e:{path:string})=>e.path),['entry.mjs','first module.mjs','second.mjs','third.mjs','fourth.mjs']);
 for(const e of entries){const file=f.harness.workspace.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);}
 assert.ok(entries.reduce((n:number,e:unknown)=>n+f.harness.tokens.count(e),0)<=1600);
});
