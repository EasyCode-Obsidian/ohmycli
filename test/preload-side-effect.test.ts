import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('static side-effect imports share one-hop evidence and existing limits',t=>{
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.mkdir('src',true);
 const source=[
  '// import "./comment.mjs";',
  'import("./dynamic.mjs");',
  'import "node:fs";',
  'import "./secrets.mjs";',
  'import "./启动.mjs";',
  'import {value} from "./named.mjs";',
  'import "./third.mjs";',
  'import "./fourth.mjs";',
  'import "./fifth.mjs";',
 ].join('\n');
 f.harness.workspace.write('src/index.mjs',source,null);
 for(const name of ['启动','named','third','fourth','fifth','comment','dynamic','secrets'])
  f.harness.workspace.write('src/'+name+'.mjs','import "./deep.mjs";\nexport const value=1;',null);
 f.harness.workspace.write('src/deep.mjs','export const deep=1;',null);
 f.harness.context.primeFiles('Inspect src/index.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['src/index.mjs','src/启动.mjs','src/named.mjs','src/third.mjs','src/fourth.mjs']);
 for(const e of entries){
  const file=f.harness.workspace.read(e.path);
  assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);
  if(e.path!=='src/index.mjs')assert.equal(e.dependencyOf,'src/index.mjs');
 }
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
