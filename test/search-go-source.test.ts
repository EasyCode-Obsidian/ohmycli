import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

test('Go search retains test-first matches and same-read implementation with scoped guidance',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('main',true);
 w.write('main/a_test.go','package pricing\n// Shipping test\n',null);
 const original='package pricing\nfunc Shipping() int { return 419 }\n';
 const initial=w.write('main/z.go',original,null);
 w.write('main/AGENTS.md','Preserve signatures.',null);
 const read=w.read.bind(w);let reads=0;
 w.read=path=>{const file=read(path);if(path==='main/z.go'&&++reads===1)writeFileSync(join(f.root,path),original+'// external\n');return file;};
 const result=await f.harness.tools.execute('file_search',{path:'main',query:'Shipping',case_sensitive:true,offset:0,limit:20});
 w.read=read;
 assert.equal(result.ok,true,result.full);const data=JSON.parse(result.inline).data;
 assert.deepEqual(data.matches.map((m:{path:string})=>m.path),['main/a_test.go','main/z.go']);
 assert.equal(data.total,2);assert.equal(data.source.path,'main/z.go');assert.equal(data.source.content,original);
 assert.equal(data.source.hash,initial.hash);assert.equal(reads,1);
 assert.equal(f.store.getArtifact(f.session.id,data.source.artifactId).text,original);
 assert.ok(f.session.guidance.some(g=>g.path==='main/AGENTS.md'));
 assert.ok(f.harness.tokens.count(result.inline)<=f.config.inlineToolTokens);
 const edit=()=>f.harness.tools.execute('workspace_apply',{files:[{path:'main/z.go',expected_hash:data.source.versionRef,content:'overwrite',edits:null}],checks:null});
 assert.match((await edit()).full,/PROJECT_GUIDANCE_CHANGED/);
 for(const g of f.session.guidance)g.acknowledgedHash=g.hash;
 assert.match((await edit()).full,/VERSION_CONFLICT/);
});

test('Go source remains bounded and does not hide other implementations or partial pages',async t=>{
 const f=fixture([], { inlineToolTokens: 1400 });t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('main',true);w.write('main/a_test.go','// Shipping\n',null);w.write('main/z.go','// Shipping\n',null);
 const search=async(path:string,offset=0,limit=20)=>JSON.parse((await f.harness.tools.execute('file_search',{path,query:'Shipping',case_sensitive:true,offset,limit})).full).data;
 assert.equal((await search('main',0,1)).source,undefined);
 assert.equal((await search('main',1)).source,undefined);
 w.write('main/other.go','// Shipping\n',null);
 const ambiguous=await search('main');assert.equal(ambiguous.source,undefined);assert.equal(ambiguous.total,3);
 w.write('secrets.go','// Shipping\n',null);assert.equal((await search('secrets.go')).source,undefined);
 w.write('large.go','// Shipping\n'+'x'.repeat(8001),null);assert.equal((await search('large.go')).source,undefined);
 w.write('budget.go','// Shipping\n'+Array.from({length:1400},(_,i)=>i.toString(36)).join(' '),null);
 assert.equal((await search('budget.go')).source,undefined);
});
