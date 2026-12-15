import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './helpers.js';

test('failed long reproduction provides exact executable verification after edits',async t=>{
  const f=fixture([],{allowCommands:true});t.after(()=>f.close());
  writeFileSync(join(f.root,'value.txt'),'wrong');
  const command={executable:process.execPath,cwd:'.',timeout_ms:10000,args:['-e',
    'const fs=require("node:fs"),assert=require("node:assert/strict");'+
    'fs.appendFileSync("executions.txt","run\\n");console.log("diagnostic ".repeat(2000));'+
    'assert.equal(fs.readFileSync("value.txt","utf8"),"42");'+
    Array.from({length:20},(_,i)=>'assert.equal('+i+'+1,'+(i+1)+');').join('')]};
  const first=await f.harness.tools.execute('command_run',command);
  assert.equal(first.ok,false);
  const inline=JSON.parse(first.inline);assert.ok(inline.data,first.inline);
  const ref=inline.data.checksRef;assert.equal(typeof ref,'string');
  assert.deepEqual(JSON.parse(f.store.getArtifact(f.session.id,ref).text),[command]);
  for(const [content,passed] of [['42',true],['wrong',false]] as const){
    const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'value.txt',content,expected_hash:f.harness.workspace.fileHash('value.txt'),edits:null}],checks:ref});
    assert.equal(result.ok,passed,result.full);
    assert.equal(JSON.parse(result.full).data.verification,passed?'passed':'failed');
  }
  assert.equal(readFileSync(join(f.root,'executions.txt'),'utf8'),'run\nrun\nrun\n');
  const other=f.store.createSession(f.provider.identity);
  assert.throws(()=>f.store.getArtifact(other.id,ref),/Unknown artifact/);
});

test('short commands do not add reference overhead',async t=>{
  const f=fixture([],{allowCommands:true});t.after(()=>f.close());
  const result=await f.harness.tools.execute('command_run',{executable:process.execPath,args:['-e','process.exit(0)'],cwd:'.',timeout_ms:10000});
  assert.equal(result.ok,true);assert.equal(JSON.parse(result.full).data.checksRef,undefined);
});
