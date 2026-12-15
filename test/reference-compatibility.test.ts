import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

test('legacy and compact evidence references coexist and remain session scoped', async t => {
  const f = fixture(); t.after(() => f.close());
  const legacy = 'artifact_12345678-1234-4234-8234-123456789abc';
  const old = f.store.artifact(f.session.id, 'old evidence', 'Preserve the public export.');
  f.store.db.prepare('UPDATE artifacts SET id=? WHERE id=?').run(legacy, old.id);
  const current = f.store.artifact(f.session.id, 'new evidence', 'Numeric sorting is required.');
  const saved = await f.harness.tools.execute('memory_save', { kind: 'decision',
    text: 'Use numeric sorting and preserve the public export.', evidence: [legacy, current.id],
    files: [], pinned: true, replaces: null, handoff: 'Implement and verify.' });
  assert.equal(saved.ok, true, saved.full);
  const memory = f.store.memories(f.session.id)[0]!;
  assert.deepEqual(memory.evidence, [legacy, current.id]);
  for (const id of memory.evidence) {
    assert.equal((await f.harness.tools.execute('artifact_read', { id, offset: 0, limit: 2000 })).ok, true);
  }
  const other = f.store.createSession('other');
  assert.throws(() => f.store.getArtifact(other.id, current.id), /Unknown artifact/);
  assert.equal(f.store.getSession(f.session.id).state.handoff, 'Implement and verify.');
});
