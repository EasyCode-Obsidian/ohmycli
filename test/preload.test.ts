import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply,call} from './helpers.js';
import {repeatedLineRuns} from '../src/context.js';

test('file_read reuses complete preload bytes but not pages, changed files or orphaned checkpoints',async t=>{
 const f=fixture([]);t.after(()=>f.close());
 const text='retained contract line\n'.repeat(100);
 const file=f.harness.workspace.write('contract.txt',text,null);
 f.harness.context.primeFiles('Inspect contract.txt');
 f.harness.context.prepare(f.session,f.harness.tools.definitions());
 const args={path:'contract.txt',start_line:null,end_line:null,offset:null,limit:null};
 const first=await f.harness.tools.execute('file_read',args);
 const data=JSON.parse(first.inline).data;
 assert.equal(data.unchanged,true);assert.equal(data.content,undefined);
 assert.equal(f.store.getArtifact(f.session.id,data.contentFrom.artifactId).text,text);
 assert.equal(JSON.parse(first.full).data.content,text);
 const page=await f.harness.tools.execute('file_read',{...args,start_line:2,end_line:4});
 assert.equal(JSON.parse(page.inline).data.unchanged,undefined);
 f.harness.context.append(f.session,{kind:'user',text:'Read again'});
 f.harness.context.append(f.session,{kind:'assistant',reply:reply('',[call('read-again','file_read',args)])});
 f.harness.context.append(f.session,{kind:'tool',callId:'read-again',text:first.inline});
 f.harness.context.checkpoint(f.session,'do not retain an orphaned preload reference',true);
 assert.equal(f.session.frame.items.length,0);
 const after=await f.harness.tools.execute('file_read',args);
 assert.equal(JSON.parse(after.inline).data.content,text);
 f.harness.context.primeFiles('Inspect contract.txt');f.harness.context.prepare(f.session,f.harness.tools.definitions());
 f.harness.workspace.write('contract.txt',text+'external change',file.hash);
 const changed=await f.harness.tools.execute('file_read',args);
 assert.equal(JSON.parse(changed.inline).data.content,text+'external change');
});

test('repeated preload reuses only visible complete bytes and refreshes external changes and checkpoints', async t=>{
  const f=fixture([]);t.after(()=>f.close());
  const text='export const contract = '+JSON.stringify('preserve this exact contract '.repeat(80))+';';
  f.harness.workspace.write('contract.mjs',text,null);
  const preload=()=>{
    f.harness.context.primeFiles('Inspect contract.mjs');
    const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
    const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
    assert.ok(notice&&notice.kind==='notice');
    return JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1))[0];
  };
  const first=preload(),second=preload(),third=preload();
  assert.equal(first.content,text);
  assert.equal(second.content,undefined);assert.equal(second.unchanged,true);
  assert.equal(second.contentFrom.artifactId,first.artifactId);
  assert.equal(third.contentFrom.artifactId,first.artifactId); // Never chain contentless references.
  assert.ok(f.harness.tokens.count(second)<f.harness.tokens.count(first));
  assert.equal(f.store.getArtifact(f.session.id,second.artifactId).text,text);
  f.harness.context.append(f.session,{kind:'user',text:'Inspect contract.mjs again'});
  assert.equal(preload().unchanged,true);
  const duplicate = await f.harness.tools.execute('file_read', {path:'contract.mjs'});
  f.harness.context.checkpoint(f.session,'keep recent without orphan references',true);
  assert.ok(!f.session.frame.items.some(item=>item.kind==='notice'&&item.text.includes('contentFrom')));
  const context = JSON.parse(f.session.frame.snapshot).workingContext;
  assert.equal(context.filter((entry: {excerpt:string}) => entry.excerpt === text).length, 1);
  assert.equal(JSON.parse(f.store.getArtifact(f.session.id,duplicate.artifactId).text).data.content,text);
  const snapshotRead=preload();
  assert.equal(snapshotRead.unchanged,true);
  assert.equal(JSON.parse(f.session.frame.snapshot).workingContext.find((e:{artifactId:string})=>e.artifactId===snapshotRead.contentFrom.artifactId).excerpt,text);
  f.harness.workspace.write('contract.mjs',text+'// external correction',first.hash);
  const changed=preload();
  assert.equal(changed.unchanged,undefined);assert.equal(changed.content,text+'// external correction');
  f.harness.checkpoint('release visible history');
  const afterCheckpoint=preload();
  assert.equal(afterCheckpoint.unchanged,true);
  assert.equal(JSON.parse(f.session.frame.snapshot).workingContext.find((e:{artifactId:string})=>e.artifactId===afterCheckpoint.contentFrom.artifactId).excerpt,changed.content);
});

test('checkpoint preload references require exact visible bytes and cannot survive without their source',t=>{
  const f=fixture([]);t.after(()=>f.close());
  const text='export const contract = '+JSON.stringify('retain the current complete contract '.repeat(50))+';';
  const file=f.harness.workspace.write('contract.mjs',text,null);
  const artifact=f.store.artifact(f.session.id,'contract',text);
  const entry={id:'saved-file',artifactId:artifact.id,label:'contract.mjs',excerpt:text,dependencies:[{path:'contract.mjs',hash:file.hash}],stale:false};
  const read=()=>{
    f.harness.context.primeFiles('Inspect contract.mjs');
    const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
    const notice=request.items.findLast(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
    assert.ok(notice&&notice.kind==='notice');
    return JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1))[0];
  };
  f.session.frame.snapshot=JSON.stringify({workingContext:[entry]});
  const reused=read();assert.equal(reused.unchanged,true);assert.equal(reused.content,undefined);
  assert.equal(reused.contentFrom.artifactId,artifact.id);
  f.harness.context.checkpoint(f.session,'release snapshot source',true);
  assert.ok(!f.session.frame.items.some(i=>i.kind==='notice'&&i.text.includes('contentFrom')));
  for(const excerpt of [text.slice(0,-1),'DIFFERENT'+text.slice(9)]) {
    f.session.frame.items=[];f.session.frame.snapshot=JSON.stringify({workingContext:[{...entry,excerpt}]});
    const partial=read();assert.equal(partial.unchanged,undefined);assert.equal(partial.content,text);
  }
  f.session.frame.items=[];f.session.frame.snapshot=JSON.stringify({workingContext:[entry]});
  f.harness.workspace.write('contract.mjs',text+'// external',file.hash);
  const changed=read();assert.equal(changed.unchanged,undefined);assert.equal(changed.content,text+'// external');
});

test('partial preload cannot become a complete content reference', t=>{
  const f=fixture([],{workingSetTokens:256});t.after(()=>f.close());
  f.harness.workspace.write('large.txt','unique evidence '.repeat(600),null);
  for(let i=0;i<2;i++){
    f.harness.context.primeFiles('Inspect large.txt');
    const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
    const notice=request.items.findLast(item=>item.kind==='notice'&&item.text.startsWith('Harness file evidence'));
    assert.ok(notice&&notice.kind==='notice');
    const [entry]=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
    assert.equal(entry.complete,false);assert.equal(entry.unchanged,undefined);assert.ok(entry.content.length>0);
  }
});

test('whole receipts share the preload budget without duplicating delivered guidance', t=>{
  const f=fixture([]);t.after(()=>f.close());
  f.harness.workspace.mkdir('src',true);
  f.harness.workspace.write('AGENTS.md','Keep public export names. Do not modify check.mjs. Verify behavior with Node.',null);
  const workspace = f.harness.workspace;
  workspace.mkdir('docs', true);
  const rules = Array.from({ length: 72 }, (_, index) => `Rule ${index}: preserve the original error.`);
  workspace.write('docs/retry.md', rules.join('\n'), null);
  workspace.write('src/index.mjs', ['errors', 'delay', 'runner'].map(name => `export * from "./${name}.mjs";`).join('\n'), null);
  workspace.write('src/errors.mjs', 'export class RetryError extends Error {}', null);
  workspace.write('src/delay.mjs', 'export const delay = 100;', null);
  workspace.write('src/runner.mjs', 'export function run(operation) { return operation(); }', null);
  workspace.write('check.mjs', 'import { run } from "./src/index.mjs";', null);
  f.harness.context.primeFiles('Inspect docs/retry.md, src/index.mjs and its imports. Preserve AGENTS.md and check.mjs.');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
  for(const path of ['docs/retry.md','src/index.mjs','src/errors.mjs','src/delay.mjs','src/runner.mjs','check.mjs']) {
    const entry=entries.find((item:{path:string})=>item.path===path);
    assert.ok(entry,path);assert.equal(entry.complete,true,path);
    assert.equal(entry.content,f.harness.workspace.read(path).text);
  }
  assert.ok(!entries.some((item:{path:string})=>item.path==='AGENTS.md'));
  assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Keep public export names')));
  assert.ok(entries.reduce((sum:number,entry:unknown)=>sum+f.harness.tokens.count(entry),0)<=1600);
});

test('bounded preload includes later explicit paths and one-hop source dependencies with guidance', async t=>{
  const f=fixture([]);t.after(()=>f.close());
  f.harness.workspace.mkdir('src',true);
  f.harness.workspace.mkdir('lib',true);
  f.harness.workspace.write('lib/AGENTS.md','Preserve library contracts',null);
  f.harness.workspace.write('src/index.mjs','export { value } from "../lib/value.mjs";',null);
  f.harness.workspace.write('lib/value.mjs','export { value } from "./deep.mjs";',null);
  f.harness.workspace.write('lib/deep.mjs','export const value = 1;',null);
  for(const name of ['a.txt','b.txt','c.txt','last.txt'])f.harness.workspace.write(name,'evidence',null);
  f.harness.context.primeFiles('Inspect src/index.mjs a.txt b.txt c.txt last.txt');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
  assert.ok(entries.some((entry:{path:string})=>entry.path==='last.txt'));
  const dep=entries.find((entry:{path:string})=>entry.path==='lib/value.mjs');
  assert.ok(dep);assert.equal(dep.dependencyOf,'src/index.mjs');assert.equal(dep.complete,true);
  assert.ok(!entries.some((entry:{path:string})=>entry.path==='lib/deep.mjs'));
  assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Preserve library contracts')));
  assert.ok(entries.reduce((sum:number,entry:unknown)=>sum+f.harness.tokens.count(entry),0)<=1600);
  f.harness.workspace.write(dep.path,'external change',dep.hash);
  const result=await f.harness.tools.execute('workspace_apply',{files:[{path:dep.path,expected_hash:dep.hash,content:'bad',edits:null}],checks:null});
  assert.equal(result.ok,false);assert.equal(f.harness.workspace.read(dep.path).text,'external change');
});

test('explicit user tool names are advertised without executing and obey command permissions', async t=>{
  const f=fixture([request=>{
    assert.ok(request.tools.some(tool=>tool.name==='memory_save'));
    assert.ok(request.tools.some(tool=>tool.name==='task_update'));
    assert.equal(f.store.memories(f.session.id).length,0);
    return reply('ready');
  }]);t.after(()=>f.close());
  await f.harness.run('Use memory_save for the decision.');
  assert.equal(f.store.memories(f.session.id).length,0);
  f.harness.tools.primeUserTools('file_delete and command_run');
  const tools=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request.tools;
  assert.ok(tools.some(tool=>tool.name==='file_delete'));
  assert.ok(!tools.some(tool=>tool.name==='command_run'));
});

test('task documents preload complete literal source files under the named directory', async t => {
  const f = fixture([request => {
    const notice = request.items.find(item => item.kind === 'notice' && item.text.startsWith('Harness file evidence'));
    assert.ok(notice?.kind === 'notice');
    const entries = JSON.parse(notice.text.slice(notice.text.indexOf('\n') + 1));
    assert.deepEqual(entries.map((entry: {path: string}) => entry.path), ['docs/contract.md', 'src/parse.mjs', 'src/format.mjs', 'src/index.mjs', 'src/pipeline.mjs']);
    for (const entry of entries.slice(1)) {
      const file = f.harness.workspace.read(entry.path);
      assert.equal(entry.complete, true);
      assert.equal(entry.content, file.text);
      assert.equal(entry.hash, file.hash);
    }
    assert.equal(entries[1].referencedBy, 'docs/contract.md');
    assert.equal(entries[2].referencedBy, 'docs/contract.md');
    assert.equal(entries[3].indexFor, 'src/');
    assert.equal(entries[4].dependencyOf, 'src/index.mjs');
    assert.ok(request.items.some(item => item.kind === 'guidance' && item.text.includes('Preserve the parser interface')));
    return reply('ready');
  }]);
  t.after(() => f.close());
  for (const directory of ['docs', 'src', 'outside']) f.harness.workspace.mkdir(directory, true);
  f.harness.workspace.write('docs/contract.md', '### `src/parse.mjs`\n### src/huge.mjs\n### outside/other.mjs\n[Formatter](../src/format.mjs)\n', null);
  f.harness.workspace.write('src/AGENTS.md', 'Preserve the parser interface.', null);
  f.harness.workspace.write('src/parse.mjs', 'export const parse = Number;\n', null);
  f.harness.workspace.write('src/index.mjs', 'export { parse } from "./pipeline.mjs";\n', null);
  f.harness.workspace.write('src/pipeline.mjs', 'import { parse } from "./parse.mjs";\nimport "../outside/other.mjs";\nexport { parse };\n', null);
  f.harness.workspace.write('src/format.mjs', 'export const format = String;\n', null);
  f.harness.workspace.write('src/huge.mjs', 'export const huge = '.repeat(2000) + '\n', null);
  f.harness.workspace.write('outside/other.mjs', 'export const other = true;\n', null);
  await f.harness.run('Read docs/contract.md and inspect the implementation under src/.');
});

test('a large documented source group is available together within the working-set budget', async t => {
  const f = fixture([request => {
    const notice = request.items.find(item => item.kind === 'notice' && item.text.startsWith('Harness file evidence'));
    assert.ok(notice?.kind === 'notice');
    const entries = JSON.parse(notice.text.slice(notice.text.indexOf('\n') + 1));
    const sources = entries.filter((entry: {referencedBy?: string}) => entry.referencedBy === 'docs/contract.md');
    assert.equal(sources.length, paths.length);
    assert.ok(sources.every((entry: {complete: boolean}) => entry.complete));
    assert.ok(entries.some((entry: {indexFor?: string}) => entry.indexFor === 'src/'));
    assert.ok(f.harness.tokens.count(notice.text) <= f.config.workingSetTokens);
    return reply('ready');
  }]);
  t.after(() => f.close());
  for (const directory of ['docs', 'src']) f.harness.workspace.mkdir(directory, true);
  const paths = Array.from({ length: 15 }, (_, i) => `src/module-${i}.mjs`);
  for (const path of paths) f.harness.workspace.write(path, `// ${path}\nexport function run(input) { return input; }\n`, null);
  f.harness.workspace.write('docs/contract.md', paths.map(path => `### ${path}\nPreserve the public export and input.\n`).join('\n'), null);
  f.harness.workspace.write('src/index.mjs', 'export { run } from "./module-0.mjs";\n', null);
  f.harness.workspace.write('check.mjs', 'console.log("fixture input");\n'.repeat(100), null);
  await f.harness.run('Read docs/contract.md and the source under src/. Verify by running check.mjs.');
});

test('large repetitive evidence preserves every line, ordering and final correction', t=>{
  const f=fixture([]);t.after(()=>f.close());
  const original='early clue\r\n'+'waiting\r\n'.repeat(6000)+'correction: use final value';
  f.harness.workspace.write('trace.txt',original,null);
  f.harness.context.primeFiles('Inspect trace.txt');
  const request=f.harness.context.prepare(f.session,f.harness.tools.definitions()).request;
  const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  const [entry]=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.equal(entry.encoding,'consecutive-line-runs');
  assert.equal(entry.complete,true);assert.equal(entry.nextOffset,null);
  assert.equal(entry.runs.map(([line,count]:[string,number])=>line.repeat(count)).join(''),original);
  assert.equal(f.harness.store.getArtifact(f.session.id,entry.artifactId).text,original);
  for(const text of ['', '\n\nlast', 'a\r\na\r\na', 'x\ny\nx\n']) {
    assert.equal(repeatedLineRuns(text).map(([line,count])=>line.repeat(count)).join(''),text);
  }
});

test('missing paths include guidance and refuse concurrent creation', async t=>{
  const f=fixture([request=>{
    const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
    assert.ok(notice&&notice.kind==='notice');
    const entries=JSON.parse(notice.text.slice(notice.text.indexOf(String.fromCharCode(10))+1));
    assert.deepEqual(entries,[{path:'src/new.mjs',exists:false}]);
    assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Keep external changes')));
    f.harness.workspace.write('src/new.mjs','external',null);
    return reply('',[call('create','workspace_apply',{files:[{path:'src/new.mjs',expected_hash:null,content:'lost',edits:null}],checks:null})]);
  },reply('conflict retained')]);t.after(()=>f.close());
  f.harness.workspace.mkdir('src',true);
  f.harness.workspace.write('src/AGENTS.md','Keep external changes',null);
  await f.harness.run('Create src/new.mjs.');
  assert.equal(f.harness.workspace.read('src/new.mjs').text,'external');
  const result=f.session.frame.items.find(i=>i.kind==='tool');
  assert.ok(result&&result.kind==='tool');assert.match(result.text,/ALREADY_EXISTS/);
});

test('explicit file evidence and scoped guidance allow a guarded edit in the first response', async t=>{
  const f=fixture([request=>{
    const notice=request.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
    assert.ok(notice && notice.kind==='notice');
    const files=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
    assert.equal(files[0].content,'old'); assert.equal(files[0].complete,true);
    assert.ok(request.items.some(i=>i.kind==='guidance'&&i.text.includes('Preserve interface')));
    return reply('',[call('apply','workspace_apply',{files:[{path:'src/value.txt',expected_hash:files[0].hash,content:'new',edits:null}],checks:null})]);
  },reply('done')]); t.after(()=>f.close());
  f.harness.workspace.mkdir('src',true);
  f.harness.workspace.write('src/AGENTS.md','Preserve interface',null);
  f.harness.workspace.write('src/value.txt','old',null);
  await f.harness.run('Edit src/value.txt.');
  assert.equal(f.harness.workspace.read('src/value.txt').text,'new');
});

test('preload is bounded, optional and stale evidence cannot overwrite concurrent changes', async t=>{
  const f=fixture([], {workingSetTokens:256});t.after(()=>f.close());
  const file=f.harness.workspace.write('value.txt','source '.repeat(900),null);
  f.harness.context.primeFiles('Inspect value.txt and ../outside.txt and https://example.com/remote.txt');
  f.harness.context.prepare(f.session,f.harness.tools.definitions());
  const notice=f.session.frame.items.find(i=>i.kind==='notice'&&i.text.startsWith('Harness file evidence'));
  assert.ok(notice&&notice.kind==='notice');
  const files=JSON.parse(notice.text.slice(notice.text.indexOf('\n')+1));
  assert.equal(files.length,1);assert.equal(files[0].complete,false);
  assert.equal(files[0].nextOffset,files[0].content.length);
  f.harness.workspace.write('value.txt','external change',file.hash);
  const prepared=f.harness.context.prepare(f.session,f.harness.tools.definitions());
  assert.ok(prepared.request.items.some(i=>i.kind==='notice'&&i.text.includes('must be checked')));
  const result=await f.harness.tools.execute('workspace_apply',{files:[{path:'value.txt',expected_hash:file.hash,content:'bad',edits:null}],checks:null});
  assert.equal(result.ok,false);assert.equal(f.harness.workspace.read('value.txt').text,'external change');
  const off=fixture([], {preloadFiles:false});t.after(()=>off.close());
  off.harness.workspace.write('value.txt','original',null);
  off.harness.context.primeFiles('Inspect value.txt');
  off.harness.context.prepare(off.session,off.harness.tools.definitions());
  assert.equal(off.session.working.length,0);
});
