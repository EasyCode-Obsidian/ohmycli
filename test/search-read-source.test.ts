import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
const path='main/rates.mjs';
const text='export const Shipping=419;\n'+Array.from({length:45},(_,i)=>'// contract '+i+' stays unchanged').join('\n');
const search={path,query:'Shipping',case_sensitive:true,offset:0,limit:50};
const read={path,start_line:null,end_line:null,offset:null,limit:20000};

test('search optional source reuses a complete visible file read and preserves fresh coverage',async t=>{
 const f=fixture([reply('',[call('read','file_read',read)]),reply('Inspected')],{preloadFiles:false});t.after(()=>f.close());
 f.harness.workspace.mkdir('main',true);f.harness.workspace.write(path,text,null);
 await f.harness.run('Inspect the implementation.');
 const result=await f.harness.tools.execute('file_search',search),view=JSON.parse(result.inline),full=JSON.parse(result.full);
 assert.equal(view.data.source.unchanged,true);assert.equal(view.data.source.content,undefined);
 assert.equal(view.data.source.contentFrom.callId,'read');
 assert.equal(full.data.source.content,text);assert.equal(view.data.total,1);
 assert.deepEqual(view.data.matches,full.data.matches);
 f.harness.workspace.write(path,text+'\n// Shipping updated',f.harness.workspace.fileHash(path));
 const fresh=JSON.parse((await f.harness.tools.execute('file_search',search)).inline);
 assert.equal(fresh.data.total,2);assert.equal(fresh.data.source.content,text+'\n// Shipping updated');
});

test('search source read references do not outlive the complete visible read',async t=>{
 for(const sameTurn of [true,false]){
  const f=fixture([reply('',[call('read','file_read',read)]),reply('Inspected')],{preloadFiles:false});t.after(()=>f.close());
  f.harness.workspace.mkdir('main',true);f.harness.workspace.write(path,text,null);await f.harness.run('Inspect implementation.');
  if(!sameTurn)f.harness.context.append(f.session,{kind:'user',text:'Search now'});
  const result=await f.harness.tools.execute('file_search',search);
  assert.equal(JSON.parse(result.inline).data.source.unchanged,true);
  f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',search)])});
  f.harness.context.append(f.session,{kind:'tool',callId:'search',text:result.inline});
  f.harness.context.checkpoint(f.session,'Keep reference with source',true);
  assert.equal(f.session.frame.items.some(i=>i.kind==='tool'&&i.callId==='read'),sameTurn);
  if(!sameTurn)assert.equal(f.session.frame.items.length,0);
 }
 const f=fixture([reply('',[call('read','file_read',{...read,limit:40})]),reply('Partial')],{preloadFiles:false});t.after(()=>f.close());
 f.harness.workspace.mkdir('main',true);f.harness.workspace.write(path,text,null);await f.harness.run('Inspect implementation.');
 assert.equal(JSON.parse((await f.harness.tools.execute('file_search',search)).inline).data.source.content,text);
});
