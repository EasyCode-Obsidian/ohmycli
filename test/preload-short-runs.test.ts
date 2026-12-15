import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
test('short repetitive logs preserve tail corrections within the preload budget',t=>{
 const f=fixture();t.after(()=>f.close());
 const original='early clue\r\n'+'waiting for worker\r\n'.repeat(500)+'correction: final value 287';
 assert.ok(Buffer.byteLength(original)<16384);
 assert.ok(f.harness.tokens.count({content:original})>1600);
 const file=f.harness.workspace.write('trace.log',original,null);
 f.harness.context.primeFiles('Inspect trace.log');
 const r=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=r.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const [entry]=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
 assert.equal(entry.encoding,'consecutive-line-runs');assert.equal(entry.complete,true);assert.equal(entry.nextOffset,null);
 assert.equal(entry.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),original);
 assert.equal(entry.hash,file.hash);assert.equal(f.store.getArtifact(f.session.id,entry.artifactId).text,original);
 assert.ok(f.harness.tokens.count(notice.text)<500);
});
