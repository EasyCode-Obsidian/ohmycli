import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
test('history total index reflects writes and rollback while preserving session event order',t=>{
 const f=fixture();t.after(()=>f.close());
 const other=f.store.createSession(f.provider.identity);
 const a=f.store.event(f.session.id,'notice',{text:'first'},50);
 f.store.event(other.id,'notice',{text:'other'},900);
 const b=f.store.event(f.session.id,'notice',{text:'second'},3);
 assert.equal(f.store.historyTokenEstimate(f.session.id),53);
 assert.throws(()=>f.store.transaction(()=>{f.store.event(f.session.id,'notice',{},200);throw new Error('rollback');}),/rollback/);
 assert.equal(f.store.historyTokenEstimate(f.session.id),53);
 assert.deepEqual(f.store.events(f.session.id).map(e=>e.id),[a,b]);
 assert.deepEqual(f.store.recentEvents(f.session.id).map(e=>e.id),[a,b]);
 assert.equal(f.store.historyTokenEstimate(other.id),900);
});
