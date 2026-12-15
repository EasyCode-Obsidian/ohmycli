import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('omitted file pagination uses existing defaults and remains fully recoverable',async t=>{
 const f=fixture();t.after(()=>f.close());
 const source=Array.from({length:500},(_,index)=>`line of evidence ${index}`).join('\n');f.harness.workspace.write('evidence.txt',source,null);
 const run=async(args:unknown)=>f.harness.tools.execute('file_read',args);
 const implicit=await run({path:'evidence.txt'}),explicit=await run({path:'evidence.txt',start_line:null,end_line:null,offset:null,limit:null});
 assert.equal(implicit.ok,true);assert.equal(explicit.ok,true);
 const a=JSON.parse(implicit.full).data,b=JSON.parse(explicit.full).data;
 const {artifactId:aid,...av}=a,{artifactId:bid,...bv}=b;
 assert.deepEqual(av,bv);assert.equal(a.content,source.slice(0,6000));assert.equal(a.nextOffset,6000);
 assert.equal(f.store.getArtifact(f.session.id,aid).text,source);
 const tail=await run({path:'evidence.txt',offset:6000});assert.equal(JSON.parse(tail.full).data.content,source.slice(6000));
 const lines=await run({path:'evidence.txt',start_line:2,end_line:3});assert.equal(JSON.parse(lines.full).data.content,'line of evidence 1\nline of evidence 2');
 for(const args of [{offset:-1},{limit:0},{limit:20001},{start_line:'2'},{start_line:4,end_line:2},{unknown:1}])assert.equal((await run({path:'evidence.txt',...args})).ok,false);
 assert.equal((await run({})).ok,false);
});

test('repeated text fits a lossless default read but respects explicit pagination',async context=>{
 const sample=fixture();context.after(()=>sample.close());
 const source='line of evidence\n'.repeat(600);
 const path='repeated.txt';
 sample.harness.workspace.write(path,source,null);
 const read=await sample.harness.tools.execute('file_read',{path});
 const encoded=JSON.parse(read.inline).data;
 assert.equal(encoded.encoding,'consecutive-line-runs');
 assert.equal(encoded.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),source);
 const complete=JSON.parse(read.full).data;
 assert.equal(complete.content,source);
 assert.equal(complete.nextOffset,null);
 assert.equal(sample.store.getArtifact(sample.session.id,complete.artifactId).text,source);
 const page=JSON.parse((await sample.harness.tools.execute('file_read',{path,limit:6000})).full).data;
 assert.equal(page.content,source.slice(0,6000));
 assert.equal(page.nextOffset,6000);
});
