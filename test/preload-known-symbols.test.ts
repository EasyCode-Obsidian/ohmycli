import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {ContextManager} from '../src/context.js';
const nl=String.fromCharCode(10);
test('Python top-level definitions locate fresh continuation source, excluding nested methods',async t=>{
 const f=fixture();t.after(()=>f.close());
 const old=['def subtotal(lines):','    return sum(x["price"] * x["quantity"] for x in lines)','async def shipping(cents):','    return 419','class Details:','    def nested(self): pass','    def hidden(self): pass',''].join(nl);
 const file=f.harness.workspace.write('billing.py',old,null);
 await f.harness.tools.execute('file_read',{path:'billing.py'});
 f.harness.checkpoint('continue');
 const current=old.replace('419','287');f.harness.workspace.write('billing.py',current,file.hash);
 f.harness.context.primeKnownFiles(f.session,'Update nested and hidden');
 const noMatch=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 assert.equal(noMatch.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence')).length,0);
 f.harness.context.primeKnownFiles(f.session,'Update shipping and preserve subtotal');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');
 const entries=JSON.parse(notice.text.slice(notice.text.indexOf(nl)+1));
 assert.equal(entries.length,1);assert.equal(entries[0].content,current);
 assert.equal(entries[0].hash,f.harness.workspace.read('billing.py').hash);
});
test('two mentioned observed exports locate current bytes after checkpoint and external change',async t=>{
 const f=fixture();t.after(()=>f.close());
 const old='export function shipping(){return 419;}'+nl+'export function subtotal(){return 2;}'+nl;
 const file=f.harness.workspace.write('policy.mjs',old,null);
 await f.harness.tools.execute('file_read',{path:'policy.mjs'});
 f.harness.checkpoint('continue');
 const current=old.replace('419','287');f.harness.workspace.write('policy.mjs',current,file.hash);
 f.harness.workspace.write('AGENTS.md','Preserve caller inputs.',null);
 const text='Update shipping and subtotal according to the new rule.';
 const baseline=new ContextManager(f.store,f.harness.workspace,f.harness.tokens,f.config);
 baseline.primeFiles(text);
 assert.equal(baseline.prepare(structuredClone(f.session),f.harness.tools.definitions()).request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence')).length,0);
 f.harness.context.primeFiles(text);f.harness.context.primeKnownFiles(f.session,text);
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice?.kind==='notice');const entries=JSON.parse(notice.text.slice(notice.text.indexOf(nl)+1));
 assert.equal(entries.length,1);assert.equal(entries[0].content,current);assert.equal(entries[0].hash,f.harness.workspace.read('policy.mjs').hash);
 assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Preserve caller inputs.')));
});
test('single, unrelated or ambiguous symbols do not preload; explicit paths keep priority',t=>{
 const f=fixture();t.after(()=>f.close());
 const excerpt='export const subtotal = 1;'+nl+'export const shipping = 2;'+nl;
 for(const path of ['a.mjs','b.mjs','c.mjs','secrets.mjs']){
  const file=f.harness.workspace.write(path,excerpt,null);
  f.session.working.push({id:path,artifactId:'unused',label:path,excerpt,dependencies:[{path,hash:file.hash}],stale:true});
 }
 const paths=(text:string)=>{
  f.harness.context.primeFiles(text);f.harness.context.primeKnownFiles(f.session,text);
  const r=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notices=r.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  return notices.flatMap(i=>i.kind==='notice'?JSON.parse(i.text.slice(i.text.indexOf(nl)+1)):[]).map(e=>e.path);
 };
 assert.deepEqual(paths('Inspect shipping only'),[]);
 assert.deepEqual(paths('Inspect shippingElse and subtotalElse'),[]);
 assert.deepEqual(paths('Revise subtotal and shipping'),[]);
 const count=f.session.frame.items.length;
 paths('Inspect c.mjs; preserve shipping and subtotal');
 const added=f.session.frame.items.slice(count).filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.equal(added.length,1);const item=added[0]!;assert.ok(item.kind==='notice');
 assert.deepEqual(JSON.parse(item.text.slice(item.text.indexOf(nl)+1)).map((e:{path:string})=>e.path),['c.mjs']);
});
