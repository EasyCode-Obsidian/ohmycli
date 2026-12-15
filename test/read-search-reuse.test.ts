import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {windowToolHistory} from '../src/history-window.js';
import {toolOutput} from '../src/tool-output.js';
import {TokenCounter} from '../src/tokens.js';

test('explicit read reuses complete visible search source, while changed bytes are returned',async t=>{
 const f=fixture();t.after(()=>f.close());const h=f.harness,w=h.workspace;
 h.context.prepare(f.session,h.tools.definitions());
 const original='export const needle = 1;'+String.fromCharCode(10)+'// evidence '.repeat(180);
 w.write('main.mjs',original,null);
 const args={path:'.',query:'needle',case_sensitive:true,offset:0,limit:20};
 const search=await h.tools.execute('file_search',args);
 assert.equal(JSON.parse(search.inline).data.source.content,original);
 h.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',args)])});
 h.context.append(f.session,{kind:'tool',callId:'search',text:search.inline});
 const readArgs={path:'main.mjs',start_line:null,end_line:null,offset:null,limit:null};
 const read=await h.tools.execute('file_read',readArgs),data=JSON.parse(read.inline).data;
 assert.equal(data.content,undefined);assert.equal(data.unchanged,true);
 assert.equal(data.contentFrom.callId,'search');assert.equal(data.contentFrom.artifactId,search.artifactId);
 assert.equal(JSON.parse(read.full).data.content,original);
 assert.ok(h.tokens.count(read.inline)<h.tokens.count(read.full));
 for(let i=0;i<6;i++){
  h.context.append(f.session,{kind:'assistant',reply:reply('',[call('pad'+i,'command_run',{})])});
  h.context.append(f.session,{kind:'tool',callId:'pad'+i,text:JSON.stringify({ok:true,artifactId:'pad'+i,data:{stdout:'long output '.repeat(2000)}})});
 }
 h.context.append(f.session,{kind:'assistant',reply:reply('',[call('read','file_read',readArgs)])});
 h.context.append(f.session,{kind:'tool',callId:'read',text:read.inline});
 const windowed=windowToolHistory(f.session.frame.items,h.tokens,1);
 assert.ok(windowed.savedTokens>0);
 assert.equal(windowed.items.find(i=>i.kind==='tool'&&i.callId==='search'),f.session.frame.items.find(i=>i.kind==='tool'&&i.callId==='search'));
 w.write('main.mjs',original+'// external correction',w.fileHash('main.mjs'));
 const fresh=JSON.parse((await h.tools.execute('file_read',readArgs)).inline).data;
 assert.equal(fresh.content,original+'// external correction');assert.equal(fresh.unchanged,undefined);
});

test('read keeps bytes for absent, clipped or mismatched search evidence and partial reads',()=>{
 const tokens=new TokenCounter(),content='// evidence '.repeat(180);
 const source={path:'main.mjs',hash:'observed',content,complete:true};
 const result={ok:true,data:{path:source.path,hash:source.hash,content,startLine:1,endLine:1,totalLines:1,offset:0,nextOffset:null}};
 const previous={ok:true,artifactId:'search-artifact',data:{source}};
 for(const candidate of [
  {...previous,truncated:true}, {...previous,archived:true}, {...previous,ok:false},
  {...previous,data:{source:{...source,complete:false}}},
  {...previous,data:{source:{...source,hash:'stale'}}},
  {...previous,data:{source:{...source,content:content+'different'}}},
 ]){
  const output=toolOutput('file_read',result,'read-artifact',tokens,5000,{},[{kind:'tool',callId:'search',text:JSON.stringify(candidate)}]);
  assert.equal(JSON.parse(output).data.content,content);
 }
 assert.equal(JSON.parse(toolOutput('file_read',result,'read-artifact',tokens,5000,{},[])).data.content,content);
 const partial={...result,data:{...result.data,startLine:2,endLine:2,totalLines:2}};
 assert.equal(JSON.parse(toolOutput('file_read',partial,'read-artifact',tokens,5000,{},[{kind:'tool',callId:'search',text:JSON.stringify(previous)}])).data.content,content);
});
