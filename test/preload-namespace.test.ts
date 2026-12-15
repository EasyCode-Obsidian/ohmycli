import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('multiline namespace imports and star re-exports preload bounded one-hop evidence',t=>{
 const f=fixture();t.after(()=>f.close());const ws=f.harness.workspace;
 ws.write('entry.mjs',[
  'export *', ' from "./star.mjs";',
  'import * as', ' ns from "./namespace.mjs";',
  'export * as publicApi', ' from "./public.mjs"; // forwarding',
  '// export * from "./comment.mjs";',
  'import("./dynamic.mjs");',
  'export *', ' from "./secrets.mjs";',
  'export * from "./fourth.mjs";',
  'export * from "./fifth.mjs";',
 ].join('\n'),null);
 for(const name of ['star','namespace','public','comment','dynamic','secrets','fourth','fifth'])
  ws.write(name+'.mjs','export * from "./deep.mjs";',null);
 ws.write('deep.mjs','export const value=1;',null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['entry.mjs','star.mjs','namespace.mjs','public.mjs','fourth.mjs']);
 for(const e of entries){const file=ws.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);if(e.path!=='entry.mjs')assert.equal(e.dependencyOf,'entry.mjs');}
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
