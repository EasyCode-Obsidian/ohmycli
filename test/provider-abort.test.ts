import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {OpenAIProvider} from '../src/provider.js';
import {configSchema} from '../src/config.js';
import type {ContextRequest} from '../src/types.js';

const request:ContextRequest={system:'test',snapshot:'{}',items:[],tools:[]};
for(const protocol of ['responses','chat'] as const)for(const completed of [false,true]){
 test(protocol+' preserves cancellation reason during '+(completed?'completed response drain':'partial response'),async t=>{
  const controller=new AbortController();
  const reason=new DOMException('Evaluation deadline reached','TimeoutError');
  let requests=0;
  const server=createServer(async(req,res)=>{
   for await(const _ of req){} requests++;
   res.setHeader('Content-Type','text/event-stream');
   const send=(value:unknown)=>res.write('data: '+JSON.stringify(value)+'\n\n');
   if(protocol==='responses'){
    send({type:'response.output_text.delta',delta:'partial'});
    if(completed)send({type:'response.completed',response:{status:'completed',output:[{type:'function_call',id:'fc_1',call_id:'c1',name:'file_read',arguments:'{}',status:'completed'}],usage:null}});
   }else{
    send({choices:[{index:0,delta:{content:'partial'},finish_reason:null}]});
    if(completed)send({choices:[{index:0,delta:{},finish_reason:'stop'}]});
   }
   // Keep the stream open: the request deadline, not EOF, terminates it.
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();}));
  const provider=new OpenAIProvider(configSchema.parse({provider:protocol,model:'test',baseURL:'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1'}),'test');
  let text='';let timer:ReturnType<typeof setTimeout>|undefined;
  t.after(()=>clearTimeout(timer));
  await assert.rejects(provider.generate(request,value=>{
   text+=value;
   timer??=setTimeout(()=>controller.abort(reason),30);
  },controller.signal),error=>error===reason);
  assert.equal(text,'partial');assert.equal(requests,1);
 });
}
