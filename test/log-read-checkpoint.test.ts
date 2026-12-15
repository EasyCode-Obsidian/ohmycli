import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('complete encoded tool read survives checkpoint with tail correction and original archive',async t=>{
 const f=fixture();t.after(()=>f.close());
 const nl=String.fromCharCode(13,10),text='early rule: preserve subtotal'+nl+('waiting for worker'+nl).repeat(500)+'correction: shipping threshold 9100 charge 287';
 const file=f.harness.workspace.write('trace.log',text,null);
 const read=await f.harness.tools.execute('file_read',{path:'trace.log',limit:20000});
 const data=JSON.parse(read.inline).data;assert.equal(data.encoding,'consecutive-line-runs');
 f.session.state.focus='Apply shipping correction and preserve subtotal';f.harness.checkpoint('continue');
 const snapshot=JSON.parse(f.session.frame.snapshot);
 const entry=snapshot.workingContext.find((x:{artifactId:string})=>x.artifactId===data.artifactId);
 const encoded=JSON.parse(entry.excerpt);
 assert.equal(encoded.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),text);
 assert.equal(entry.dependencies[0].hash,file.hash);
 assert.equal(f.store.getArtifact(f.session.id,entry.artifactId).text,text);
 assert.equal(snapshot.recallCoverage.terms.find((x:{term:string})=>x.term==='shipping').shownLines,1);
 assert.match(snapshot.recallCoverage.note,/encoded/);
 assert.ok(f.harness.tokens.count(entry.excerpt)<100);
});
