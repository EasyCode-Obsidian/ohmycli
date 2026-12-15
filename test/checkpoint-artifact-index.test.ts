import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('checkpoint recent artifact index omits only exact identities still visible elsewhere',t=>{
 const f=fixture([],{workingSetTokens:256});t.after(()=>f.close());
 for(let i=0;i<5;i++){
  const text='needle '+i+' '+('details '+i+' ').repeat(50);
  const a=f.store.artifact(f.session.id,'evidence '+i,text);
  f.session.working.push({id:'working-'+i,artifactId:a.id,label:i===0?'distinct working label':a.label,excerpt:text,dependencies:[],stale:i===1});
 }
 const unseen=f.store.artifact(f.session.id,'unseen','unseen artifact');
 f.session.state.focus='needle';
 f.harness.checkpoint('artifact deduplication');
 const snapshot=JSON.parse(f.session.frame.snapshot);
 const visible=[...(snapshot.workingContext??[]),...(snapshot.workingIndex??[])];
 const recent=snapshot.recentArtifacts??[];
 assert.ok(!recent.some((a:any)=>visible.some((v:any)=>v.artifactId===a.id&&v.label===a.label)));
 assert.ok(recent.some((a:any)=>a.id===unseen.id));
 assert.ok(recent.some((a:any)=>a.label==='evidence 0'),'different labels carry distinct information');
 for(const a of f.store.artifactIndex(f.session.id,8)){
  assert.ok(recent.some((v:any)=>v.id===a.id&&v.label===a.label)||visible.some((v:any)=>v.artifactId===a.id&&v.label===a.label));
  assert.ok(f.store.getArtifact(f.session.id,a.id).text.length);
 }
 assert.equal(f.session.working.length,5);
});
