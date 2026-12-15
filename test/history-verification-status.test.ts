import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {windowToolHistory} from '../src/history-window.js';
import {pendingCalls} from '../src/context.js';
import type {TurnItem} from '../src/types.js';

test('archived verification receipts preserve incomplete checks and file-change status',t=>{
 const f=fixture();t.after(()=>f.close());
 const data={verification:'failed',checksSkipped:1,checksRef:'suite-reference',completedPlanItems:[],
  files:[{path:'file.txt',hash:'a'.repeat(64),matchesRequestedContent:false,changedDuringChecks:true,diff:'evidence '.repeat(4000)}],
  checks:[{exitCode:0,signal:null,timedOut:false,aborted:true,outputLimitReached:true,stdout:'trace '.repeat(3000),stderr:''}]};
 const command={exitCode:0,signal:null,timedOut:false,aborted:false,outputLimitReached:true,stdout:'log '.repeat(3000)};
 const items:TurnItem[]=[];
 for(const [id,name,result] of [['apply','workspace_apply',data],['cmd','command_run',command]] as const){
  const original={ok:true,data:result};
  const artifact=f.store.artifact(f.session.id,name,JSON.stringify(original));
  items.push({kind:'assistant',reply:reply('',[call(id,name,{})])},{kind:'tool',callId:id,text:JSON.stringify({...original,artifactId:artifact.id})});
 }
 for(let i=0;i<4;i++)items.push({kind:'assistant',reply:reply('later '+i)});
 const before=JSON.stringify(items),windowed=windowToolHistory(items,f.harness.tokens,2000);
 assert.equal(windowed.outputs,2);assert.ok(windowed.savedTokens>=2048);
 assert.deepEqual(pendingCalls(windowed.items),[]);assert.equal(JSON.stringify(items),before);
 const read=(index:number)=>{const item=windowed.items[index];assert.ok(item?.kind==='tool');const r=JSON.parse(item.text);assert.equal(r.archived,true);return r;};
 const apply=read(1),cmd=read(3);
 assert.equal(apply.data.verification,'failed');assert.equal(apply.data.checksSkipped,1);
 assert.equal(apply.data.checksRef,'suite-reference');assert.deepEqual(apply.data.completedPlanItems,[]);
 assert.deepEqual(apply.data.checks,[{exitCode:0,signal:null,timedOut:false,aborted:true,outputLimitReached:true}]);
 assert.deepEqual(apply.data.files,[{path:'file.txt',hash:'a'.repeat(64),matchesRequestedContent:false,changedDuringChecks:true}]);
 assert.equal(cmd.data.outputLimitReached,true);assert.equal(cmd.data.aborted,false);
 assert.deepEqual(JSON.parse(f.store.getArtifact(f.session.id,apply.artifactId).text).data,data);
});
