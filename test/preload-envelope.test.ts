import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('escaped preload fits its serialized budget and preserves a recoverable exact prefix', t=>{
  const f=fixture([],{workingSetTokens:256});t.after(()=>f.close());
  const text=('\t"\\\n😀 evidence\n').repeat(300);
  const file=f.harness.workspace.write('escaped.txt',text,null);
  f.harness.context.primeFiles('Inspect escaped.txt');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.find(item=>item.kind==='notice'&&item.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice','partial evidence must not disappear after JSON escaping');
  const [entry]=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.ok(entry.content.length>0);
  assert.ok(f.harness.tokens.count(entry)<=256);
  assert.equal(entry.complete,false);
  assert.equal(entry.nextOffset,entry.content.length);
  assert.equal(entry.content,text.slice(0,entry.nextOffset));
  assert.ok(!/[\uD800-\uDBFF]$/.test(entry.content));
  assert.equal(entry.hash,file.hash);
  assert.equal(f.store.getArtifact(f.session.id,entry.artifactId).text,text);
  assert.equal(entry.content+text.slice(entry.nextOffset),text);
});
