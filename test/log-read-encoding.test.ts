import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('complete repetitive log read keeps tail correction within inline budget without preload',async t=>{
 const f=fixture();t.after(()=>f.close());
 const nl=String.fromCharCode(13,10);
 const text='early: 419'+nl+('waiting for worker'+nl).repeat(500)+'correction: 287';
 f.harness.workspace.write('trace.log',text,null);
 const args={path:'trace.log',limit:20000};
 const read=await f.harness.tools.execute('file_read',args),view=JSON.parse(read.inline);
 assert.equal(view.data.encoding,'consecutive-line-runs');
 assert.equal(view.data.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),text);
 assert.equal(view.truncated,undefined);assert.equal(view.data.nextOffset,null);
 assert.equal(JSON.parse(read.full).data.content,text);
 assert.ok(f.harness.tokens.count(read.inline)<=f.config.inlineToolTokens);
 const page=JSON.parse((await f.harness.tools.execute('file_read',{...args,limit:100})).inline);
 assert.equal(page.data.encoding,undefined);assert.equal(page.data.nextOffset,100);
 const scope=JSON.parse((await f.harness.tools.execute('file_read',{...args,start_line:2,end_line:4})).inline);
 assert.equal(scope.data.encoding,undefined);
});
