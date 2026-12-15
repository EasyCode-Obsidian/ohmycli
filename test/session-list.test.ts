import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('session summaries preserve legacy defaults, archive filtering, ordering and current updates',t=>{
 const f=fixture();t.after(()=>f.close());
 const legacy=f.store.createSession('legacy'),archived=f.store.createSession('archived');
 const old=structuredClone(legacy) as unknown as Record<string,unknown>;
 for(const key of ['title','archived','status','profile'])delete old[key];
 old.state={...legacy.state,focus:'中文🙂'.repeat(30)};
 f.store.db.prepare('UPDATE sessions SET data=?,updated_at=? WHERE id=?').run(JSON.stringify(old),'2020-01-01',legacy.id);
 archived.archived=true;archived.title='';archived.status='interrupted';
 f.store.saveSession(archived);
 const expected=(includeArchived:boolean)=>f.store.db.prepare('SELECT id,updated_at FROM sessions ORDER BY updated_at DESC').all().map(row=>{
  const s=f.store.getSession(row.id as string);
  return {id:row.id,updatedAt:row.updated_at,focus:s.state.focus,title:s.title,archived:s.archived,status:s.status};
 }).filter(s=>includeArchived||!s.archived);
 assert.deepEqual(f.store.sessions(),expected(false));assert.deepEqual(f.store.sessions(true),expected(true));
 archived.title='renamed';archived.archived=false;f.store.saveSession(archived);
 assert.deepEqual(f.store.sessions(),expected(false));
 const normalized=f.store.getSession(legacy.id);assert.equal(normalized.title,normalized.state.focus.slice(0,60));
});
