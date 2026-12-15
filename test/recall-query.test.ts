import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';


test('incoming directive selects old relevant evidence before completed-turn compaction',async t=>{
 const f=fixture([reply('done'),request=>{
  const snapshot=JSON.parse(request.snapshot);
  assert.ok(snapshot.workingContext.some((w:{excerpt:string})=>w.excerpt.includes('NEW_TARGET_847')));
  assert.ok(snapshot.activeUserDirectives.some((i:{text:string})=>i.text.includes('Preserve original exports')));
  assert.ok(request.items.some(i=>i.kind==='user'&&i.text==='Implement NEW_TARGET_847 now.'));
  return reply('continued');
 }],{phaseCheckpointTokens:4000,workingSetTokens:600});t.after(()=>f.close());
 await f.harness.run('Preserve original exports while investigating alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho.');
 const artifact=f.store.artifact(f.session.id,'target','NEW_TARGET_847 requires numeric rounding.');
 f.session.working.push({id:'relevant',artifactId:artifact.id,label:'spec',excerpt:artifact.text,dependencies:[],stale:false});
 for(let i=0;i<10;i++){
  const a=f.store.artifact(f.session.id,'noise '+i,'irrelevant diagnostic '.repeat(100));
  f.session.working.push({id:'noise'+i,artifactId:a.id,label:a.label,excerpt:a.text,dependencies:[],stale:false});
  f.harness.context.append(f.session,{kind:'notice',text:a.text.repeat(3)});
 }
 await f.harness.run('Implement NEW_TARGET_847 now.');
 assert.ok(f.store.search(f.session.id,'irrelevant diagnostic').length);
});
