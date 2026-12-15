import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('explicit double-quoted search paths retain spaces and current file evidence',async t=>{
 const f=fixture([reply('Found'),reply('Fresh')]);t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('事件 logs',true);
 const path='事件 logs/current rule.txt',phrase='CURRENT RULE [shipping]';
 w.write(path,'background'.repeat(40000)+String.fromCharCode(10)+phrase+' cost=287',null);
 w.write('rule.txt',phrase+' wrong suffix=999',null);
 const latest=()=>{const n=f.provider.requests.at(-1)!.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));assert.ok(n?.kind==='notice');return JSON.parse(n.text.slice(n.text.indexOf(String.fromCharCode(10))+1)).data;};
 await f.harness.run('Search "'+path+'" for "'+phrase+'".');
 assert.equal(latest().scannedFiles,1);assert.equal(latest().total,1);assert.equal(latest().matches[0].path,path);assert.equal(latest().matches[0].text,phrase+' cost=287');
 w.write(path,'ACTIVE_RULE cost=300',w.fileHash(path));
 await f.harness.run('在 "事件 logs/" 中搜索 ACTIVE_RULE。');
 assert.equal(latest().scannedFiles,1);assert.equal(latest().matches[0].path,path);assert.equal(latest().matches[0].text,'ACTIVE_RULE cost=300');
});

test('quoted path searches preserve explicit boundaries and opt-out',async t=>{
 for(const [text,on] of [['Search "事件 logs/current rule.txt" for "CURRENT RULE".',false],['Do not Search "事件 logs/current rule.txt" for "CURRENT RULE".',true],['Example: Search "事件 logs/current rule.txt" for ACTIVE_RULE.',true],['在 "事件 logs/current rule.txt 中搜索 ACTIVE_RULE。',true],['Search "事件 logs/current rule.txt" for "CURRENT RULE" only if necessary.',true],['Search "https://example.test/current rule.txt" for ACTIVE_RULE.',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles:on});t.after(()=>f.close());f.harness.workspace.mkdir('事件 logs',true);f.harness.workspace.write('事件 logs/current rule.txt','CURRENT RULE',null);
  await f.harness.run(text);assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});
