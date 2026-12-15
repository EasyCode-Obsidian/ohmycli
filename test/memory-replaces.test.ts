import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('omitted replacement saves a separate memory while explicit replacement remains validated',async t=>{
 const f=fixture();t.after(()=>f.close());
 const args={kind:'decision',text:'Keep the existing interface',evidence:[],files:[],pinned:true};
 assert.equal((await f.harness.tools.execute('memory_save',args)).ok,true);
 const first=f.store.memories(f.session.id)[0]!;
 assert.equal((await f.harness.tools.execute('memory_save',{...args,text:'Additional decision'})).ok,true);
 assert.equal(f.store.getMemory(f.session.id,first.id).active,true);
 const count=f.store.memories(f.session.id).length;
 assert.equal((await f.harness.tools.execute('memory_save',{...args,replaces:'missing-memory'})).ok,false);
 assert.equal(f.store.memories(f.session.id).length,count);
 assert.equal((await f.harness.tools.execute('memory_save',{...args,replaces:first.id})).ok,true);
 assert.equal(f.store.getMemory(f.session.id,first.id).active,false);
 const schema=f.harness.tools.definitions().find(t=>t.name==='memory_save')!.parameters;
 assert.ok((schema.required as string[]).includes('replaces'),'Strict advertised schema still requests explicit replacement/null');
});
