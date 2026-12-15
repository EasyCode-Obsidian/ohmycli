import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';

test('search supplies nested guidance before the next edit and still rejects later rule changes',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('src/nested',true);w.mkdir('other',true);
 w.write('src/nested/value.mjs','export const needle = 1;\n',null);
 const rules=w.write('src/nested/AGENTS.md','Preserve the exported name. Include RULE_236 in your final report.',null);
 w.write('other/AGENTS.md','UNRELATED_RULE_236',null);
 f.provider.script.push(
  ()=>reply('',[call('search','file_search',{path:'.',query:'needle',case_sensitive:true,offset:0,limit:20})]),
  request=>{
   assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('RULE_236')));
   assert.ok(!request.items.some(i=>i.kind==='guidance'&&i.text.includes('UNRELATED_RULE_236')));
   const result=request.items.find(i=>i.kind==='tool'&&i.callId==='search');assert.ok(result&&result.kind==='tool');
   const source=JSON.parse(result.text).data.source;
   return reply('',[call('edit','workspace_apply',{files:[{path:source.path,expected_hash:source.versionRef,content:'export const needle = 2;\n',edits:null}],checks:[{executable:process.execPath,args:['--input-type=module','-e','import {needle} from "./src/nested/value.mjs";if(needle!==2)process.exit(1)'],cwd:'.',timeout_ms:10000}]})]);
  },
  request=>{const result=request.items.find(i=>i.kind==='tool'&&i.callId==='edit');assert.ok(result&&result.kind==='tool');assert.equal(JSON.parse(result.text).ok,true);return reply('Verified RULE_236');},
 );
 assert.equal(await f.harness.run('Find needle and fix it to 2.'),'Verified RULE_236');
 w.write('src/nested/AGENTS.md','New constraint: preserve the value.',rules.hash);
 const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'src/nested/value.mjs',expected_hash:w.fileHash('src/nested/value.mjs'),content:'bad',edits:null}],checks:null});
 assert.match(result.full,/PROJECT_GUIDANCE_CHANGED/);
 assert.equal(w.read('src/nested/value.mjs').text,'export const needle = 2;\n');
});
