import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {createRequire} from 'node:module';
import {join} from 'node:path';

test('CommonJS JSON dependency uses current bytes, rules and existing one-hop evidence budget',t=>{
 const f=fixture();t.after(()=>f.close());
 const w=f.harness.workspace;
 w.mkdir('config',true);
 w.write('entry.cjs','const options = require("./config");\nmodule.exports = options;\n',null);
 w.write('config/index.json','{"numeric":false,"label":"中文😀"}\n',null);
 w.write('config/AGENTS.md','Preserve the label field.',null);
 assert.equal(createRequire(join(f.root,'entry.cjs')).resolve('./config'),join(f.root,'config/index.json'));
 const preload=()=>{
  f.harness.context.primeFiles('Inspect entry.cjs');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice?.kind==='notice');
  const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.ok(entries.reduce((sum:number,e:unknown)=>sum+f.harness.tokens.count(e),0)<=1600);
  return entries.find((e:{path:string})=>e.path==='config/index.json');
 };
 const first=preload();assert.ok(first);
 assert.equal(first.content,w.read('config/index.json').text);assert.equal(first.complete,true);
 assert.equal(first.dependencyOf,'entry.cjs');
 assert.ok(f.session.guidance.some(g=>g.path==='config/AGENTS.md'&&g.text.includes('Preserve')));
 const updated='{"numeric":true,"label":"中文😀"}\n';
 w.write('config/index.json',updated,w.read('config/index.json').hash);
 const next=preload();assert.equal(next.content,updated);assert.notEqual(next.hash,first.hash);
});
