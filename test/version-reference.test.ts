import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('short references retain full hash protection, path binding and collision rejection',async t=>{
 const f=fixture();t.after(()=>f.close());
 const original=f.harness.workspace.write('source.txt','original',null);
 f.harness.context.primeFiles('Read source.txt');
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const ref='v:'+original.hash.slice(0,12);
 const apply=(path:string,expected_hash:string)=>f.harness.tools.execute('workspace_apply',{files:[{path,expected_hash,content:'changed',edits:null}],checks:null});
 assert.equal((await apply('other.txt',ref)).ok,false);
 const saved=await f.harness.tools.execute('memory_save',{kind:'decision',text:'preserve source',evidence:[],files:[{path:'source.txt',hash:ref}],pinned:true,replaces:null});
 assert.equal(saved.ok,true);
 assert.equal(f.store.memories(f.session.id)[0]?.dependencies[0]?.hash,original.hash);
 const entry=f.session.working[0]!;
 f.session.working.push({...entry,id:'collision',dependencies:[{path:'source.txt',hash:original.hash.slice(0,12)+'0'.repeat(52)}]});
 assert.match((await apply('source.txt',ref)).full,/UNKNOWN_VERSION/);
 f.session.working.pop();
 f.harness.workspace.write('source.txt','external',original.hash);
 assert.match((await apply('source.txt',ref)).full,/VERSION_CONFLICT/);
 assert.equal(f.harness.workspace.read('source.txt').text,'external');
 f.harness.workspace.write('source.txt','original',f.harness.workspace.read('source.txt').hash);
 assert.equal((await apply('source.txt',ref)).ok,true);
 assert.equal(f.harness.workspace.read('source.txt').text,'changed');
});

test('a short reference from an apply receipt remains usable after a checkpoint', async t => {
  const f = fixture(); t.after(() => f.close());
  const applied = await f.harness.tools.execute('workspace_apply', {
    files: [{ path: 'created.mjs', expected_hash: null, content: 'export const value = 1;\n', edits: null }], checks: null,
  });
  assert.equal(applied.ok, true);
  const { hash, versionRef } = JSON.parse(applied.inline).data.files[0];
  assert.equal(versionRef, 'v:' + hash.slice(0, 12));
  f.harness.checkpoint('Continue after creating the module');
  assert.equal(f.session.working.length, 0);

  const register = () => f.harness.tools.execute('memory_save', {
    kind: 'decision', text: 'Preserve the public value export.', evidence: [applied.artifactId],
    files: [{ path: './created.mjs', hash: versionRef }], pinned: true, replaces: null,
  });
  assert.equal((await register()).ok, true);
  assert.equal(f.store.memories(f.session.id)[0]?.dependencies[0]?.hash, hash);
  f.harness.workspace.write('created.mjs', 'export const value = 2;\n', hash);
  assert.match((await register()).full, /VERSION_CONFLICT/);
});
