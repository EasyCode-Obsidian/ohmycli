import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toolOutput} from '../src/tool-output.js';
import {TokenCounter} from '../src/tokens.js';

test('receipt fitting respects JSON budgets and reconstructs mixed-density text across pages',()=>{
 for(const encoding of ['o200k_base','cl100k_base'] as const){
  const tokens=new TokenCounter(encoding);
  for(const text of ['a'.repeat(5000)+'中文😀\n"\\'.repeat(150),'档案𠮷🧑‍💻 1234567890 \t'.repeat(250)]){
   let offset=0,recovered='',pages=0;
   while(offset<text.length){
    assert.ok(++pages<100);
    const result={ok:true,data:{path:'mixed.txt',content:text.slice(offset),offset,nextOffset:null}};
    const output=toolOutput('file_read',result,'artifact-test',tokens,400,{},[]),page=JSON.parse(output);
    assert.ok(tokens.count(output)<=400);
    assert.equal(typeof page.data.content,'string');assert.ok(page.data.content.length>0);
    assert.equal(page.data.content,text.slice(offset,offset+page.data.content.length));
    assert.ok(!/[\uD800-\uDBFF]$/.test(page.data.content));
    recovered+=page.data.content;offset+=page.data.content.length;
    assert.equal(page.data.nextOffset,offset<text.length?offset:null);
   }
   assert.equal(recovered,text);
  }
  const entries=Array.from({length:150},(_,i)=>({path:`src/代码-${i}.ts`,text:'quote " and 😀'.repeat(i%7+1)}));
  let offset=0;const recovered:unknown[]=[];
  while(offset<entries.length){
   const output=toolOutput('file_search',{ok:true,data:{matches:entries.slice(offset),nextOffset:null}},'artifact-list',tokens,400,{offset},[]);
   const data=JSON.parse(output).data;assert.ok(tokens.count(output)<=400);assert.ok(data.matches.length>0);
   recovered.push(...data.matches);offset+=data.matches.length;assert.equal(data.nextOffset,offset<entries.length?offset:null);
  }
  assert.deepEqual(recovered,entries);
 }
});
