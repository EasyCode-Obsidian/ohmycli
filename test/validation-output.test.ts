import {test} from 'node:test';import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {toolOutput} from '../src/tool-output.js';

test('validation issue projection preserves paths, constraints and complete archived error',async t=>{
 const f=fixture();t.after(()=>f.close());
 const result=await f.harness.tools.execute('file_read',{path:'a.txt',limit:20001,start_line:'bad'});
 assert.equal(result.ok,false);
 const full=JSON.parse(result.full),inline=JSON.parse(result.inline);
 assert.equal(inline.error.code,'INVALID_ARGUMENTS');assert.match(inline.error.message,/start_line/);assert.match(inline.error.message,/limit/);
 assert.deepEqual(inline.error.issues,JSON.parse(full.error.message));
 assert.ok(inline.error.issues.some((i:any)=>i.path[0]==='limit'&&i.maximum===20000));
 assert.ok(inline.error.issues.some((i:any)=>i.path[0]==='start_line'&&i.expected==='number'));
 assert.equal(f.store.getArtifact(f.session.id,result.artifactId).text,result.full);
 assert.ok(f.harness.tokens.count(inline)<f.harness.tokens.count({...full,artifactId:result.artifactId}));
 for(const message of ['Bad parameters','{}','[]','[null]']){
  const error={code:'INVALID_ARGUMENTS',message};const projected=JSON.parse(toolOutput('file_read',{ok:false,error},'archive',f.harness.tokens,1400,{},[]));
  assert.deepEqual(projected.error,error);
 }
});
