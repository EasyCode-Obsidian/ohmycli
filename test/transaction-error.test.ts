import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
test('automatic rollback preserves original error and permits the next transaction',t=>{
 const f=fixture();t.after(()=>f.close());
 f.store.db.exec('CREATE TABLE rollback_probe(value INTEGER UNIQUE ON CONFLICT ROLLBACK)');
 assert.throws(()=>f.store.transaction(()=>{
  f.store.db.exec('INSERT INTO rollback_probe VALUES (1); INSERT INTO rollback_probe VALUES (1)');
 }),/UNIQUE constraint failed/);
 assert.equal(f.store.db.isTransaction,false);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM rollback_probe').get()!.n,0);
 f.store.transaction(()=>f.store.db.exec('INSERT INTO rollback_probe VALUES (2)'));
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM rollback_probe').get()!.n,1);
});
