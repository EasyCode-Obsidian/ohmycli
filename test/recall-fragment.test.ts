import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('background compression preserves selection limits and restores evidence for a later query',t=>{
 const f=fixture([],{workingSetTokens:1400});t.after(()=>f.close());
 for(let i=0;i<6;i++){
  const text=('old diagnostic record '+i+String.fromCharCode(10)).repeat(600)+'LATER_TARGET_921: preserve 317.';
  const a=f.store.artifact(f.session.id,'background'+i,text);
  f.session.working.push({id:'bg'+i,artifactId:a.id,label:a.label,excerpt:f.harness.tokens.clip(text,1000),dependencies:[],stale:false});
 }
 const original=structuredClone(f.session.working);
 f.harness.context.checkpoint(f.session,'unrelated',false,undefined,'CURRENT_TARGET_713');
 const entries=JSON.parse(f.session.frame.snapshot).workingContext;
 // Each original costs over 1000 tokens: a 1400-token set fits only one.
 assert.equal(entries.length,1);
 assert.ok(f.harness.tokens.count(entries[0].excerpt)<=160);
 assert.equal(entries[0].excerptComplete,false);
 assert.match(entries[0].excerptNote,/not proof of irrelevance/);
 assert.deepEqual(f.session.working,original);
 const artifact=f.store.getArtifact(f.session.id,entries[0].artifactId);
 assert.ok(artifact.text.startsWith(entries[0].excerpt));
 // A unique later query avoids common-term filtering across the six documents.
 const selected=f.session.working.find(w=>w.artifactId===entries[0].artifactId)!;
 f.session.working=[selected];
 f.harness.context.checkpoint(f.session,'later',false,undefined,'LATER_TARGET_921');
 const restored=JSON.parse(f.session.frame.snapshot).workingContext[0];
 assert.match(restored.excerpt,/LATER_TARGET_921: preserve 317/);
 assert.equal(restored.excerpt,artifact.text.slice(restored.excerptOffset,restored.excerptOffset+restored.excerpt.length));
});

test('checkpoint shows a literal match deep in a long line with exact original offsets',t=>{
 const f=fixture([],{workingSetTokens:1400});t.after(()=>f.close());
 // Lowercasing İ expands its length; offsets must still refer to original bytes/text.
 const text='İ🙂 '.repeat(2500)+'LONG_TARGET_921: preserve exact amount 317.'+' trailing context'.repeat(50);
 const artifact=f.store.artifact(f.session.id,'long line policy',text);
 f.session.working.push({id:'long-line',artifactId:artifact.id,label:'policy',excerpt:f.harness.tokens.clip(text,1000),dependencies:[],stale:false});
 f.harness.context.checkpoint(f.session,'long line recall',false,undefined,'LONG_TARGET_921');
 const snapshot=JSON.parse(f.session.frame.snapshot),entry=snapshot.workingContext[0];
 assert.match(entry.excerpt,/LONG_TARGET_921: preserve exact amount 317/);
 assert.equal(entry.excerpt,text.slice(entry.excerptOffset,entry.excerptOffset+entry.excerpt.length));
 assert.ok(entry.excerptOffset>0);
 assert.equal(entry.excerptComplete,false);
 assert.ok(f.harness.tokens.count(entry.excerpt)<=500);
 assert.equal(f.store.getArtifact(f.session.id,artifact.id).text,text);
 const coverage=snapshot.recallCoverage.terms.find((term:{term:string})=>term.term==='long_target_921');
 // A visible substring is not a fully displayed matching line.
 assert.equal(coverage.matchedLines,1);assert.equal(coverage.shownLines,0);
});

test('checkpoint recalls tail evidence with original provenance and explicit fragment bounds',async t=>{
 const f=fixture([],{workingSetTokens:1400});t.after(()=>f.close());
 const content='archived observation only\n'.repeat(1200)+'RULE_TAIL_847: preserve exact amount 317.\n';
 const file=f.harness.workspace.write('policy.txt',content,null);
 const read=await f.harness.tools.execute('file_read',{path:'policy.txt',start_line:null,end_line:null,offset:null,limit:null});
 const id=JSON.parse(read.full).data.artifactId;
 assert.ok(!f.session.working[0]!.excerpt.includes('RULE_TAIL_847'));
 for(let i=0;i<8;i++){
  f.harness.workspace.write('noise'+i+'.txt','archived observation only\n'.repeat(300),null);
  await f.harness.tools.execute('file_read',{path:'noise'+i+'.txt',start_line:null,end_line:null,offset:null,limit:null});
 }
 f.harness.context.checkpoint(f.session,'tail recall',false,undefined,'Implement RULE_TAIL_847');
 const selected=JSON.parse(f.session.frame.snapshot).workingContext.find((w:{artifactId:string})=>w.artifactId===id);
 assert.ok(selected);assert.match(selected.excerpt,/RULE_TAIL_847/);
 assert.equal(selected.excerptComplete,false);assert.ok(selected.excerptOffset>0);
 assert.equal(selected.excerpt,content.slice(selected.excerptOffset,selected.excerptOffset+selected.excerpt.length));
 assert.equal(selected.dependencies[0].hash,file.hash);
 assert.equal(f.store.getArtifact(f.session.id,id).text,content);
 const coverage=JSON.parse(f.session.frame.snapshot).recallCoverage;
 assert.equal(coverage.artifacts,9);assert.equal(coverage.scanned,9);assert.equal(coverage.unscanned,0);
 assert.deepEqual(coverage.terms.find((entry:{term:string})=>entry.term==='rule_tail_847'),{term:'rule_tail_847',matchedLines:1,shownLines:1});
 assert.equal(f.store.boundedArtifactText(f.session.id,id,10),null);
 const foreign=f.store.createSession('other');assert.equal(f.store.boundedArtifactText(foreign.id,id,100000),null);
 f.harness.workspace.write('policy.txt','changed',file.hash);
 f.harness.context.checkpoint(f.session,'stale',false,undefined,'RULE_TAIL_847');
 assert.ok(!(JSON.parse(f.session.frame.snapshot).workingContext??[]).some((w:{artifactId:string})=>w.artifactId===id));
});

test('recall coverage distinguishes omitted matches and unscanned artifacts from complete search',t=>{
 const f=fixture([],{workingSetTokens:1400});t.after(()=>f.close());
 const add=(label:string,text:string)=>{
  const artifact=f.store.artifact(f.session.id,label,text);
  f.session.working.push({id:label,artifactId:artifact.id,label,excerpt:text.slice(0,200),dependencies:[],stale:false});
 };
 add('multiple','TARGET_ABC early contract\n'+'noise line\n'.repeat(1500)+'TARGET_ABC later correction\n'+'TARGET_ABC early contract\n');
 for(let i=0;i<6;i++)add('noise'+i,'noise line\n'.repeat(300));
 add('oversized','large archived text '.repeat(450000));
 f.harness.context.checkpoint(f.session,'coverage',false,undefined,'TARGET_ABC');
 const snapshot=JSON.parse(f.session.frame.snapshot),coverage=snapshot.recallCoverage;
 assert.equal(coverage.artifacts,8);assert.equal(coverage.scanned,7);assert.equal(coverage.unscanned,1);
 const term=coverage.terms.find((entry:{term:string})=>entry.term==='target_abc');
 assert.equal(term.matchedLines,3);assert.equal(term.shownLines,1);
 assert.match(coverage.scope,/not all files/);
 assert.ok(!snapshot.workingContext.find((entry:{label:string})=>entry.label==='multiple').excerpt.includes('later correction'));
});
