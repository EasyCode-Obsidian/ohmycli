import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {windowToolHistory} from '../src/history-window.js';

test('preload reuses complete reads, protects them from windowing, and rejects changed bytes',async t=>{
 const f=fixture([],{inlineToolTokens:5000});t.after(()=>f.close());
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const text='retain contract and correction\n'.repeat(150);
 const file=f.harness.workspace.write('rules.txt',text,null);
 const args={path:'rules.txt',start_line:null,end_line:null,offset:null,limit:null};
 const read=await f.harness.tools.execute('file_read',args);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('source','file_read',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'source',text:read.inline});
 const preload=()=>{
  f.harness.context.primeFiles('Inspect rules.txt');
  const r=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const n=r.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'))!;
  if(n.kind!=='notice')throw new Error('missing notice');
  return JSON.parse(n.text.slice(n.text.indexOf('\n')+1))[0];
 };
 const reused=preload();assert.equal(reused.content,undefined);assert.equal(reused.contentFrom.callId,'source');
 assert.equal(reused.contentFrom.artifactId,read.artifactId);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,reused.contentFrom.artifactId).text).data.content,text);
 for(let i=0;i<6;i++){
  f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('padding'+i,'command_run',{})])});
  f.harness.context.append(f.session,{kind:'tool',callId:'padding'+i,text:JSON.stringify({ok:true,artifactId:'padding'+i,data:{stdout:'large output '.repeat(2000)}})});
 }
 const windowed=windowToolHistory(f.session.frame.items,f.harness.tokens,1);
 assert.ok(windowed.savedTokens>0);
 assert.equal(windowed.items.find(i=>i.kind==='tool'&&i.callId==='source'),f.session.frame.items.find(i=>i.kind==='tool'&&i.callId==='source'));
 f.harness.workspace.write('rules.txt',text+'correction',file.hash);
 assert.equal(preload().content,text+'correction');
});

test('checkpoint drops preload reference when its source read is outside retained turn',async t=>{
 const f=fixture([],{inlineToolTokens:5000});t.after(()=>f.close());
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 f.harness.workspace.write('rules.txt','complete evidence\n'.repeat(150),null);
 const args={path:'rules.txt',start_line:null,end_line:null,offset:null,limit:null};
 const read=await f.harness.tools.execute('file_read',args);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('source','file_read',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'source',text:read.inline});
 f.harness.context.append(f.session,{kind:'user',text:'Inspect rules.txt'});
 f.harness.context.primeFiles('Inspect rules.txt');f.harness.context.prepare(f.session,f.harness.tools.definitions());
 f.harness.context.checkpoint(f.session,'retain no orphan reference',true);
 assert.equal(f.session.frame.items.length,0);
});
