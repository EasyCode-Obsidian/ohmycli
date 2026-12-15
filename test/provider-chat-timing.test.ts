import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OpenAIProvider} from '../src/provider.js';
import {configSchema} from '../src/config.js';

test('Chat first token ignores empty text and tool metadata until actual content',async t=>{
 let clock=0;t.mock.method(performance,'now',()=>clock);
 const provider=new OpenAIProvider(configSchema.parse({provider:'chat',model:'test',baseURL:'http://localhost/v1'}),'local');
 const chunk=(delta:unknown,finish_reason:string|null=null)=>({choices:[{index:0,delta,finish_reason}]});
 for(const kind of ['text','arguments'] as const){
  clock=0;
  t.mock.method(provider.client.chat.completions,'create',async()=>({async *[Symbol.asyncIterator](){
   clock=10;yield chunk(kind==='text'?{role:'assistant',content:''}:{role:'assistant'});
   clock=20;yield chunk({reasoning_content:'opaque private data'});
   if(kind==='arguments'){clock=30;yield chunk({tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'file_read',arguments:''}}]});}
   clock=100;yield chunk(kind==='text'?{content:'ready'}:{tool_calls:[{index:0,function:{arguments:'{"path":"a.txt"}'}}]});
   clock=120;yield chunk({},kind==='text'?'stop':'tool_calls');
  }}));
  const visible:string[]=[];
  const result=await provider.generate({system:'rules',snapshot:'{}',items:[],tools:[]},text=>visible.push(text));
  assert.equal(result.firstTokenMs,100);
  assert.deepEqual(visible,kind==='text'?['ready']:[]);
  assert.equal(result.replay[0]?.reasoning_content,'opaque private data');
  assert.deepEqual(result.calls,kind==='text'?[]:[{id:'call_1',name:'file_read',arguments:'{"path":"a.txt"}'}]);
 }
});

test('Chat stream with no nonempty text or arguments has unknown first token',async t=>{
 const provider=new OpenAIProvider(configSchema.parse({provider:'chat',model:'test',baseURL:'http://localhost/v1'}),'local');
 t.mock.method(provider.client.chat.completions,'create',async()=>({async *[Symbol.asyncIterator](){
  yield {choices:[{index:0,delta:{role:'assistant',content:''},finish_reason:null}]};
  yield {choices:[{index:0,delta:{},finish_reason:'stop'}]};
 }}));
 const visible:string[]=[];
 const result=await provider.generate({system:'rules',snapshot:'{}',items:[],tools:[]},text=>visible.push(text));
 assert.equal(result.firstTokenMs,null);assert.deepEqual(visible,[]);assert.equal(result.text,'');
});
