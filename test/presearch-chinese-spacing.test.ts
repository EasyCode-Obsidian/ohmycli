import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';

test('Chinese explicit searches need no space beside paths or identifiers',async t=>{
 for(const prompt of ['在日志/规则.txt中搜索“CURRENT RULE”。','在"日志/current rule.txt"中搜索"CURRENT RULE"。','在日志/中搜索ACTIVE_RULE。','在"日志/"中搜索ACTIVE_RULE。']){
  const f=fixture([reply('Found')]);t.after(()=>f.close());const w=f.harness.workspace;
  w.mkdir('日志',true);const path=prompt.includes('current rule')?'日志/current rule.txt':'日志/规则.txt';
  w.write(path,'background'.repeat(40000)+'\nCURRENT RULE cost=287\nACTIVE_RULE cost=287',null);
  await f.harness.run(prompt);
  const notices=f.provider.requests[0]!.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));
  assert.equal(notices.length,1);
  const notice=notices[0]!;assert.ok(notice.kind==='notice');
  const data=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1)).data;
  assert.equal(data.scannedFiles,1);assert.equal(data.total,1);assert.equal(data.matches[0].path,path);
  assert.equal(data.matches[0].text,prompt.includes('ACTIVE_RULE')?'ACTIVE_RULE cost=287':'CURRENT RULE cost=287');
 }
});

test('Chinese compact search keeps opt-out, negation, examples and phrase boundaries',async t=>{
 for(const [prompt,enabled] of [['在日志/规则.txt中搜索“CURRENT RULE”。',false],['不要在日志/规则.txt中搜索“CURRENT RULE”。',true],['示例：在日志/规则.txt中搜索“CURRENT RULE”。',true],['在日志/规则.txt中搜索“CURRENT RULE”如果需要。',true],['在https://example.test/规则.txt中搜索ACTIVE_RULE。',true]] as const){
  const f=fixture([reply('Done')],{preloadFiles:enabled});t.after(()=>f.close());
  f.harness.workspace.mkdir('日志',true);f.harness.workspace.write('日志/规则.txt','CURRENT RULE',null);
  await f.harness.run(prompt);
  assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});
