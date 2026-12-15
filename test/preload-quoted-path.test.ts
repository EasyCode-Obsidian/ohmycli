import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';

test('quoted paths with spaces preload exact files in mention order without suffix guesses',t=>{
 const f=fixture();t.after(()=>f.close());
 f.harness.workspace.mkdir('source files',true);
 const paths=['first.mjs','source files/main entry.cjs','last file.mjs','金额 文件.mjs'];
 for(const path of paths)f.harness.workspace.write(path,'// exact '+path+'\n',null);
 f.harness.workspace.write('entry.cjs','// unrelated suffix\n',null);
 f.harness.workspace.write('source files/AGENTS.md','Preserve this directory contract.',null);
 f.harness.context.primeFiles('Inspect first.mjs then "source files/main entry.cjs" and \x60last file.mjs\x60 and \'金额 文件.mjs\'. Also "./source files/main entry.cjs".');
 const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
 const notices=request.items.filter(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
 const entries=notices.flatMap(i=>JSON.parse((i as {text:string}).text.split('\n').slice(1).join('\n')));
 assert.deepEqual(entries.map((e:any)=>e.path),paths);
 for(const e of entries){assert.equal(e.complete,true);assert.equal(e.content,'// exact '+e.path+'\n');}
 assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Preserve this directory contract.')));
});
