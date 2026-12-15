import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('automatic search source is reused only while visible and unchanged',async t=>{
 const f=fixture([reply('Located')]);t.after(()=>f.close());
 const text='export const Shipping = 419;\n'+Array.from({length:45},(_,i)=>'// contract '+i+' stays unchanged\n').join('');
 f.harness.workspace.mkdir('main',true);f.harness.workspace.write('main/rates.mjs',text,null);
 await f.harness.run('在 main/ 中搜索 Shipping。');
 const preload=()=>{
  f.harness.context.primeFiles('Inspect main/rates.mjs');
  const r=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const n=r.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(n&&n.kind==='notice');return JSON.parse(n.text.slice(n.text.indexOf('\n')+1))[0];
 };
 const reused=preload();assert.equal(reused.content,undefined);assert.equal(reused.unchanged,true);
 assert.equal(reused.contentFrom.callId,undefined);
 const original=JSON.parse(f.store.getArtifact(f.session.id,reused.contentFrom.artifactId).text);
 assert.equal(original.data.source.content,text);
 f.harness.workspace.write('main/rates.mjs',text+'// corrected\n',f.harness.workspace.fileHash('main/rates.mjs'));
 assert.equal(preload().content,text+'// corrected\n');
});

test('checkpoint keeps automatic search references only with their visible source',async t=>{
 for(const sameTurn of [true,false]){
  const f=fixture([reply('Located')]);t.after(()=>f.close());
  f.harness.workspace.mkdir('main',true);
  f.harness.workspace.write('main/rates.mjs','export const Shipping = 419;\n'+'// contract remains\n'.repeat(80),null);
  await f.harness.run('在 main/ 中搜索 Shipping。');
  if(!sameTurn)f.harness.context.append(f.session,{kind:'user',text:'Inspect main/rates.mjs'});
  f.harness.context.primeFiles('Inspect main/rates.mjs');f.harness.context.prepare(f.session,f.harness.tools.definitions());
  assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.includes('contentFrom')));
  f.harness.context.checkpoint(f.session,'no orphan automatic search reference',true);
  if(!sameTurn)assert.equal(f.session.frame.items.length,0);
  else {
   assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')));
   assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.includes('contentFrom')));
  }
 }
});
