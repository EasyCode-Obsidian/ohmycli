import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';

test('automatic archive search avoids duplicate suite preload until complete source is lost',async t=>{
 const f=fixture([reply('Search complete')]);t.after(()=>f.close());const h=f.harness;
 const suite=f.store.artifact(f.session.id,'verification commands',JSON.stringify([{executable:'node',args:['-e','throw Error("must not execute")'],cwd:'.',timeout_ms:10000}]));
 await h.run('Search the archive for "verification commands".');
 const source=f.session.frame.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness archive search evidence.'));
 assert.ok(source?.kind==='notice');
 const original=source.text,offset=original.indexOf(String.fromCharCode(10))+1;
 const notices=()=>{
  h.context.primeVerification(suite.id);
  return h.context.prepare(f.session,h.tools.definitions(),false).request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence.'));
 };
 assert.equal(notices().length,0);
 const full=JSON.parse(original.slice(offset));
 for(const patch of [{complete:false},{text:'partial bytes'},{id:'artifact_missing'}]){
  f.session.frame.items=[{kind:'notice',text:original.slice(0,offset)+JSON.stringify({...full,data:[{...full.data[0],...patch}]})}];
  assert.equal(notices().length,1);
 }
 f.session.frame.items=[{kind:'notice',text:original}];
 h.context.checkpoint(f.session,'remove archive notice',false);
 const restored=notices();assert.equal(restored.length,1);
 assert.ok(restored[0]?.kind==='notice');
 assert.equal(JSON.parse(restored[0].text.slice(restored[0].text.indexOf(String.fromCharCode(10))+1)).text,suite.text);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
});

test('complete memory search suite avoids duplicate preload, but partial or lost evidence is restored',async t=>{
 const f=fixture();t.after(()=>f.close());const h=f.harness;
 h.context.prepare(f.session,h.tools.definitions());
 const text=JSON.stringify([{executable:'node',args:['-e','throw Error("must not run during preload")'],cwd:'.',timeout_ms:10000}]);
 const suite=f.store.artifact(f.session.id,'verification commands',text);
 const args={query:'"verification commands"',limit:1};
 const search=JSON.parse((await h.tools.execute('memory_search',args)).inline);
 assert.equal(search.data[0].complete,true);assert.equal(search.data[0].text,text);
 const prepare=(view:unknown)=>{
  f.session.frame.items=[];
  h.context.append(f.session,{kind:'assistant',reply:reply('',[call('search-suite','memory_search',args)])});
  h.context.append(f.session,{kind:'tool',callId:'search-suite',text:JSON.stringify(view)});
  h.context.primeVerification(suite.id);
  return h.context.prepare(f.session,h.tools.definitions()).request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence'));
 };
 assert.equal(prepare(search).length,0);
 for(const patch of [{complete:false},{text:'wrong bytes'},{id:'artifact_wrong'},{type:'memory'},{label:'unrelated'}]){
  assert.equal(prepare({...search,data:[{...search.data[0],...patch}]}).length,1);
 }
 assert.equal(prepare({...search,truncated:true}).length,1);
 assert.equal(prepare({...search,archived:true}).length,1);
 prepare(search);
 h.context.append(f.session,{kind:'assistant',reply:reply('',[call('large-old','file_read',{})])});
 h.context.append(f.session,{kind:'tool',callId:'large-old',text:JSON.stringify({ok:true,artifactId:'large-archive',data:{content:Array.from({length:3000},(_,i)=>'distinct'+i).join(' ')}})});
 for(let i=0;i<4;i++)h.context.append(f.session,{kind:'assistant',reply:reply('continuation '+i)});
 h.context.primeVerification(suite.id);
 const windowed=h.context.prepare(f.session,h.tools.definitions()).request;
 // A tiny search receipt can stay visible while larger old output is archived.
 // If it stays, no preload is needed; a missing source must be restored.
 const source=windowed.items.find(i=>i.kind==='tool'&&i.callId==='search-suite');
 assert.ok(source?.kind==='tool');
 const full=JSON.parse(source.text).data?.[0]?.text===text;
 assert.equal(windowed.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence')),!full);
 h.context.checkpoint(f.session,'discard search source',false);
 h.context.primeVerification(suite.id);
 const restored=h.context.prepare(f.session,h.tools.definitions()).request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness verification evidence'));
 assert.ok(restored?.kind==='notice');assert.equal(JSON.parse(restored.text.slice(restored.text.indexOf('\n')+1)).text,text);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
});
