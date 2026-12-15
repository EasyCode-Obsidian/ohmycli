import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('multiline named imports and exports preload one hop within existing limits', t => {
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.mkdir('src',true);
 const paths=['a','b','c','d','e'];
 for(const name of paths)f.harness.workspace.write('src/'+name+'.mjs','export { value } from "./deep.mjs";',null);
 f.harness.workspace.write('src/deep.mjs','export const value = 1;',null);
 f.harness.workspace.write('src/index.mjs',[
  'import {', '  value as a,', '} from "./a.mjs";',
  'export {', '  value,', '} from "./b.mjs";',
  'export type {', '  Value,', '} from "./c.mjs";',
  'import main, {', '  value as d,', '} from "./d.mjs";',
  'export { value } from "./e.mjs";',
 ].join('\n'),null);
 f.harness.context.primeFiles('Inspect src/index.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['src/index.mjs','src/a.mjs','src/b.mjs','src/c.mjs','src/d.mjs']);
 for(const e of entries)assert.equal(e.content,f.harness.workspace.read(e.path).text);
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});

test('existing compact single-line declarations remain discoverable', t => {
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.write('a.mjs','export const value = 1;',null);
 f.harness.workspace.write('index.mjs','export {value}from "./a.mjs";',null);
 f.harness.context.primeFiles('Inspect index.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 assert.ok(request.items.some(i=>i.kind==='notice'&&i.text.includes('"dependencyOf":"index.mjs"')));
});
