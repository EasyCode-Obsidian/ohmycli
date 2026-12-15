import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {blockSource} from './fixtures/source-pages.js';

test('sparse landmarks use exact full-file line positions across character pages and scoped reads',async t=>{
 const f=fixture();t.after(()=>f.close());
 const text=blockSource.replaceAll('\n','\r\n');
 const file=f.harness.workspace.write('code.mjs',text,null);
 const args={path:'code.mjs',start_line:null,end_line:null,offset:null,limit:20000};
 const first=await f.harness.tools.execute('file_read',args),a=JSON.parse(first.inline).data;
 assert.ok(a.lineLandmarks.some((v:{line:number;text:string})=>v.line===40&&v.text.startsWith('export function lookup')));
 assert.ok(a.lineLandmarks.some((v:{line:number})=>v.line===169));
 for(const options of [args,{...args,offset:a.nextOffset},{...args,start_line:160,end_line:174,offset:7}]){
  const output=await f.harness.tools.execute('file_read',options),data=JSON.parse(output.inline).data;
  assert.equal(data.hash,file.hash);
  assert.ok(f.harness.tokens.count(output.inline)<=f.config.inlineToolTokens*2);
  for(const mark of data.lineLandmarks){
   assert.equal(mark.text,text.split('\n')[mark.line-1]);
   assert.ok(mark.line>=(options.start_line??1)&&mark.line<=(options.end_line??999));
  }
  assert.match(data.landmarkScope,/not parsed function boundaries/);
 }
});
