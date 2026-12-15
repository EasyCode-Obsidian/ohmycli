import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';

for(const mode of ['phase','hard-cap'] as const)test(mode+' checkpoint cannot discard the visible suite that replaced a pending preload',async t=>{
 const f=fixture([],{workingSetTokens:1600,phaseCheckpointTokens:mode==='phase'?4000:12000,...(mode==='hard-cap'?{maxContextTokens:12000}:{})});t.after(()=>f.close());
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const text=JSON.stringify([{executable:'node',args:['-e','throw Error("preload must not execute")'],cwd:'.',timeout_ms:10000}]);
 const suite=f.store.artifact(f.session.id,'verification commands',text);
 const args={id:suite.id,offset:0,limit:16000};
 const read=await f.harness.tools.execute('artifact_read',args);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('old-suite','artifact_read',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'old-suite',text:read.inline});
 f.harness.context.append(f.session,{kind:'assistant',reply:reply(Array.from({length:7000},(_,i)=>'historical'+i).join(' '))});
 f.harness.context.append(f.session,{kind:'user',text:'Review and run '+suite.id});
 f.session.state.handoff='Review the named suite and rerun it; do not reuse previous success.';
 f.session.frame.phaseCheckpointHint=mode==='phase';
 const epoch=f.session.frame.epoch;
 f.harness.context.primeVerification(suite.id);
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 assert.ok(f.session.frame.epoch>epoch,'fixture must trigger an actual checkpoint');
 assert.ok(!request.items.some(i=>i.kind==='tool'&&i.callId==='old-suite'));
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence'));
 assert.ok(notice?.kind==='notice','suite must remain available after the source disappears');
 const entry=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
 assert.equal(entry.text,text);assert.equal(entry.hash,suite.hash);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
});

test('visible complete artifact reads avoid duplicate suite preloads but pages and archived receipts do not',async t=>{
 const f=fixture();t.after(()=>f.close());
 const text=JSON.stringify([{executable:'node',args:['-e','console.log("'+ 'verification value '.repeat(100)+'")'],cwd:'.',timeout_ms:10000}]);
 const suite=f.store.artifact(f.session.id,'verification commands',text);
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const args={id:suite.id,offset:0,limit:16000};
 const read=await f.harness.tools.execute('artifact_read',args);
 const complete=JSON.parse(read.inline);assert.equal(complete.data.nextOffset,null);
 const apply=(view:unknown)=>{
  f.session.frame.items=[];
  f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('read-suite','artifact_read',args)])});
  f.harness.context.append(f.session,{kind:'tool',callId:'read-suite',text:JSON.stringify(view)});
  f.harness.context.primeVerification('Review '+suite.id);
  return f.harness.context.prepare(f.session,f.harness.tools.definitions()).request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence'));
 };
 assert.equal(apply(complete).length,0,'complete visible bytes already supply the suite');
 assert.equal(apply({...complete,data:{...complete.data,text:text.slice(0,60),nextOffset:60}}).length,1);
 assert.equal(apply({...complete,archived:true,data:{id:suite.id,hash:suite.hash,nextOffset:null}}).length,1);
 assert.equal(apply({...complete,data:{...complete.data,text:'wrong bytes'}}).length,1);
 // Old complete evidence can be archived by the very prepare that handles the
 // new request. Check visibility after that window, not before it.
 apply(complete);
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('large-old','file_read',{})])});
 f.harness.context.append(f.session,{kind:'tool',callId:'large-old',text:JSON.stringify({ok:true,artifactId:'large-archive',data:{content:Array.from({length:3000},(_,i)=>'unique'+i).join(' ')}})});
 for(let i=0;i<4;i++)f.harness.context.append(f.session,{kind:'assistant',reply:reply('continuation '+i)});
 const before=f.harness.context.prepare(f.session,f.harness.tools.definitions());
 assert.ok(before.estimatedTokens>8000);
 assert.ok(before.request.items.some(item=>item.kind==='tool'&&item.callId==='read-suite'&&!JSON.parse(item.text).archived));
 f.config.compressionThreshold=8000;
 f.harness.context.primeVerification(suite.id);
 const windowed=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const oldRead=windowed.items.find(i=>i.kind==='tool'&&i.callId==='read-suite');
 assert.ok(oldRead?.kind==='tool'&&JSON.parse(oldRead.text).archived);
 assert.ok(windowed.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence')));
 f.session.frame.items=[];
 f.harness.context.primeVerification(suite.id);
 assert.ok(f.harness.context.prepare(f.session,f.harness.tools.definitions()).request.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence')));
});

test('explicit verification evidence supplies complete same-session commands once without executing them',t=>{
 const f=fixture();t.after(()=>f.close());
 const text=JSON.stringify([{executable:'node',args:['-e','throw new Error("must not execute during preload")'],cwd:'.',timeout_ms:10000}]);
 const suite=f.store.artifact(f.session.id,'verification commands',text);
 const preload=()=>{
  f.harness.context.primeVerification('Review '+suite.id);
  return f.harness.context.prepare(f.session,f.harness.tools.definitions()).request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence'));
 };
 const notices=preload();assert.equal(notices.length,1);
 const notice=notices[0]!;assert.ok(notice.kind==='notice');
 assert.ok(f.harness.tokens.count(notice.text)<=1600);
 const entry=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.equal(entry.text,text);assert.equal(entry.hash,suite.hash);assert.equal(entry.complete,true);assert.equal(entry.checksRef,suite.id);
 assert.equal(preload().length,1);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
});

test('verification preload skips foreign, non-suite and oversized artifacts, with opt-out',t=>{
 const f=fixture();t.after(()=>f.close());
 const other=f.store.createSession(f.provider.identity);
 const ids=[f.store.artifact(other.id,'verification commands','[]').id,f.store.artifact(f.session.id,'unrelated','data').id,
  f.store.artifact(f.session.id,'verification commands','unique value '.repeat(1000)).id,
  f.store.artifact(f.session.id,'verification commands','unique value '.repeat(4000)).id];
 for(const id of ids){
  f.harness.context.primeVerification(id);
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  assert.ok(!request.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence')));
 }
 const off=fixture([],{preloadFiles:false});t.after(()=>off.close());
 const suite=off.store.artifact(off.session.id,'verification commands','[]');
 off.harness.context.primeVerification(suite.id);
 assert.ok(!off.harness.context.prepare(off.session,off.harness.tools.definitions()).request.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence')));
});
