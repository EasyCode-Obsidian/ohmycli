import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('explicit quoted file and directory phrases are searched literally before inference',async t=>{
 const f=fixture([reply('Located'),reply('Rechecked')]);t.after(()=>f.close());
 f.harness.workspace.mkdir('logs',true);
 const phrase='CURRENT RULE [shipping]';
 f.harness.workspace.write('logs/rules.txt',phrase+' cost=287'+String.fromCharCode(10)+'CURRENT RULE shipping cost=999',null);
 const latest=()=>{
  const n=f.provider.requests.at(-1)!.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));
  assert.ok(n?.kind==='notice');return JSON.parse(n.text.slice(n.text.indexOf(String.fromCharCode(10))+1)).data;
 };
 await f.harness.run('Search logs/rules.txt for "'+phrase+'".');
 assert.equal(latest().total,1);assert.equal(latest().matches[0].text,phrase+' cost=287');
 f.harness.workspace.write('logs/rules.txt',phrase+' cost=300',f.harness.workspace.fileHash('logs/rules.txt'));
 await f.harness.run('在 logs/ 中搜索“'+phrase+'”。');
 assert.equal(latest().total,1);assert.equal(latest().matches[0].text,phrase+' cost=300');
});

test('quoted presearch preserves explicit boundaries and opt-out',async t=>{
 for(const [text,on] of [['Search rules.txt for "CURRENT RULE".',false],['Do not Search rules.txt for "CURRENT RULE".',true],['Example: Search rules.txt for "CURRENT RULE".',true],['不要在 rules.txt 中搜索“CURRENT RULE”。',true],['在 rules.txt 中搜索“CURRENT RULE"。',true],['Search rules.txt for "CURRENT RULE" only if needed.',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles:on});t.after(()=>f.close());
  f.harness.workspace.write('rules.txt','CURRENT RULE',null);await f.harness.run(text);
  assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});

test('explicit file searches scan beyond preload size and recheck external corrections',async t=>{
 const f=fixture([reply('Located'),reply('Rechecked')]);t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('logs',true);const body='background row'+String.fromCharCode(10);
 const old=body.repeat(22000)+'ACTIVE_RULE threshold=9100';w.write('logs/incident.txt',old,null);
 await f.harness.run('Search logs/incident.txt for ACTIVE_RULE.');
 const notices=()=>f.session.frame.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')).map(i=>JSON.parse((i as {text:string}).text.split(String.fromCharCode(10)).slice(1).join(String.fromCharCode(10))));
 const first=notices().at(-1);assert.ok(first);assert.equal(first.data.scannedFiles,1);assert.equal(first.data.total,1);assert.equal(first.data.matches[0].line,22001);assert.equal(first.data.matches[0].text,'ACTIVE_RULE threshold=9100');
 w.write('logs/incident.txt',old.replace('9100','9200'),w.fileHash('logs/incident.txt'));
 await f.harness.run('在 logs/incident.txt 中搜索 ACTIVE_RULE。');
 assert.equal(notices().at(-1).data.matches[0].text,'ACTIVE_RULE threshold=9200');
});

test('file search preloading preserves opt-out and explicit-sentence boundaries',async t=>{
 for(const [text,preloadFiles] of [['Search rules.txt for ACTIVE_RULE.',false],['不要在 rules.txt 中搜索 ACTIVE_RULE。',true],['Example: "Search rules.txt for ACTIVE_RULE."',true],['Search rules for ACTIVE_RULE.',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles});t.after(()=>f.close());f.harness.workspace.write('rules.txt','ACTIVE_RULE',null);
  await f.harness.run(text);assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});
