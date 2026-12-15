import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';

test('repeated search scans new files while reusing unchanged visible automatic source',async t=>{
 const f=fixture([reply('Found')]);t.after(()=>f.close());
 const text='export const Shipping = 419;\n'+Array.from({length:45},(_,i)=>'// contract '+i+' remains\n').join('');
 const w=f.harness.workspace;w.mkdir('main',true);w.write('main/rates.mjs',text,null);
 await f.harness.run('Search main/ for Shipping.');
 const args={path:'main/',query:'Shipping',case_sensitive:true,offset:0,limit:50};
 const search=await f.harness.tools.execute('file_search',args),data=JSON.parse(search.inline).data;
 assert.equal(data.source.unchanged,true);assert.equal(data.source.content,undefined);
 assert.equal(JSON.parse(search.full).data.source.content,text);
 assert.equal(JSON.parse(f.store.getArtifact(f.session.id,data.source.contentFrom.artifactId).text).data.source.content,text);
 w.write('main/new.mjs','export const Shipping = 700;',null);
 const changed=JSON.parse((await f.harness.tools.execute('file_search',args)).inline).data;
 assert.equal(changed.scannedFiles,2);assert.equal(changed.total,2);assert.equal(changed.source,undefined);
 w.write('main/rates.mjs',text+'// external correction\n',w.fileHash('main/rates.mjs'));
 const single={...args,path:'main/rates.mjs'};
 assert.equal(JSON.parse((await f.harness.tools.execute('file_search',single)).inline).data.source.content,text+'// external correction\n');
});

test('checkpoint drops repeated-search references when original automatic source is outside retained turn',async t=>{
 for(const automatic of [false,true]){
  const f=fixture([reply('Found'),reply('Rechecked')]);t.after(()=>f.close());
  f.harness.workspace.mkdir('main',true);f.harness.workspace.write('main/rates.mjs','export const Shipping = 419;\n'+'// contract remains\n'.repeat(80),null);
  await f.harness.run('Search main/ for Shipping.');
  if(automatic)await f.harness.run('Search main/ for Shipping.');
  else {
   f.harness.context.append(f.session,{kind:'user',text:'Search for Shipping again'});
   const args={path:'main/',query:'Shipping',case_sensitive:true,offset:0,limit:50};
   const result=await f.harness.tools.execute('file_search',args);
   assert.equal(JSON.parse(result.inline).data.source.unchanged,true);
   f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('search','file_search',args)])});
   f.harness.context.append(f.session,{kind:'tool',callId:'search',text:result.inline});
  }
  const recent=f.session.frame.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')).at(-1);
  if(automatic){assert.ok(recent&&recent.kind==='notice');assert.equal(JSON.parse(recent.text.slice(recent.text.indexOf('\n')+1)).data.source.unchanged,true);}
  f.harness.context.checkpoint(f.session,'avoid orphan search source',true);
  assert.equal(f.session.frame.items.length,0);
 }
});
