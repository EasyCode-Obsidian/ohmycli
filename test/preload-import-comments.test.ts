import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('static imports with indentation and trailing line comments preload exact one-hop evidence',t=>{
 const f=fixture();t.after(()=>f.close());
 const source=[
  ' // import "./comment.mjs";',
  ' import("./dynamic.mjs"); // runtime',
  ' import "./secrets.mjs"; // excluded',
  '  import "./boot.mjs"; // startup',
  '\timport {value} from "./named.mjs"; // binding',
  ' export {value} from "./exported.mjs" // public',
  'const other = require("./common.cjs"); // compatibility',
  'import "./fifth.mjs"; // beyond four dependencies',
 ].join('\n');
 f.harness.workspace.write('entry.mjs',source,null);
 for(const name of ['comment.mjs','dynamic.mjs','secrets.mjs','boot.mjs','named.mjs','exported.mjs','common.cjs','fifth.mjs'])
  f.harness.workspace.write(name,'import "./deep.mjs";\nexport const value=1;\n',null);
 f.harness.workspace.write('deep.mjs','export const deep=1;',null);
 f.harness.context.primeFiles('Inspect entry.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['entry.mjs','boot.mjs','named.mjs','exported.mjs','common.cjs']);
 for(const e of entries){
  const file=f.harness.workspace.read(e.path);
  assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);
  if(e.path!=='entry.mjs')assert.equal(e.dependencyOf,'entry.mjs');
 }
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
