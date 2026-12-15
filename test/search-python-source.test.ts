import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
test('unique Python source search supplies current guarded edit evidence within the existing budget',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace,nl=String.fromCharCode(10);
 const text='def unique_sorted(values):'+nl+'    return sorted(set(values), key=str)'+nl;
 w.write('sorter.py',text,null);
 const search=await f.harness.tools.execute('file_search',{path:'.',query:'unique_sorted',case_sensitive:true,offset:0,limit:20});
 const data=JSON.parse(search.inline).data;
 assert.equal(data.source?.content,text);assert.equal(data.source.complete,true);assert.equal(data.source.hash,w.fileHash('sorter.py'));
 assert.equal(f.store.getArtifact(f.session.id,data.source.artifactId).text,text);
 assert.ok(f.harness.tokens.count(search.inline)<=f.config.inlineToolTokens);
 const edit={files:[{path:'sorter.py',expected_hash:data.source.versionRef,content:null,edits:[{old_text:', key=str',new_text:'',expected_count:1}]}],checks:null};
 assert.equal((await f.harness.tools.execute('workspace_apply',edit)).ok,true);
 assert.equal(w.read('sorter.py').text,text.replace(', key=str',''));
 assert.match((await f.harness.tools.execute('workspace_apply',edit)).full,/VERSION_CONFLICT/);
});
