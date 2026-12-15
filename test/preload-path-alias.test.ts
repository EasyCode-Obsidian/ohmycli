import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('explicit path aliases share preload slots and preserve later evidence and imports', t => {
  const f=fixture();t.after(()=>f.close());
  f.harness.workspace.mkdir('src',true);
  for(const name of ['a','b','c']) f.harness.workspace.write('src/'+name+'.mjs','export const '+name+' = 1;',null);
  f.harness.workspace.write('src/index.mjs','export { a } from "./a.mjs";',null);
  const tail=f.harness.workspace.write('check.mjs','export const acceptance = "LATER_CHECK_99";',null);
  f.harness.context.primeFiles('Inspect src/index.mjs ./src/index.mjs src\\index.mjs src/a.mjs ./src/a.mjs src\\a.mjs src/b.mjs ./src/b.mjs src\\b.mjs src/c.mjs check.mjs');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  const entries=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.equal(entries.length,5);
  assert.equal(new Set(entries.map((e:any)=>e.path)).size,entries.length);
  assert.equal(entries.find((e:any)=>e.path==='check.mjs').hash,tail.hash);
  assert.equal(entries.find((e:any)=>e.path==='check.mjs').content,'export const acceptance = "LATER_CHECK_99";');
  for(const entry of entries) assert.equal(f.store.getArtifact(f.session.id,entry.artifactId).text,entry.content);
});
