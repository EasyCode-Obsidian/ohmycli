import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AgentController} from '../src/controller.js';
import type {RunEvent} from '../src/types.js';
import {fixture} from './helpers.js';

test('first nonempty text notifies immediately while later deltas stay batched without history invalidation',async t=>{
 const f=fixture();const controller=new AgentController(f.store,f.config,()=>f.provider,f.session.id);
 t.after(async()=>{await controller.close();f.close();});
 t.mock.timers.enable({apis:['setTimeout']});
 const emit=(event:RunEvent)=>(controller as unknown as {event:(event:RunEvent)=>void}).event(event);
 const sessionId=f.session.id;
 const context={system:0,tools:0,required:0,working:0,history:0,total:0,softLimit:1000,hardLimit:2000};
 emit({type:'model_start',sessionId,round:1,context});
 const revision=controller.dataRevision,seen:string[]=[];
 controller.subscribe(()=>seen.push(controller.liveText.get(sessionId)??''));
 emit({type:'text',sessionId,text:''});assert.deepEqual(seen,[]);
 assert.equal(controller.progress.get(sessionId)?.phase,'thinking');
 emit({type:'text',sessionId,text:'首'});assert.deepEqual(seen,['首']);
 assert.equal(controller.progress.get(sessionId)?.phase,'streaming');
 assert.equal(controller.dataRevision,revision);
 for(const text of ['字','🙂','完整'])emit({type:'text',sessionId,text});
 assert.deepEqual(seen,['首']);
 t.mock.timers.tick(50);assert.deepEqual(seen,['首','首字🙂完整']);
 assert.equal(controller.dataRevision,revision);
 emit({type:'model_start',sessionId,round:2,context});seen.length=0;
 emit({type:'text',sessionId,text:'下一轮'});assert.deepEqual(seen,['下一轮']);
});
