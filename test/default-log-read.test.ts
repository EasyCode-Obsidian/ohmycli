import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('default log read expands only when complete lossless encoding fits; explicit cursors stay bounded',async t=>{
 const f=fixture();t.after(()=>f.close());
 const text='early rule\r\n'+'waiting for worker\r\n'.repeat(500)+'final correction 287';
 f.harness.workspace.write('trace.log',text,null);
 const read=await f.harness.tools.execute('file_read',{path:'trace.log'}),data=JSON.parse(read.inline).data;
 assert.equal(data.encoding,'consecutive-line-runs');
 assert.equal(data.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),text);
 assert.equal(JSON.parse(read.full).data.content,text);assert.equal(data.nextOffset,null);
 assert.ok(f.harness.tokens.count(read.inline)<=f.config.inlineToolTokens);
 for(const args of [{limit:100},{offset:1},{start_line:2}]){
  const explicit=JSON.parse((await f.harness.tools.execute('file_read',{path:'trace.log',...args})).full).data;
  assert.ok(explicit.content.length<=6000);assert.notEqual(explicit.nextOffset,null);
 }
 const ordinary=Array.from({length:500},(_,i)=>'unique '+i+' text').join('\n');
 f.harness.workspace.write('ordinary.log',ordinary,null);
 assert.equal(JSON.parse((await f.harness.tools.execute('file_read',{path:'ordinary.log'})).full).data.content.length,6000);
});
