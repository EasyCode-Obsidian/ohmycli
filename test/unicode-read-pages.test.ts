import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

for(const name of ['file_read','artifact_read'])test(name+' keeps page boundaries on complete Unicode characters',async t=>{
 const f=fixture();t.after(()=>f.close());
 const original='A🙂B𐐀C';
 const file=f.harness.workspace.write('unicode.txt',original,null);
 const artifact=f.store.artifact(f.session.id,'unicode evidence',original);
 const read=async(offset:number,limit:number)=>{
  const result=await f.harness.tools.execute(name,name==='file_read'?{path:'unicode.txt',offset,limit}:{id:artifact.id,offset,limit});
  assert.equal(result.ok,true);
  const data=JSON.parse(result.inline).data;
  const text=name==='file_read'?data.content:data.text;
  assert.equal(Buffer.from(text,'utf8').toString('utf8'),text,'no lone surrogate');
  assert.equal(text,original.slice(data.offset,data.offset+text.length));
  assert.equal(data.hash,name==='file_read'?file.hash:artifact.hash);
  return {data,text};
 };
 for(const limit of [1,2,3]){
  let offset:number|null=0,recovered='',pages=0;
  while(offset!==null){
   assert.ok(pages++<original.length+1,'must advance');
   const {data,text}=await read(offset,limit);
   assert.equal(data.offset,offset);recovered+=text;
   assert.ok(data.nextOffset===null||data.nextOffset>offset);
   offset=data.nextOffset;
  }
  assert.equal(recovered,original);
 }
 const inside=await read(2,1);
 assert.equal(inside.data.offset,1);assert.equal(inside.text,'🙂');assert.equal(inside.data.nextOffset,3);
});
