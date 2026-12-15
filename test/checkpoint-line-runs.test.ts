import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('checkpoint retains validated complete line runs and accounts for their tail evidence',t=>{
 const f=fixture();t.after(()=>f.close());
 const nl=String.fromCharCode(13,10),text='early rule: preserve subtotal'+nl+('waiting for worker'+nl).repeat(500)+'correction: shipping threshold 9100 charge 287'+nl;
 const file=f.harness.workspace.write('trace.log',text,null);
 f.harness.context.primeFiles('Inspect trace.log');f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const original=f.session.working.find(e=>e.label==='trace.log:preloaded')!;
 f.session.state.focus='Apply shipping correction and preserve subtotal';f.harness.checkpoint('continue');
 const snapshot=JSON.parse(f.session.frame.snapshot),entry=snapshot.workingContext.find((e:{artifactId:string})=>e.artifactId===original.artifactId);
 assert.equal(entry.excerpt,original.excerpt);assert.ok(f.harness.tokens.count(entry.excerpt)<100);
 assert.equal(JSON.parse(entry.excerpt).runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),text);
 assert.equal(entry.dependencies[0].hash,file.hash);
 assert.equal(snapshot.recallCoverage.terms.find((x:{term:string})=>x.term==='shipping').shownLines,1);
 assert.match(snapshot.recallCoverage.note,/encoded/);
 original.excerpt=JSON.stringify({encoding:'consecutive-line-runs',runs:[['wrong',1]]});
 f.harness.checkpoint('reject mismatched bytes');
 const bad=JSON.parse(f.session.frame.snapshot);
 assert.notEqual(bad.workingContext[0].excerpt,original.excerpt);
 assert.equal(bad.recallCoverage.terms.find((x:{term:string})=>x.term==='shipping').shownLines,0);
});
