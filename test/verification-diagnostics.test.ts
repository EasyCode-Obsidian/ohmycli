import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('failed batch verification exposes the initial cause and final status without rereading its archive',async t=>{
 const f=fixture([],{allowCommands:true});t.after(()=>f.close());
 const stderr='RangeError: unsupported invoice currency\n'+' at evaluate (invoice.mjs:10:2)\n'.repeat(80)+'FINAL_FAILURE_719';
 const result=await f.harness.tools.execute('workspace_apply',{
  files:[{path:'invoice.mjs',expected_hash:null,content:'export const value=1;\n',edits:null}],
  checks:[{executable:process.execPath,args:['-e','process.stderr.write('+JSON.stringify(stderr)+');process.exitCode=1'],cwd:'.',timeout_ms:10000},
   {executable:process.execPath,args:['-e','require("node:fs").writeFileSync("must-not-run.txt","bad")'],cwd:'.',timeout_ms:10000}],
 });
 const receipt=JSON.parse(result.inline),check=receipt.data.checks[0];
 assert.equal(receipt.data.verification,'failed');assert.equal(check.exitCode,1);
 assert.equal(receipt.data.checksSkipped,1);
 assert.match(check.stderr,/^RangeError: unsupported invoice currency/);
 assert.match(check.stderr,/FINAL_FAILURE_719$/);
 assert.ok(check.stderr.length<=500);
 const marker='\n[... archived output omitted ...]\n';
 assert.equal(check.logExcerpt.stderrOmittedCharacters,stderr.length-(check.stderr.length-marker.length));
 assert.equal(JSON.parse(result.full).data.checks[0].stderr,stderr);
 assert.ok(f.harness.tokens.count(result.inline)<=f.config.inlineToolTokens);
 assert.throws(()=>f.harness.workspace.stat('must-not-run.txt'),{code:'ENOENT'});
});
