import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
const nl=String.fromCharCode(10);
const text='export const Shipping = 419;'+nl+Array.from({length:45},(_,i)=>'// contract '+i+' stays unchanged').join(nl);
const args={path:'main/rates.mjs',query:'Shipping',case_sensitive:true,offset:0,limit:50};
test('file search reuses complete visible preload but freshly searches and archives source',async t=>{
 const f=fixture([reply('Found')]);t.after(()=>f.close());const h=f.harness;
 h.workspace.mkdir('main',true);h.workspace.write(args.path,text,null);
 await h.run('Search main/rates.mjs for Shipping.');
 const notice=f.session.frame.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));
 assert.ok(notice?.kind==='notice');const result=JSON.parse(notice.text.slice(notice.text.indexOf(nl)+1));
 assert.equal(result.data.source.unchanged,true);assert.equal(result.data.source.content,undefined);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,result.artifactId).text).data.source.content,text);
 assert.equal(f.store.getArtifact(f.session.id,result.data.source.contentFrom.artifactId).text,text);
 h.workspace.write(args.path,text+nl+'// Shipping external correction',h.workspace.fileHash(args.path));
 const fresh=JSON.parse((await h.tools.execute('file_search',args)).inline);
 assert.equal(fresh.data.total,2);assert.equal(fresh.data.source.content,text+nl+'// Shipping external correction');
});
test('checkpoint retains preload references only together with their complete source',async t=>{
 for(const sameTurn of [true,false]){
  const f=fixture([reply('Read')]);t.after(()=>f.close());const h=f.harness;
  h.workspace.mkdir('main',true);h.workspace.write(args.path,text,null);await h.run('Inspect main/rates.mjs.');
  if(!sameTurn)h.context.append(f.session,{kind:'user',text:'Search again'});
  const result=await h.tools.execute('file_search',args);assert.equal(JSON.parse(result.inline).data.source.unchanged,true);
  h.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',args)])});
  h.context.append(f.session,{kind:'tool',callId:'search',text:result.inline});
  h.context.checkpoint(f.session,'keep source references resolvable',true);
  if(sameTurn)assert.ok(f.session.frame.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence')));
  else assert.equal(f.session.frame.items.length,0);
 }
});
