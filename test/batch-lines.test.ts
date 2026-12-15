import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {Harness} from '../src/harness.js';

test('range schema activates from substantial source evidence and persists across checkpoints and resume',async t=>{
 const f=fixture();t.after(()=>f.close());
 const advertised=()=>f.harness.context.prepare(f.session,f.harness.tools.definitions()).request.tools;
 const ranges=(tools:ReturnType<typeof advertised>)=>JSON.stringify(tools.find(tool=>tool.name==='workspace_apply')!.parameters).includes('delete_count');
 assert.equal(ranges(advertised()),false);
 f.harness.workspace.write('small.mjs','export const value = 1;\n',null);
 f.harness.context.primeFiles('Inspect small.mjs');assert.equal(ranges(advertised()),false);
 f.harness.workspace.write('log.txt','log evidence '.repeat(30)+'\n'.repeat(100),null);
 await f.harness.tools.execute('file_read',{path:'log.txt',start_line:null,end_line:null,offset:null,limit:null});
 assert.equal(ranges(advertised()),false);
 const source=Array.from({length:40},(_,i)=>'export const value'+i+' = "preserve public value";').join('\n');
 f.harness.workspace.write('large.mjs',source,null);
 await f.harness.tools.execute('file_read',{path:'large.mjs',start_line:null,end_line:null,offset:null,limit:null});
 const enabled=advertised();assert.equal(ranges(enabled),true);
 assert.equal(advertised(),enabled);
 f.harness.checkpoint('continue');assert.equal(ranges(advertised()),true);
 const session=f.store.getSession(f.session.id);
 const resumed=new Harness(f.store,f.config,f.provider,session);
 assert.equal(ranges(resumed.context.prepare(session,resumed.tools.definitions()).request.tools),true);
});

test('batch ranges preserve surrounding bytes, compose in order and run checks',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 const file=f.harness.workspace.write('code.txt','\uFEFFkeep\r\nold\r\nlast',null);
 const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'code.txt',expected_hash:file.hash,content:null,edits:[
  {start_line:2,delete_count:1,new_text:'new\r\nextra\r\n'},
  {old_text:'extra',new_text:'checked',expected_count:1},
  {start_line:5,delete_count:0,new_text:'!'},
 ]}],checks:[{executable:process.execPath,args:['-e','if(require("node:fs").readFileSync("code.txt","utf8")!=="\\uFEFFkeep\\r\\nnew\\r\\nchecked\\r\\nlast!")process.exit(1)'],cwd:'.',timeout_ms:10000}]});
 assert.equal(result.ok,true,result.full);
 assert.equal(JSON.parse(result.full).data.verification,'passed');
 assert.equal(f.harness.workspace.read('code.txt').text,'\uFEFFkeep\r\nnew\r\nchecked\r\nlast!');
 assert.match(JSON.parse(result.full).data.files[0].diff,/checked/);
});

test('stale versions and invalid later ranges stop the whole batch before writes',async t=>{
 const f=fixture();t.after(()=>f.close());
 const first=f.harness.workspace.write('first.txt','keep\n',null);
 const second=f.harness.workspace.write('second.txt','old\n',null);
 for(const failure of ['range','stale']){
  const result=await f.harness.tools.execute('workspace_apply',{files:[
   {path:'first.txt',expected_hash:first.hash,content:'changed',edits:null},
   {path:'second.txt',expected_hash:failure==='stale'?'f'.repeat(64):second.hash,content:null,edits:[{start_line:1,delete_count:failure==='range'?3:1,new_text:'new\n'}]},
  ],checks:null});
  assert.equal(result.ok,false);assert.match(result.full,failure==='range'?/INVALID_RANGE/:/VERSION_CONFLICT/);
  assert.equal(f.harness.workspace.read('first.txt').text,'keep\n');
  assert.equal(f.harness.workspace.read('second.txt').text,'old\n');
 }
});
