import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('common-term background projection preserves selection and later targeted recall',t=>{
 const f=fixture([],{workingSetTokens:1400});t.after(()=>f.close());
 for(let i=0;i<6;i++){
  const text=('common observation only\n').repeat(600)+'SPECIFIC_'+i+': amount 317.';
  const a=f.store.artifact(f.session.id,'record'+i,text);
  f.session.working.push({id:'w'+i,artifactId:a.id,label:a.label,excerpt:f.harness.tokens.clip(text,1000),dependencies:[],stale:false});
 }
 const original=structuredClone(f.session.working);
 f.harness.context.checkpoint(f.session,'common and specific',false,undefined,'common MISSING_TARGET_921');
 const entries=JSON.parse(f.session.frame.snapshot).workingContext;
 assert.equal(entries.length,1);assert.ok(f.harness.tokens.count(entries[0].excerpt)<=160);
 assert.match(entries[0].excerptNote,/Common terms may match/);
 assert.equal(entries[0].excerptComplete,false);assert.deepEqual(f.session.working,original);
 const artifact=f.store.getArtifact(f.session.id,entries[0].artifactId);
 assert.ok(artifact.text.startsWith(entries[0].excerpt));
 const target=artifact.text.match(/SPECIFIC_\d/)![0];
 f.harness.context.checkpoint(f.session,'specific later',false,undefined,target);
 const selected=JSON.parse(f.session.frame.snapshot).workingContext.find((e:any)=>e.artifactId===artifact.id);
 assert.ok(selected.excerpt.includes(target+': amount 317.'));
 f.harness.context.checkpoint(f.session,'common only',false,undefined,'common');
 const common=JSON.parse(f.session.frame.snapshot).workingContext;
 assert.equal(common.length,1);assert.ok(f.harness.tokens.count(common[0].excerpt)>160);
});
