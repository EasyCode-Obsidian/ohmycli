import {test} from 'node:test';import assert from 'node:assert/strict';import {fixture} from './helpers.js';
test('unquoted absolute Windows executables do not expose local suffixes or swallow following relative paths',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('Files/Go/bin',true);w.write('Files/Go/bin/go.exe','unrelated executable suffix',null);
 const paths=Array.from({length:8},(_,i)=>'f'+i+'.mjs');for(const path of paths)w.write(path,'// '+path,null);
 f.harness.context.primeFiles('Run C:/Program Files/Go/bin/go.exe with args ["test"], D:\\Program Files\\Go\\bin\\go.exe; inspect '+paths.join(' '));
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const entries=request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence')).flatMap(i=>i.kind==='notice'?JSON.parse(i.text.slice(i.text.indexOf('\n')+1)):[]);
 assert.deepEqual(entries.map((e:{path:string})=>e.path),paths);
});
test('quoted nonrelative paths never preload matching local suffixes or displace explicit hints',t=>{
 const f=fixture();t.after(()=>f.close());const w=f.harness.workspace;
 w.mkdir('Files/Go/bin',true);w.write('Files/Go/bin/go.exe','unrelated local suffix',null);
 w.write('file.mjs','unrelated local suffix',null);
 const paths=Array.from({length:8},(_,i)=>'f'+i+'.mjs');for(const path of paths)w.write(path,'// '+path,null);
 const ignored=['"C:/Program Files/Go/bin/go.exe"',"'D:\\Program Files\\Go\\bin\\go.exe'",'"/opt/source files/file.mjs"','"../source files/file.mjs"','"https://example.test/source files/file.mjs"','"\\\\host\\source files\\file.mjs"'];
 f.harness.context.primeFiles(ignored.join(' ')+' '+paths.join(' '));
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const entries=request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence')).flatMap(i=>i.kind==='notice'?JSON.parse(i.text.slice(i.text.indexOf('\n')+1)):[]);
 assert.deepEqual(entries.map((e:{path:string})=>e.path),paths);
 for(const e of entries){assert.equal(e.complete,true);assert.equal(e.content,'// '+e.path);}
});
