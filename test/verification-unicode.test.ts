import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toolOutput} from '../src/tool-output.js';
import {TokenCounter} from '../src/tokens.js';
test('successful verification tail preserves valid Unicode and exact omission count',()=>{
 const tokens=new TokenCounter();
 const stdout='prefix'.repeat(100)+'😀'+'x'.repeat(499);
 const result={ok:true,data:{files:[],verification:'passed',checks:[{exitCode:0,stdout,stderr:'',timedOut:false,aborted:false,outputLimitReached:false}]}};
 const projected=JSON.parse(toolOutput('workspace_apply',result,'artifact_test',tokens,1400,{},[]));
 const log=projected.data.checks[0];
 assert.equal(log.stdout.isWellFormed(),true);
 assert.ok(stdout.endsWith(log.stdout));
 assert.equal(log.logExcerpt.stdoutOmittedCharacters,stdout.length-log.stdout.length);
 assert.ok(log.stdout.length<=500);
 assert.equal(result.data.checks[0]!.stdout,stdout);
});
