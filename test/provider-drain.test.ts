import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {OpenAIProvider} from '../src/provider.js';
import {configSchema} from '../src/config.js';

test('serial streamed requests reuse a drained connection after synchronous work',async t=>{
 let connections=0;const bodies:string[]=[];
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));bodies.push(Buffer.concat(chunks).toString());
  res.setHeader('Content-Type','text/event-stream');
  const event=(x:unknown)=>'data: '+JSON.stringify(x)+String.fromCharCode(10,10);
  res.write(event({type:'response.output_text.delta',delta:'ok'}));await delay(40);
  res.end(event({type:'response.completed',response:{id:'r',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'ok',annotations:[]}]}],usage:{input_tokens:1,output_tokens:1}}}));
 });
 server.on('connection',()=>connections++);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();}));
 const p=new OpenAIProvider(configSchema.parse({provider:'responses',model:'local',baseURL:'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1'}),'local');
 const abort=new AbortController(),reason=new Error('cancel before dispatch');abort.abort(reason);
 await assert.rejects(p.generate({system:'same',snapshot:'{}',items:[],tools:[]},undefined,abort.signal),error=>error===reason);
 assert.equal(bodies.length,0);
 for(let i=0;i<3;i++){const r=await p.generate({system:'same',snapshot:'{}',items:[],tools:[]});assert.equal(r.text,'ok');assert.ok(r.usage.reported);
  const until=performance.now()+20;while(performance.now()<until){}
 }
 assert.equal(connections,1);assert.equal(new Set(bodies).size,1);
});
