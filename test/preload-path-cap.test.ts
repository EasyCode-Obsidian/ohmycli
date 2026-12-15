import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('mixed quoted and bare paths keep their order and eight unique hint slots',t=>{
 const f=fixture();t.after(()=>f.close());
 const paths=['a.mjs','b.mjs','space name.mjs','c.mjs','d.mjs','e.mjs','f.mjs','g.mjs'];
 f.harness.context.primeFiles('"a.mjs"b.mjs ./a.mjs "space name.mjs" "credentials.local.json" c.mjs d.mjs e.mjs f.mjs g.mjs h.mjs');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 assert.ok(notice&&notice.kind==='notice');
 assert.deepEqual(JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1)).map((e:{path:string})=>e.path),paths);
});
