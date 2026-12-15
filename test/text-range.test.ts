import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';


test('unnamed historical text does not expand editing schema; current named target does',async t=>{
 const f=fixture();t.after(()=>f.close());
 const text=Array.from({length:40},(_,i)=>'Record '+i+': prior deployment observation, archived for context only.').join(String.fromCharCode(10));
 f.harness.workspace.write('history.txt',text,null);
 await f.harness.tools.execute('file_read',{path:'history.txt',start_line:null,end_line:null,offset:null,limit:null});
 f.session.instructions.push({id:'old',text:'Read history.txt',active:true,replaces:null},{id:'current',text:'Implement billing.mjs from the archived rules.',active:true,replaces:null});
 const schema=()=>JSON.stringify(f.harness.context.advertisedTools(f.session,f.harness.tools.definitions()));
 assert.doesNotMatch(schema(),/delete_count/);
 f.session.instructions.push({id:'next',text:'Correct the obsolete entries in history.txt.',active:true,replaces:null});
 assert.match(schema(),/delete_count/);
});

test('substantial non-code text exposes existing guarded ranges without another tool load',async t=>{
 const f=fixture();t.after(()=>f.close());
 const body=Array.from({length:30},(_,i)=>'Step '+i+': retain the documented deployment behavior.').join('\n');
 const original='Keep header\n'+body+'\nKeep footer\n';
 const file=f.harness.workspace.write('operations.md',original,null);
 f.session.instructions.push({id:'instruction-doc',text:'Replace the old procedure in operations.md and verify it.',active:true,replaces:null});
 await f.harness.tools.execute('file_read',{path:'operations.md',start_line:null,end_line:null,offset:null,limit:null});
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 assert.match(JSON.stringify(request.tools.find(t=>t.name==='workspace_apply')),/delete_count/);
 const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'operations.md',expected_hash:file.hash,content:null,edits:[{start_line:2,delete_count:30,new_text:'Use the revised procedure.\n'}]}],checks:null});
 assert.equal(result.ok,true,result.full);
 assert.equal(f.harness.workspace.read('operations.md').text,'Keep header\nUse the revised procedure.\nKeep footer\n');
});
