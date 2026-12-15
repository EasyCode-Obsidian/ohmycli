import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('ASCII background skipping preserves literal coverage and Unicode-only relevance',t=>{
 const f=fixture();t.after(()=>f.close());
 const documents=[
  'ordinary background\n'.repeat(500),
  'prefix\n'.repeat(300)+'ＴＡＲＧＥＴ_ＡＢＣ amount=317\n',
  'prefix\n'.repeat(300)+'TARGET_ABC literal\n',
  '普通背景：等待后续处理🙂\n'.repeat(500),
 ];
 const entries=documents.map((text,i)=>{
  const artifact=f.store.artifact(f.session.id,'document '+i,text);
  return {id:'working-'+i,artifactId:artifact.id,label:artifact.label,excerpt:text.slice(0,80),dependencies:[],stale:false};
 });
 const query=(f.harness.context as any).queryEvidence.bind(f.harness.context);
 const result=query(f.session.id,entries,['target_abc']);
 assert.equal(result.entries[0],entries[0]);
 assert.match(result.entries[1].excerpt,/ＴＡＲＧＥＴ_ＡＢＣ/);
 assert.match(result.entries[2].excerpt,/TARGET_ABC/);
 assert.equal(result.matches[0].lines.length,1,'compatibility-only text is not literal coverage');
 assert.equal(result.matches[0].lines[0].artifactId,entries[2]!.artifactId);
 assert.equal(result.coverage.scanned,4);
 assert.equal(result.entries[3],entries[3]);
 for(const [i,entry] of result.entries.entries()){
  assert.equal(entry.excerpt,documents[i]!.slice(entry.excerptOffset??0,(entry.excerptOffset??0)+entry.excerpt.length));
 }
 // A later query must still scan the unchanged background archive.
 const later=query(f.session.id,entries,['ordinary']);
 assert.equal(later.matches[0].lines.length,500);
 assert.equal(later.matches[0].lines[0].artifactId,entries[0]!.artifactId);
 const chinese=query(f.session.id,entries,['等待']);
 assert.equal(chinese.matches[0].lines.length,500);
 assert.equal(chinese.matches[0].lines[0].artifactId,entries[3]!.artifactId);
 assert.deepEqual(query(f.session.id,entries,[]).entries,entries);
});
