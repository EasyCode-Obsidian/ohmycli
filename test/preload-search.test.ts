import {test} from 'node:test';import assert from 'node:assert/strict';import {writeFileSync} from 'node:fs';import {join} from 'node:path';import {fixture,reply} from './helpers.js';
test('explicit bounded search observes new files before inference and records real coverage',async t=>{
 const f=fixture([request=>{
  const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));
  assert.ok(notice&&notice.kind==='notice');const result=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.equal(result.ok,true);assert.equal(result.data.total,2);assert.equal(result.data.nextOffset,null);
  assert.ok(result.data.matches.some((m:{path:string})=>m.path==='docs/new.txt'));return reply('Checked');
 }]);t.after(()=>f.close());f.harness.workspace.mkdir('docs',true);
 f.harness.workspace.write('docs/old.txt','ACTIVE_SPEC old',null);
 await f.harness.tools.execute('file_read',{path:'docs/old.txt'});
 writeFileSync(join(f.root,'docs/new.txt'),'ACTIVE_SPEC corrected');
 await f.harness.run('Inspect rules. Search docs/ for ACTIVE_SPEC.');
 const events=f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search');assert.equal(events.length,1);
 assert.equal(f.session.frame.items.filter(i=>i.kind==='assistant').length,1);
});
test('search preload respects opt-out and does not infer searches from arbitrary prose',async t=>{
 for(const [text,preloadFiles] of [['Search docs/ for ACTIVE_SPEC.',false],['Perhaps search somewhere for rules',true]] as const){
  const f=fixture([r=>{assert.ok(!r.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')));return reply('Done');}],{preloadFiles});t.after(()=>f.close());
  await f.harness.run(text);assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
 }
});
test('automatic search leaves oversized directories to normal retrieval',async t=>{
 const f=fixture([r=>{assert.ok(!r.items.some(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.')));return reply('Search explicitly if needed');}]);t.after(()=>f.close());
 f.harness.workspace.mkdir('docs',true);
 for(let i=0;i<129;i++)writeFileSync(join(f.root,'docs',i+'.txt'),'ACTIVE_SPEC');
 await f.harness.run('Search docs/ for ACTIVE_SPEC.');
 assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,0);
});
test('Chinese explicit directory search supplies real evidence without triggering negated or quoted prose',async t=>{
 for(const [text,expected] of [
  ['在 main/ 中搜索 Shipping。',true],
  ['修复运费。在 main/ 搜索 Shipping。保持接口。',true],
  ['不要在 main/ 中搜索 Shipping。',false],
  ['示例：“在 main/ 中搜索 Shipping。”',false],
 ] as const){
  const f=fixture([r=>{
   const notice=r.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness search evidence.'));
   assert.equal(Boolean(notice),expected);
   if(notice?.kind==='notice'){
    const result=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
    assert.equal(result.ok,true);assert.equal(result.data.total,1);
    assert.equal(result.data.matches[0].path,'main/rates.go');
   }
   return reply('Checked');
  }]);t.after(()=>f.close());f.harness.workspace.mkdir('main',true);
  f.harness.workspace.write('main/rates.go','package pricing\nfunc Shipping(cents int) int {return 419}\n',null);
  await f.harness.run(text);
  assert.equal(f.store.events(f.session.id,0,1000).filter(e=>e.kind==='preloaded_search').length,expected?1:0);
 }
});
