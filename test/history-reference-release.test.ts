import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {windowToolHistory} from '../src/history-window.js';

test('old read and reference archive together; recent references keep their source',async t=>{
 const f=fixture([],{inlineToolTokens:10000});t.after(()=>f.close());
 const text='policy number value rule '.repeat(700);
 f.harness.workspace.write('rules.txt',text,null);
 const args={path:'rules.txt',start_line:null,end_line:null,offset:null,limit:20000};
 const read=async(id:string)=>{
  const output=await f.harness.tools.execute('file_read',args);
  f.session.frame.items.push({kind:'assistant',reply:reply('',[call(id,'file_read',args)])},{kind:'tool',callId:id,text:output.inline});
  return output;
 };
 const source=await read('source'),reference=await read('reference');
 assert.equal(JSON.parse(reference.inline).data.contentFrom.callId,'source');
 const padding=()=>{for(let i=0;i<4;i++)f.session.frame.items.push({kind:'assistant',reply:reply('next phase '+i)});};
 // This is still a recent reference, so a small budget cannot discard its source.
 assert.equal(windowToolHistory(f.session.frame.items,f.harness.tokens,1).savedTokens,0);
 padding();
 const original=[...f.session.frame.items];
 assert.equal(windowToolHistory(original,f.harness.tokens,100000).items,original,'under-budget histories stay byte-identical');
 const recent=[...original,{kind:'assistant' as const,reply:reply('',[call('recent','file_read',args)])},
  {kind:'tool' as const,callId:'recent',text:JSON.stringify({ok:true,artifactId:'recent-artifact',data:{contentFrom:{callId:'reference'}}})}];
 assert.equal(windowToolHistory(recent,f.harness.tokens,1).savedTokens,0,'recent indirect reference protects both older links');
 const windowed=windowToolHistory(original,f.harness.tokens,1);
 assert.ok(windowed.savedTokens>=2048);assert.equal(windowed.outputs,2);
 for(const item of windowed.items)if(item.kind==='tool'){const data=JSON.parse(item.text);assert.equal(data.archived,true);assert.equal(data.data.contentFrom,undefined);}
 assert.deepEqual(windowed.items.filter(i=>i.kind==='assistant'),original.filter(i=>i.kind==='assistant'));
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,source.artifactId).text).data.content,text);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,reference.artifactId).text).data.content,text);
 f.session.frame.items=windowed.items;
 const fresh=await read('fresh');assert.equal(JSON.parse(fresh.inline).data.content,text);
});
