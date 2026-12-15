import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';

test('file_read reuses automatic search source but preserves archive and fresh bytes',async t=>{
 const f=fixture([reply('Found')]);t.after(()=>f.close());
 const text='export const Shipping = 419;\n'+Array.from({length:45},(_,i)=>'// contract '+i+' stays unchanged\n').join('');
 f.harness.workspace.mkdir('main',true);f.harness.workspace.write('main/rates.mjs',text,null);
 await f.harness.run('在 main/ 中搜索 Shipping。');
 const args={path:'main/rates.mjs',start_line:null,end_line:null,offset:null,limit:null};
 const result=await f.harness.tools.execute('file_read',args),data=JSON.parse(result.inline).data;
 assert.equal(data.unchanged,true);assert.equal(data.content,undefined);assert.equal(data.contentFrom.callId,undefined);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,data.contentFrom.artifactId).text).data.source.content,text);
 assert.equal(JSON.parse(result.full).data.content,text);
 assert.equal(JSON.parse((await f.harness.tools.execute('file_read',{...args,start_line:2,end_line:4})).inline).data.unchanged,undefined);
 const notices=f.session.frame.items;f.session.frame.items=[];
 assert.equal(JSON.parse((await f.harness.tools.execute('file_read',args)).inline).data.content,text);
 f.session.frame.items=notices;
 f.harness.workspace.write('main/rates.mjs',text+'// external correction\n',f.harness.workspace.fileHash('main/rates.mjs'));
 assert.equal(JSON.parse((await f.harness.tools.execute('file_read',args)).inline).data.content,text+'// external correction\n');
});

test('checkpoint never retains a read reference after dropping its automatic search source',async t=>{
 for(const sameTurn of [true,false]){
  const f=fixture([reply('Found')]);t.after(()=>f.close());
  f.harness.workspace.mkdir('main',true);f.harness.workspace.write('main/rates.mjs','export const Shipping = 419;\n'+'// retained contract\n'.repeat(80),null);
  await f.harness.run('在 main/ 中搜索 Shipping。');
  if(!sameTurn)f.harness.context.append(f.session,{kind:'user',text:'Inspect current implementation'});
  const args={path:'main/rates.mjs',start_line:null,end_line:null,offset:null,limit:null};
  const result=await f.harness.tools.execute('file_read',args);
  assert.equal(JSON.parse(result.inline).data.unchanged,true);
  f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('read','file_read',args)])});
  f.harness.context.append(f.session,{kind:'tool',callId:'read',text:result.inline});
  f.harness.context.checkpoint(f.session,'preserve automatic source dependency',true);
  if(!sameTurn)assert.equal(f.session.frame.items.length,0);
  else assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')));
 }
});
