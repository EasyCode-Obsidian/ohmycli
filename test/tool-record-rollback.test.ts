import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {pendingCalls} from '../src/context.js';

for(const batch of [false,true])test('failed tool-result transaction restores frame and counters: '+(batch?'parallel reads':'mutation'),async t=>{
 const calls=batch?[call('read-a','path_stat',{path:'.'}),call('read-b','directory_list',{path:'.',recursive:false,offset:null,limit:null})]
  :[call('create-once','file_create',{path:'created.txt',content:'written once'})];
 const f=fixture([reply('',calls)]);t.after(()=>f.close());
 // Runs are saved after all result/frame inserts, so the rollback covers the entire batch.
 f.store.db.exec("CREATE TRIGGER reject_tool_count BEFORE UPDATE ON runs WHEN json_extract(NEW.data,'$.toolCalls') > 0 BEGIN SELECT RAISE(ROLLBACK,'injected tool record failure'); END");
 let executed=0,ended=0;
 const execute=f.harness.tools.execute.bind(f.harness.tools);
 f.harness.tools.execute=async (...args)=>{executed++;return execute(...args);};
 await assert.rejects(f.harness.run('Perform the requested operations',{onTool:()=>ended++}),/injected tool record failure/);
 assert.equal(f.store.db.isTransaction,false);
 assert.equal(executed,calls.length);
 assert.equal(ended,0,'No committed-result event should escape');
 assert.equal(f.session.frame.items.filter(i=>i.kind==='tool').length,0);
 assert.equal(f.store.historyItems(f.session.id).filter(i=>i.kind==='tool').length,0);
 assert.equal(f.store.events(f.session.id,0,10000).filter(e=>e.kind==='tool_result').length,0);
 assert.equal(f.store.runs(f.session.id)[0]!.toolCalls,0);
 assert.equal(f.store.runs(f.session.id)[0]!.status,'failed');
 assert.deepEqual(f.store.getSession(f.session.id).frame.items,f.session.frame.items);
 assert.deepEqual(pendingCalls(f.session.frame.items).map(c=>c.id),calls.map(c=>c.id));
 for(const c of calls)assert.equal(f.store.toolRun(f.session.id,c.id)?.status,'started');
 if(!batch)assert.equal(f.harness.workspace.read('created.txt').text,'written once','Real filesystem mutation is not rolled back');
 assert.equal(f.store.metrics(f.session.id).length,1,'API usage remains recorded');
 f.store.db.exec('DROP TRIGGER reject_tool_count');
 f.provider.script.push(reply('Recovered; inspect the uncertain operations before further edits.'));
 await f.harness.run(null);
 assert.equal(executed,calls.length,'Continue must not rerun uncertain operations');
 assert.deepEqual(pendingCalls(f.session.frame.items),[]);
 const recovered=f.session.frame.items.filter(i=>i.kind==='tool');
 assert.ok(recovered.every(i=>JSON.parse(i.text).error.code==='INTERRUPTED_TOOL'));
});
