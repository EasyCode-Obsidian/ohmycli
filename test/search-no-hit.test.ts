import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('whole-file no-hit shortcut preserves literal Unicode matching, pages and coverage',async t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('docs',true);
 w.write('docs/a.txt','unrelated background\r\n'.repeat(5000),null);
 w.write('docs/b.txt','A.*[b]\\c\r\n中文😀 value\nVALUE\nfoo\nbar\n',null);
 // Binary remains counted as skipped even for a query absent from all text.
 const {writeFileSync}=await import('node:fs');writeFileSync(w.path('docs/binary.bin'),Buffer.from([0,1,2]));
 for(const [query,sensitive] of [['absent',false],['value',false],['value',true],['A.*[b]\\c',true],['中文😀',false],['foo\nbar',false]] as const){
  for(const offset of [0,1]){
   const args={path:'docs',query,case_sensitive:sensitive,offset,limit:1};
   const current=JSON.parse((await f.harness.tools.execute('file_search',args)).full);
   const expectedLines=query==='value'?(sensitive?[2]:[2,3]):query==='A.*[b]\\c'?[1]:query==='中文😀'?[2]:[];
   assert.deepEqual(current.data.matches.map((m:{line:number})=>m.line),expectedLines.slice(offset,offset+1));
   assert.equal(current.data.total,expectedLines.length);assert.equal(current.data.scannedFiles,2);assert.equal(current.data.skippedFiles,1);
  }
 }
});
