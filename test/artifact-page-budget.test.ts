import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('artifact reads keep a complete verification suite when its actual receipt fits',async t=>{
 const f=fixture([],{inlineToolTokens:1000,allowCommands:true});t.after(()=>f.close());
 const code='import assert from "node:assert/strict";import {value} from "./value.mjs";'+Array.from({length:80},(_,i)=>'assert.equal(value('+i+'),'+i+');').join('');
 const text=JSON.stringify([{executable:process.execPath,args:['--input-type=module','-e',code],cwd:'.',timeout_ms:10000}]);
 assert.ok(f.harness.tokens.count(text)>650);
 const artifact=f.store.artifact(f.session.id,'verification commands',text);
 const read=await f.harness.tools.execute('artifact_read',{id:artifact.id,offset:0,limit:16000});
 const result=JSON.parse(read.inline);
 assert.equal(result.data.text,text);assert.equal(result.data.nextOffset,null);
 assert.equal(result.data.checksRef,artifact.id);assert.equal(result.truncated,undefined);
 assert.ok(f.harness.tokens.count(read.inline)<=1000);
 const apply=async(content:string,expected_hash:string|null)=>JSON.parse((await f.harness.tools.execute('workspace_apply',{files:[{path:'value.mjs',expected_hash,content,edits:null}],checks:result.data.checksRef})).full);
 const passed=await apply('export const value = n => n;',null);
 assert.equal(passed.data.verification,'passed');
 const failed=await apply('export const value = n => n + 1;',f.harness.workspace.fileHash('value.mjs'));
 assert.equal(failed.data.verification,'failed');assert.equal(failed.data.checks[0].exitCode,1);
});

test('artifact pages stay within budget and preserve character cursors',async t=>{
 const f=fixture([],{inlineToolTokens:600});t.after(()=>f.close());
 const text=Array.from({length:240},(_,i)=>'条目'+i+'😀 value='+i+';').join(String.fromCharCode(10));
 const artifact=f.store.artifact(f.session.id,'evidence',text);
 let offset=0,restored='',pages=0;
 while(offset<text.length){
  const read=await f.harness.tools.execute('artifact_read',{id:artifact.id,offset,limit:16000});
  const result=JSON.parse(read.inline),data=result.data;
  assert.ok(f.harness.tokens.count(read.inline)<=600);assert.ok(data.text.length>0);
  assert.equal(data.offset,offset);assert.equal(data.text,text.slice(offset,offset+data.text.length));
  assert.ok(!/[\uD800-\uDBFF]$/.test(data.text));
  restored+=data.text;offset=data.nextOffset??text.length;pages++;assert.ok(pages<40);
 }
 assert.equal(restored,text);
 const limited=JSON.parse((await f.harness.tools.execute('artifact_read',{id:artifact.id,offset:0,limit:12})).inline).data;
 assert.equal(limited.text,text.slice(0,12));assert.equal(limited.nextOffset,12);
});
