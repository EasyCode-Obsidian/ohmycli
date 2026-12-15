import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('checkpoint keeps selected evidence and unseen index entries without duplicating identities', async t=>{
 const f=fixture([],{workingSetTokens:256});t.after(()=>f.close());
 f.session.state.focus='needle';
 for(let i=0;i<8;i++) {
  const text='needle '+i+' '+('details '+i+' ').repeat(50);
  const artifact=f.store.artifact(f.session.id,'evidence '+i,text);
  f.session.working.push({id:'working-'+i,artifactId:artifact.id,label:'evidence '+i,excerpt:text,dependencies:[],stale:false});
 }
 f.harness.checkpoint('index deduplication');
 const snapshot=JSON.parse(f.session.frame.snapshot);
 const selected=snapshot.workingContext??[],index=snapshot.workingIndex??[];
 assert.ok(selected.length>0&&selected.length<8);
 assert.ok(index.length>0);
 const ids=new Set(selected.map((entry:{id:string})=>entry.id));
 assert.ok(index.every((entry:{id:string})=>!ids.has(entry.id)));
 assert.equal(selected.length+index.length,8);
 for(const entry of selected) {
  const original=f.session.working.find(w=>w.id===entry.id)!;
  assert.equal(entry.excerpt,original.excerpt);
  assert.equal(f.store.getArtifact(f.session.id,entry.artifactId).text,original.excerpt);
 }
 assert.equal(f.session.working.length,8);
});
