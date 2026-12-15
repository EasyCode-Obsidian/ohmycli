import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('CommonJS export assignments preload literal one-hop dependencies in source order',t=>{
 const f=fixture();t.after(()=>f.close());
 const ws=f.harness.workspace;ws.mkdir('src',true);
 ws.write('src/index.cjs',[
  '// module.exports = require("./comment.cjs");',
  'module.exports = require(name);',
  'exports.secret = require("./secrets.cjs");',
  'exports.computed = require("./dynamic" + suffix);',
  '  module.exports = require("./main"); // exported implementation',
  'exports.helper = require("./helper.cjs");',
  'module.exports.extra = require("./extra.cjs");',
  'const fourth = require("./fourth.cjs");',
  'exports.fifth = require("./fifth.cjs");',
 ].join(String.fromCharCode(10)),null);
 for(const name of ['main.js','helper.cjs','extra.cjs','fourth.cjs','fifth.cjs','comment.cjs','secrets.cjs','dynamic.cjs'])
  ws.write('src/'+name,'module.exports = require("./deep.cjs");',null);
 ws.write('src/deep.cjs','module.exports=42;',null);
 f.harness.context.primeFiles('Inspect src/index.cjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
 assert.deepEqual(entries.map((e:any)=>e.path),['src/index.cjs','src/main.js','src/helper.cjs','src/extra.cjs','src/fourth.cjs']);
 for(const e of entries){const file=ws.read(e.path);assert.equal(e.content,file.text);assert.equal(e.hash,file.hash);assert.equal(e.complete,true);if(e.path!=='src/index.cjs')assert.equal(e.dependencyOf,'src/index.cjs');}
 assert.ok(entries.reduce((n:number,e:any)=>n+f.harness.tokens.count(e),0)<=1600);
});
