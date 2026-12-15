import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('file search pages preserve total, original line positions and scan cap',async t=>{
 const f=fixture();t.after(()=>f.close());
 const nl=String.fromCharCode(10);
 f.harness.workspace.write('a.txt',['skip','hit[.] one','HIT[.] two','x'.repeat(700)+'hit[.] tail','hit[.] end'].join(nl),null);
 const search=async(offset:number,limit:number,path='a.txt')=>{
  const r=await f.harness.tools.execute('file_search',{path,query:'hit[.]',case_sensitive:false,offset,limit});
  assert.equal(r.ok,true);return JSON.parse(r.full).data;
 };
 const first=await search(0,2),last=await search(2,2),empty=await search(9,2);
 assert.equal(first.total,4);assert.equal(last.total,4);assert.equal(empty.total,4);
 assert.deepEqual(first.matches.map((x:any)=>x.line),[2,3]);assert.deepEqual(last.matches.map((x:any)=>x.line),[4,5]);
 assert.equal(first.nextOffset,2);assert.equal(last.nextOffset,null);assert.equal(empty.nextOffset,null);
 assert.deepEqual(empty.matches,[]);assert.equal(last.matches[0].column,701);assert.equal(last.matches[0].excerptStartColumn,601);
 assert.equal(first.scannedFiles,1);assert.equal(first.skippedFiles,0);
 f.harness.workspace.write('cap.txt',('hit[.]'+nl).repeat(100001),null);
 const capped=await f.harness.tools.execute('file_search',{path:'cap.txt',query:'hit[.]',case_sensitive:true,offset:0,limit:1});
 assert.equal(capped.ok,false);assert.equal(JSON.parse(capped.full).error.code,'SCAN_LIMIT');
});
