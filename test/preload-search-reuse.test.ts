import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {windowToolHistory} from '../src/history-window.js';

test('preload reuses visible complete search source and revalidates changed bytes',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const text='export const needle = 1;\n'+Array.from({length:45},(_,i)=>'// contract '+i+' stays unchanged\n').join('');
 w.write('main.mjs',text,null);
 const args={path:'.',query:'needle',case_sensitive:true,offset:0,limit:20};
 const search=await f.harness.tools.execute('file_search',args);
 assert.equal(JSON.parse(search.inline).data.source.content,text);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'search',text:search.inline});
 const preload=()=>{
  f.harness.context.primeFiles('Inspect main.mjs');
  const r=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const n=r.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(n&&n.kind==='notice');return JSON.parse(n.text.slice(n.text.indexOf('\n')+1))[0];
 };
 const reused=preload();assert.equal(reused.content,undefined);
 assert.equal(reused.contentFrom.callId,'search');assert.equal(reused.contentFrom.artifactId,search.artifactId);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,search.artifactId).text).data.source.content,text);
 for(let i=0;i<6;i++){
  f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('pad'+i,'command_run',{})])});
  f.harness.context.append(f.session,{kind:'tool',callId:'pad'+i,text:JSON.stringify({ok:true,artifactId:'pad'+i,data:{stdout:'long output '.repeat(2000)}})});
 }
 const windowed=windowToolHistory(f.session.frame.items,f.harness.tokens,1);
 assert.ok(windowed.savedTokens>0);
 assert.equal(windowed.items.find(i=>i.kind==='tool'&&i.callId==='search'),f.session.frame.items.find(i=>i.kind==='tool'&&i.callId==='search'));
 w.write('main.mjs',text+'// external correction\n',w.fileHash('main.mjs'));
 assert.equal(preload().content,text+'// external correction\n');
});

test('checkpoint retains search references only with their visible source',async t=>{
 for(const sameTurn of [true,false]){
 const f=fixture();t.after(()=>f.close());
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 if(sameTurn)f.harness.context.append(f.session,{kind:'user',text:'Find needle then inspect its source'});
 f.harness.workspace.write('main.mjs','export const needle = 1;\n'+'// contract remains\n'.repeat(80),null);
 const args={path:'.',query:'needle',case_sensitive:true,offset:0,limit:20};
 const search=await f.harness.tools.execute('file_search',args);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'search',text:search.inline});
 if(!sameTurn)f.harness.context.append(f.session,{kind:'user',text:'Inspect main.mjs'});
 f.harness.context.primeFiles('Inspect main.mjs');f.harness.context.prepare(f.session,f.harness.tools.definitions());
 f.harness.context.checkpoint(f.session,'no orphan search reference',true);
 if(!sameTurn)assert.equal(f.session.frame.items.length,0);
 else {
  assert.ok(f.session.frame.items.some(i=>i.kind==='tool'&&i.callId==='search'));
  assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.includes('contentFrom')));
 }
 }
});
