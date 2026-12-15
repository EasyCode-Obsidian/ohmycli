import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('bounded archive reads remain fresh across limits, sessions and rolled-back writes',t=>{
 const f=fixture();t.after(()=>f.close());
 const other=f.store.createSession('other');
 const a=f.store.artifact(f.session.id,'sample','first');
 assert.equal(f.store.boundedArtifactText(f.session.id,a.id,5),'first');
 assert.equal(f.store.boundedArtifactText(f.session.id,a.id,4),null);
 assert.equal(f.store.boundedArtifactText(other.id,a.id,100),null);
 // A previously missing record must become readable after insertion.
 assert.equal(f.store.boundedArtifactText(f.session.id,'later',100),null);
 f.store.db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?,?)').run('later',f.session.id,'sample','第二😀','hash','time');
 assert.equal(f.store.boundedArtifactText(f.session.id,'later',3),'第二😀');
 assert.equal(f.store.boundedArtifactText(f.session.id,'later',2),null);
 assert.throws(()=>f.store.transaction(()=>{
  f.store.db.prepare('UPDATE artifacts SET text=? WHERE id=?').run('changed',a.id);
  assert.equal(f.store.boundedArtifactText(f.session.id,a.id,7),'changed');
  throw new Error('rollback');
 }),/rollback/);
 assert.equal(f.store.boundedArtifactText(f.session.id,a.id,5),'first');
});
