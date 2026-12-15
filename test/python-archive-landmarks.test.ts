import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('Python archived line landmarks retain scoped original positions after external changes',async t=>{
 const f=fixture();t.after(()=>f.close());
 const lines=['# header','SETTING = 1','','def route(code):','    return code','','class Helper:','    pass',...Array.from({length:20},(_,i)=>'# padding '+i)];
 const file=f.harness.workspace.write('routing.py',lines.join('\r\n'),null);
 const read=JSON.parse((await f.harness.tools.execute('file_read',{path:'routing.py',start_line:3,end_line:28})).full).data;
 f.harness.workspace.write('routing.py','# externally replaced\n',file.hash);
 const result=await f.harness.tools.execute('artifact_read',{id:read.artifactId,offset:4,limit:100});
 const data=JSON.parse(result.inline).data;
 assert.deepEqual(data.lineLandmarks,[{line:4,text:lines[3]+'\r'},{line:5,text:lines[4]+'\r'},{line:7,text:lines[6]+'\r'},{line:8,text:lines[7]+'\r'}]);
 assert.match(data.landmarkScope,/archived version/);
 assert.equal(data.text,lines.slice(2).join('\r\n').slice(4,104));
 assert.ok(f.harness.tokens.count(result.inline)<=f.config.inlineToolTokens);
 const unrelated=f.store.artifact(f.session.id,'routing.py:3-28',read.content);
 const other=JSON.parse((await f.harness.tools.execute('artifact_read',{id:unrelated.id,offset:0,limit:100})).full).data;
 assert.equal(other.lineLandmarks,undefined);
});
