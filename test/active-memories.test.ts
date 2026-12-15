import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import type {Memory} from '../src/types.js';

test('active memory projection preserves order, stale evidence, updates and rollback',t=>{
 const f=fixture();t.after(()=>f.close());
 const other=f.store.createSession('other');
 const make=(id:string,active:boolean,stale:boolean,sessionId=f.session.id):Memory=>({id,sessionId,kind:'fact',text:'evidence '+id,evidence:[],dependencies:[],pinned:true,active,stale,createdAt:'2026-01-01'});
 const values=[make('old',false,false),make('stale',true,true),make('fresh',true,false),make('foreign',true,false,other.id)];
 values.forEach(m=>f.store.saveMemory(m));
 assert.deepEqual(f.store.activeMemories(f.session.id),f.store.memories(f.session.id).filter(m=>m.active));
 assert.deepEqual(f.store.activeMemories(f.session.id,false),[values[2]]);
 f.store.saveMemory({...values[0]!,active:true});
 assert.deepEqual(f.store.activeMemories(f.session.id,false).map(m=>m.id),['old','fresh']);
 assert.throws(()=>f.store.transaction(()=>{
  f.store.saveMemory({...values[2]!,active:false});
  assert.deepEqual(f.store.activeMemories(f.session.id,false).map(m=>m.id),['old']);
  throw new Error('rollback');
 }),/rollback/);
 assert.deepEqual(f.store.activeMemories(f.session.id,false).map(m=>m.id),['old','fresh']);
 f.harness.checkpoint();
 assert.deepEqual(JSON.parse(f.session.frame.snapshot).pinnedMemories.map((m:Memory)=>m.id),['old','stale','fresh']);
 assert.equal(f.store.getMemory(f.session.id,'stale').stale,true);
 // Older JSON without a stale flag was included by the previous !m.stale filter.
 f.store.db.prepare("UPDATE memories SET data=json_remove(data,'$.stale') WHERE id=?").run('fresh');
 assert.deepEqual(f.store.activeMemories(f.session.id,false),f.store.memories(f.session.id).filter(m=>m.active&&!m.stale));
});
