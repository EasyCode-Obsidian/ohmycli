import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('unique JSON search supplies exact guarded content and keeps ambiguous, paged and sensitive results bounded',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 const text=JSON.stringify({numeric:false,label:'preserve-me'},null,2);
 w.write('options.json',text,null);
 const search=(path:string,offset=0,limit=20)=>f.harness.tools.execute('file_search',{path,query:'numeric',case_sensitive:true,offset,limit});
 const result=await search('.'),data=JSON.parse(result.inline).data;
 assert.equal(data.source?.content,text);assert.equal(data.source.hash,w.fileHash('options.json'));
 assert.equal(data.source.complete,true);assert.equal(f.store.getArtifact(f.session.id,data.source.artifactId).text,text);
 assert.ok(f.harness.tokens.count(result.inline)<=f.config.inlineToolTokens);
 const edit=()=>f.harness.tools.execute('workspace_apply',{files:[{path:'options.json',expected_hash:data.source.versionRef,content:null,edits:[{old_text:'false',new_text:'true',expected_count:1}]}],checks:null});
 w.write('options.json',text+' ',w.fileHash('options.json'));
 assert.match((await edit()).full,/VERSION_CONFLICT/);
 w.write('options.json',text,w.fileHash('options.json'));
 assert.equal((await edit()).ok,true);assert.deepEqual(JSON.parse(w.read('options.json').text),{numeric:true,label:'preserve-me'});
 for(const [path,content] of [['other.json',text],['secrets.json',text],['large.json','{"numeric":"'+'x'.repeat(8100)+'"}'],['paged.json','{"numeric":1,'+String.fromCharCode(10)+'"numeric2":2}']])w.write(path!,content!,null);
 for(const [path,offset,limit] of [['.',0,20],['secrets.json',0,20],['large.json',0,20],['paged.json',0,1],['paged.json',1,20]] as const){
  assert.equal(JSON.parse((await search(path,offset,limit)).full).data.source,undefined);
 }
});
