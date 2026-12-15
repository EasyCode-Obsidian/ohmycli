import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

test('search source and matches share one read when an external writer changes the file',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 const original='export const needle = 1;\n',changed='export const replaced = 2;\n';
 const initial=w.write('main.mjs',original,null);
 const read=w.read.bind(w);let reads=0;
 w.read=path=>{
  const file=read(path);
  if(path==='main.mjs'&&++reads===1)writeFileSync(join(f.root,path),changed);
  return file;
 };
 const result=await f.harness.tools.execute('file_search',{path:'main.mjs',query:'needle',case_sensitive:true,offset:0,limit:20});
 w.read=read;
 assert.equal(result.ok,true,result.full);const data=JSON.parse(result.full).data;
 assert.equal(data.matches[0].text,original.trimEnd());
 assert.equal(data.source.content,original);assert.equal(data.source.hash,initial.hash);assert.equal(reads,1);
 assert.equal(f.store.getArtifact(f.session.id,data.source.artifactId).text,original);
 const apply=await f.harness.tools.execute('workspace_apply',{files:[{path:'main.mjs',expected_hash:data.source.versionRef,content:'overwrite',edits:null}],checks:null});
 assert.match(apply.full,/VERSION_CONFLICT/);assert.equal(w.read('main.mjs').text,changed);
});

test('unique small source search supplies complete guarded edit evidence',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 const text='export const uniqueValue = 1;\nexport const unrelated = 7;\n';
 w.write('main.mjs',text,null);
 const result=await f.harness.tools.execute('file_search',{path:'.',query:'uniqueValue',case_sensitive:true,offset:0,limit:20});
 assert.equal(result.ok,true);const data=JSON.parse(result.inline).data;
 assert.equal(data.total,1);assert.equal(data.matches.length,1);assert.equal(data.source.content,text);
 assert.equal(data.source.hash,w.fileHash('main.mjs'));assert.equal(data.source.complete,true);
 assert.equal(f.store.getArtifact(f.session.id,data.source.artifactId).text,text);
 assert.ok(f.harness.tokens.count(result.inline)<=f.config.inlineToolTokens);
 const edit=()=>f.harness.tools.execute('workspace_apply',{files:[{path:'main.mjs',expected_hash:data.source.versionRef,content:null,edits:[{old_text:'= 1;',new_text:'= 2;',expected_count:1}]}],checks:null});
 w.write('main.mjs',text+'// external\n',w.fileHash('main.mjs'));
 assert.match((await edit()).full,/VERSION_CONFLICT/);
 w.write('main.mjs',text,w.fileHash('main.mjs'));
 assert.equal((await edit()).ok,true);
 assert.match(w.read('main.mjs').text,/unrelated = 7/);
});

test('ambiguous, paged, large and sensitive search results retain ordinary matches',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 for(const [path,text] of [['a.mjs','hit\nhit\n'],['b.mjs','hit'],['secrets.mjs','hit'],['large.mjs','hit\n'+'x'.repeat(8001)]])w.write(path!,text!,null);
 for(const [path,offset,limit] of [['.',0,20],['a.mjs',0,1],['a.mjs',1,20],['secrets.mjs',0,20],['large.mjs',0,20]] as const){
  const result=await f.harness.tools.execute('file_search',{path,query:'hit',case_sensitive:true,offset,limit});
  assert.equal(result.ok,true);const data=JSON.parse(result.full).data;
  assert.equal(data.source,undefined);assert.ok(data.matches.length>0);
 }
});
