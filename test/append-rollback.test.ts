import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {pendingCalls} from '../src/context.js';

test('failed assistant persistence cannot leak an uncommitted call into final session save',async t=>{
 const f=fixture([reply('persist-fail',[call('never-started','file_create',{path:'unexpected.txt',content:'x'})])]);
 t.after(()=>f.close());
 // Fail after the event insert, while saving the frame, and let SQLite roll
 // the whole transaction back. Finalization must save the previous frame.
 f.store.db.exec(`CREATE TRIGGER reject_frame BEFORE UPDATE ON sessions
 WHEN instr(NEW.data, 'persist-fail') > 0
 BEGIN SELECT RAISE(ROLLBACK, 'injected frame persistence failure'); END`);
 await assert.rejects(f.harness.run('Create the requested file'),/injected frame persistence failure/);
 assert.equal(f.store.db.isTransaction,false);
 assert.deepEqual(pendingCalls(f.session.frame.items),[]);
 assert.equal(f.session.frame.items.some(i=>i.kind==='assistant'),false);
 assert.equal(f.store.historyItems(f.session.id).some(i=>i.kind==='assistant'),false);
 assert.equal(f.store.getSession(f.session.id).status,'failed');
 assert.deepEqual(f.store.getSession(f.session.id).frame.items,f.session.frame.items);
 assert.equal(f.harness.workspace.fileHash('unexpected.txt'),null);
 assert.equal(f.store.toolRun(f.session.id,'never-started'),null);
 assert.equal(f.store.metrics(f.session.id).length,1,'Completed API usage remains recorded');
 f.store.db.exec('DROP TRIGGER reject_frame');
 f.provider.script.push(reply('resumed'));
 assert.equal(await f.harness.run(null),'resumed');
 assert.equal(f.store.getSession(f.session.id).status,'idle');
 assert.equal(f.store.historyItems(f.session.id).filter(i=>i.kind==='assistant').length,1);
});
