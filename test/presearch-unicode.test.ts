import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('explicit Unicode file and directory searches retain literal paths and fresh evidence',async t=>{
 const paths=['日志/规则.txt','café/état.txt','cafe'+String.fromCharCode(769)+'/规则.数据'];
 for(const path of paths){
  const f=fixture([reply('Found'),reply('Fresh')]);t.after(()=>f.close());
  const directory=path.slice(0,path.lastIndexOf('/')+1);f.harness.workspace.mkdir(directory,true);
  const w=f.harness.workspace,phrase='CURRENT RULE [shipping]';
  w.write(path,'background trace'.repeat(25000)+String.fromCharCode(10)+phrase+' cost=287',null);
  const latest=()=>{const n=f.provider.requests.at(-1)!.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));assert.ok(n?.kind==='notice');return JSON.parse(n.text.slice(n.text.indexOf(String.fromCharCode(10))+1)).data;};
  await f.harness.run('Search '+path+' for "'+phrase+'".');
  assert.equal(latest().total,1);assert.equal(latest().matches[0].path,path);assert.equal(latest().matches[0].text,phrase+' cost=287');
  w.write(path,'ACTIVE_RULE cost=300',w.fileHash(path));
  await f.harness.run('在 '+directory+' 中搜索 ACTIVE_RULE。');
  assert.equal(latest().total,1);assert.equal(latest().matches[0].path,path);assert.equal(latest().matches[0].text,'ACTIVE_RULE cost=300');
 }
});

test('Unicode presearch keeps explicit sentence requirements and preload opt-out',async t=>{
 for(const [text,on] of [['Search 日志/规则.txt for ACTIVE_RULE.',false],['不要在 日志/规则.txt 中搜索 ACTIVE_RULE。',true],['Example: Search 日志/规则.txt for "ACTIVE_RULE".',true],['Search https://example.test/规则.txt for ACTIVE_RULE.',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles:on});t.after(()=>f.close());
  f.harness.workspace.mkdir('日志',true);f.harness.workspace.write('日志/规则.txt','ACTIVE_RULE',null);
  await f.harness.run(text);assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});
