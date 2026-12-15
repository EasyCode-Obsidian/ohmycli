import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('explicit archive phrase search supplies real current session results before inference',async t=>{
 const f=fixture([reply('Found'),reply('Updated')]);t.after(()=>f.close());
 const text=JSON.stringify([{executable:'node',args:['-e','throw Error("not executed")'],cwd:'.',timeout_ms:10000}]);
 const suite=f.store.artifact(f.session.id,'verification commands',text);
 const other=f.store.createSession(f.provider.identity);f.store.artifact(other.id,'verification commands','FOREIGN');
 const results=()=>f.provider.requests.at(-1)!.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness archive search evidence.')).map(i=>JSON.parse((i as {text:string}).text.split('\n').slice(1).join('\n'))).at(-1);
 await f.harness.run('Search the archive for "verification commands". Review the result.');
 assert.ok(results());assert.equal(results().data[0].id,suite.id);assert.equal(results().data[0].text,text);assert.equal(results().data[0].complete,true);
 assert.ok(!JSON.stringify(results()).includes('FOREIGN'));
 const latest=f.store.artifact(f.session.id,'verification commands',text.replace('not executed','new verification'));
 await f.harness.run('Search the archive for "verification commands". Review the newer result.');
 assert.equal(results().data[0].id,latest.id);
 assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
 assert.equal(f.store.metrics(f.session.id)[0]!.cache?.compared,false);
});

test('archive presearch respects opt-out and complete explicit sentence',async t=>{
 for(const [text,on] of [['Search the archive for "verification commands".',false],['Do not search the archive for "verification commands".',true],['Example: Search the archive for "verification commands".',true],['Search the archive for verification commands.',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles:on});t.after(()=>f.close());
  await f.harness.run(text);
  assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_archive_search').length,0);
 }
});

test('Chinese archive phrase search supplies exact evidence and respects sentence boundaries',async t=>{
 for(const text of ['在归档中搜索“verification commands”。','先检查历史。在归档中搜索 "verification commands"。']){
  const f=fixture([reply('已找到')]);t.after(()=>f.close());
  const suite=f.store.artifact(f.session.id,'verification commands','original suite evidence');
  await f.harness.run(text);
  const notice=f.provider.requests[0]!.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness archive search evidence.'));
  assert.ok(notice?.kind==='notice');
  const result=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.equal(result.data[0].id,suite.id);assert.equal(result.data[0].text,suite.text);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tool_runs').get()!.n,0);
 }
 for(const [text,on] of [['不要在归档中搜索“verification commands”。',true],['示例：在归档中搜索“verification commands”。',true],['在归档中搜索“verification commands”。',false],['在归档中搜索“verification commands"。',true],['在归档中搜索 verification commands。',true]] as const){
  const f=fixture([reply('完成')],{preloadFiles:on});t.after(()=>f.close());
  await f.harness.run(text);
  assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_archive_search').length,0);
 }
});
