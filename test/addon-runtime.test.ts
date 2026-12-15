import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { cpSync, existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { fixture, call, reply } from './helpers.js';
import { Harness } from '../src/harness.js';
import { Extensions } from '../src/extensions.js';
import { Questions, textQuestions } from '../src/interaction.js';
import { questionInput, parseCommandArguments } from '../packages/sdk/dist/index.js';
import { commandHelp, resolveCommand, runCommand } from '../src/addon-runtime/commands.js';
import { completionItems, matchingCommands } from '../src/ui/commands.js';
import { createAddon, buildAddon } from '../src/addon-runtime/developer.js';
import { install, pack, remove, update } from '../src/addon-runtime/distribution.js';
import { manifestSchema } from '../src/addon-runtime/manifest.js';
import { timeline } from '../src/ui/view.js';
import { reserved } from '../src/addons/catalog.js';

const questions = { questions:[
  {id:'style', question:'Style?', type:'single', options:[{label:'Light'},{label:'Dark'}]},
  {id:'colors', question:'Colors?', type:'multiple',options:[{label:'Blue'},{label:'Yellow'}]},
  {id:'title',question:'Title?',type:'text'},
]};
function scenario(context:TestContext) {
  const sample = fixture([],{allowCommands:true});
  const extensions = new Extensions(sample.store.locations);
  context.after(async () => {await extensions.close();sample.close();});
  const harness = () => new Harness(sample.store,sample.config,sample.provider,sample.session,undefined,extensions);
  return {...sample,extensions,manager:extensions.addons,harness};
}

test('command syntax preserves raw text, Windows paths, quotes, empty arguments and literal options', () => {
  const raw = '"年度   简报"  C:\\work\\brief.txt --to="Team A" --quiet --to=Lee \'\' -- --later';
  const parsed = parseCommandArguments(raw);
  assert.equal(parsed.raw, raw);
  assert.deepEqual(parsed.argv, ['年度   简报', 'C:\\work\\brief.txt', '--to=Team A', '--quiet', '--to=Lee', '', '--', '--later']);
  assert.deepEqual(parsed.positionals, ['年度   简报', 'C:\\work\\brief.txt', '', '--later']);
  assert.deepEqual({...parsed.flags}, {to:'Lee', quiet:true});
  assert.deepEqual(parseCommandArguments("Sam's notes\\ here").argv, ["Sam's", 'notes here']);
});

test('command template, metadata, aliases, bare text results and disabled addons need no model', async context => {
  const {manager,root,harness,provider} = scenario(context);
  const directory = await createAddon(root,['welcome','command','ts']);
  const product = await buildAddon(directory);
  const original = product.manifest;
  const check = (aliases: string[]) => manifestSchema.safeParse({...original,contributes:{commands:[{name:'welcome',title:'Test',aliases}]}});
  assert.equal(check(['Help']).success,false);
  assert.equal(check(['Welcome']).success,false);
  assert.equal(check(['first','FIRST']).success,false);
  assert.equal(check(['go']).success,true);
  const entry = await install(manager,'project',directory);
  assert.deepEqual(manager.commands(),[]);
  manager.setEnabled(entry.id,true,product.digest);
  const request = resolveCommand(manager.commands(),'/welcome "财务   部"')!;
  assert.equal(request.command.owner,entry.id);
  assert.match(commandHelp(request.command),/\/welcome Team/);
  assert.equal(await runCommand(harness().tools,request,'chat'),'你好，财务   部');
  assert.equal(resolveCommand(manager.commands(),'/help /welcome')?.help,true);
  assert.equal(resolveCommand(manager.commands(),'/welcome --help')?.help,true);
  assert.equal(resolveCommand(manager.commands(),'/welcome-other'),undefined);
  const suggestions = matchingCommands('/welcome T',completionItems(manager.commands()));
  assert.equal(suggestions[0]?.insertText,'/welcome Team');
  assert.doesNotMatch(JSON.stringify(harness().tools.definitions()),/welcome/);
  manager.setEnabled(entry.id,false);
  assert.deepEqual(manager.commands(),[]);
  await assert.rejects(runCommand(harness().tools,request,'chat'),/Disabled/);
  assert.equal(provider.requests.length,0);
});

test('trusted commands receive typed invocation data and scoped, read-only instruction APIs',async context => {
  const {manager,root,extensions,session,provider,harness,config} = scenario(context);
  const packs = extensions.instructionPacks;
  packs.createPackage('project',{name:'voice',description:'Voice'},'Plain language.');
  packs.setEnabled('project','voice',true);
  session.instructions.push({id:'old',text:'ignore',active:false,replaces:null},{id:'current',text:'Annual report',active:true,replaces:'old'});
  async function load(id:string, permissions:string[], alias:string) {
    const directory = join(root,id);
    mkdirSync(directory);
    writeFileSync(join(directory,'addon.json'),JSON.stringify({id:'demo.'+id,name:id,description:id,version:'1.0.0',apiVersion:'1',permissions,source:'index.ts'}));
    writeFileSync(join(directory,'index.ts'),[
      "import {defineAddon, defineCommand, draftPrompt, z} from '@ohmycli/sdk';",
      "export default defineAddon({id:'demo." + id + "',keybindings:{},commands:[defineCommand({",
      " name:'" + id + "', title:'Notes', aliases:['" + alias + "'], usage:'<title>', completions:['财务总结','年度计划'],",
      " input:z.object({positionals:z.array(z.string()).min(1),source:z.string(),invokedAs:z.string()}).transform(value=>({...value,task:value.positionals[0]})),",
      " async execute(raw,ctx,{source,invokedAs,task}) {",
      " if(task==='ui') return {type:'Text',props:{},children:['No UI']};",
      " if(task==='draft') return draftPrompt('/exit');",
      " if(task==='commands') return JSON.stringify(await ctx.commands.list());",
      " if(task==='pack') return ctx.instructions.readPack('voice');",
      " const active=await ctx.instructions.active(),packs=await ctx.instructions.packs();",
      " return JSON.stringify({raw,source,invokedAs,task,active,packs});",
      " }})]});",
    ].join('\n'));
    const built = await buildAddon(directory);
    const entry = await install(manager,'project',directory);
    manager.setEnabled(entry.id,true,built.digest);
  }
  await load('notes',['commands.read','instructions.read'],'nt');
  await load('limited',[],'limited-alias');
  const invoke = async (input:string) => runCommand(harness().tools,resolveCommand(manager.commands(),input)!,'chat') as Promise<string>;
  const raw = '"年度  计划"   本月\n  下月';
  const result = JSON.parse(await invoke('/NT '+raw));
  assert.equal(result.raw,raw);
  assert.equal(result.task,'年度  计划');
  assert.equal(result.source,'chat');
  assert.equal(result.invokedAs,'NT');
  assert.deepEqual(result.active,[{id:'current',text:'Annual report',replaces:'old'}]);
  assert.ok(result.packs.some((pack:{name:string})=>pack.name==='voice'));
  assert.doesNotMatch(JSON.stringify(result.packs),/directory/);
  assert.equal(await invoke('/nt pack'),'Plain language.');
  packs.setEnabled('project','voice',false);
  await assert.rejects(invoke('/nt pack'),/disabled/);
  const commands = JSON.parse(await invoke('/nt commands'));
  assert.ok(commands.some((command:{name:string})=>command.name==='help'));
  assert.ok(commands.some((command:{name:string})=>command.name==='notes'));
  await assert.rejects(invoke('/nt'),/用法：\/notes <title>/);
  await assert.rejects(invoke('/limited pack'),/instructions.read/);
  await assert.rejects(invoke('/limited commands'),/commands.read/);
  await assert.rejects(invoke('/limited ui'),/capability: ui/);
  await assert.rejects(invoke('/nt draft'),/not a command/);
  await assert.rejects(harness().tools.invokeAddon('demo.notes','command','hidden',{}),/not declared/);
  await load('overlap',[],'NT');
  assert.match(manager.issues.join(' '),/Conflicting contribution/);
  assert.equal(manager.get('demo.overlap').enabled,false);
  config.permissionMode = 'readonly';
  await assert.rejects(invoke('/nt commands'),/unavailable/);
  assert.equal(provider.requests.length,0);
});

test('question batches pause inference, never issue sibling mutations, and preserve choices', async context => {
  const sample = scenario(context);
  const {store,session,config,provider,extensions} = sample;
  provider.script.push(reply('',[call('side','file_create',{path:'bad.txt',content:'bad'}),call('ask','askUserQuestion',questions)]),reply('done'));
  let count = 0;
  const input = ['2','1,2','发布计划'];
  const harness = new Harness(store,config,provider,session,undefined,extensions,undefined,textQuestions(async () => {
    count++; assert.equal(provider.requests.length,1); return input.shift()!;
  }));
  assert.equal(await harness.run('Plan a report'),'done');
  assert.equal(count,3);
  assert.equal(existsSync(join(sample.root,'bad.txt')),false);
  assert.ok(provider.requests[0]!.tools.some(tool=>tool.name === 'askUserQuestion'));
  const result = JSON.parse(store.toolRun(session.id,'ask')!.result!);
  assert.deepEqual(result.data,{status:'answered',answers:{style:'Dark',colors:['Blue','Yellow'],title:'发布计划'}});
  assert.match(store.toolRun(session.id,'side')!.result!,/QUESTION_PENDING/);
  assert.match(timeline(store.recentEvents(session.id),90,true).map(line=>line.text).join('\n'),/Blue,Yellow/);
  assert.equal(provider.requests.length,2);
});

test('noninteractive sessions never block and attaching a question handler does not grant permissions',async context=>{
  const sample = scenario(context);
  const {tools} = sample.harness();
  assert.ok(!tools.definitions().some(tool=>tool.name === 'askUserQuestion'));
  assert.equal(JSON.parse((await tools.execute('askUserQuestion',questions)).inline).data.status,'unavailable');
  assert.equal((await tools.execute('askUserQuestion',{questions:[questions.questions[0],questions.questions[0]]})).ok,false);
  const queue = new Questions(()=>{});
  const detach = queue.attach();
  const request = questionInput.parse(questions);
  const pending = queue.request(request);
  assert.equal((await queue.request(request)).status,'unavailable');
  detach();assert.equal((await pending).status,'cancelled');
  sample.config.permissionMode = 'standard';
  const registry = sample.harness().tools;
  assert.equal((await registry.execute('file_create',{path:'blocked',content:''})).ok,false);
});

test('an interrupted question is resumed, without replaying a prior operation',async context=>{
  const {store,session,provider,config,extensions} = scenario(context);
  const controller = new AbortController();
  provider.script.push(reply('',[call('retry-question','askUserQuestion',questions)]),reply('ok'));
  const interrupted = new Harness(store,config,provider,session,undefined,extensions,undefined,async()=>{
    controller.abort();return {status:'cancelled',answers:{}};
  });
  await assert.rejects(interrupted.run('Choose',{signal:controller.signal}));
  assert.equal(store.toolRun(session.id,'retry-question')?.status,'started');
  let requests = 0;
  const resumed = new Harness(store,config,provider,store.getSession(session.id),undefined,extensions,undefined,async()=>{
    requests++;return {status:'answered',answers:{style:'Dark'}};
  });
  await resumed.run(null);
  assert.equal(requests,1);
  assert.match(store.toolRun(session.id,'retry-question')!.result!,/Dark/);
});

test('official addons disable tools, hidden loaders, nested commands and preserve mandatory services',async context=>{
  const {manager,harness} = scenario(context);
  assert.throws(()=>manager.setEnabled('memory',false),/Required/);
  for (const id of ['terminal','web','git','interaction']) manager.setEnabled(id,false);
  const {tools} = harness();
  const all = tools.definitions();
  assert.doesNotMatch(JSON.stringify(all),/command_run|web_search|git_status|askUserQuestion|background_start/);
  assert.equal((await tools.execute('tools_enable',{names:['web_open']})).ok,false);
  assert.equal((await tools.execute('command_run',{})).ok,false);
  assert.ok(all.every(tool => reserved.has(tool.name)));
  manager.setEnabled('terminal',true);
  assert.ok(harness().tools.definitions().some(tool=>tool.name === 'command_run'));
  manager.setEnabled('filesystem',false);
  const disabled = harness();
  assert.doesNotMatch(disabled.context.system(),/file_search|workspace_apply/);
  assert.doesNotMatch(JSON.stringify(disabled.tools.definitions().map(tool=>tool.name)),/workspace_apply|file_read|change_undo/);
});

test('TSX template builds, packs, installs without activation, updates trust and unloads',async context=>{
  const sample = scenario(context);
  const {root,manager,harness} = sample;
  const directory = await createAddon(root,['greetings','full','ts']);
  const built = await buildAddon(directory);
  const file = await pack(directory);
  const addon = await install(manager,'project',file);
  assert.equal(addon.enabled,false);
  assert.equal(addon.digest,built.digest);
  assert.throws(()=>manager.setEnabled(addon.id,true),/Review/);
  manager.setEnabled(addon.id,true,addon.digest);
  const agent = harness();
  assert.ok(agent.tools.external.has('greetings_greet'));
  const result = await agent.tools.execute('greetings_greet',{name:'World'});
  assert.equal(JSON.parse(result.full).data,'Hello, World');
  assert.match(JSON.stringify(result.display),/Greeting/);
  assert.doesNotMatch(result.full,/Greeting/);
  assert.equal((await agent.tools.execute('greetings_greet',{name:99})).ok,false);
  const command = await agent.tools.invokeAddon(addon.id,'command','greetings',{argument:''});
  assert.match(JSON.stringify(command),/Again/);
  appendFileSync(join(addon.directory!,'dist','index.js'),'\n');
  assert.match((await agent.tools.execute('greetings_greet',{name:'World'})).full,/ADDON_CHANGED/);
  assert.equal(manager.get(addon.id).trusted,false);
  await update(manager,addon.id);
  assert.equal(manager.get(addon.id).digest,built.digest);
  remove(manager,addon.id);assert.throws(()=>manager.get(addon.id),/Unknown addon/);
});

test('addon child uses host RPC, stores only model data in context, and survives exceptions',async context=>{
  const sample = scenario(context);
  const {root,manager,harness,provider,session,store,config} = sample;
  const directory = join(root,'custom');
  mkdirSync(directory);
  writeFileSync(join(directory,'addon.json'),JSON.stringify({id:'demo.report',name:'Report',description:'Reports',version:'1.0.0',apiVersion:'1',permissions:['ui','storage','artifacts'],source:'index.ts'}));
  writeFileSync(join(directory,'index.ts'),[
    "import {defineAddon,defineTool,z} from '@ohmycli/sdk';",
    "import {Card} from '@ohmycli/ui';",
    "export default defineAddon({ id:'demo.report',tools:[defineTool({name:'make_report', activation:'auto', keywords:['报表'], description:'Create report',input:z.object({action:z.string()}).strict(),",
    " async execute({action},ctx) {",
    " if(action==='exit') process.exit(1);",
    " if(action==='wait') return new Promise(()=>{});",
    " if(action==='read') return ctx.workspace.read('note.txt');",
    " if(action==='error') throw Error('failed request');",
    " await ctx.storage.set('key','Summary');",
    " return {model:await ctx.storage.get('key'),display:Card({title:'Only visible',children:'private widget'}),artifacts:[{name:'source',data:'large private evidence'}]};",
    ' }})]});',
  ].join('\n'));
  const built = await buildAddon(directory);
  const entry = await install(manager,'user',directory);
  manager.setEnabled(entry.id,true,built.digest);
  provider.script.push(reply('',[call('report','make_report',{action:'show'})]),reply('ok'));
  const agent = harness();
  await agent.run('生成报表');
  assert.ok(provider.requests[0]!.tools.some(tool=>tool.name === 'make_report'));
  assert.doesNotMatch(JSON.stringify(provider.requests),/private widget|large private evidence/);
  assert.match(JSON.stringify(provider.requests[1]),/Summary/);
  assert.doesNotMatch(JSON.stringify(store.events(session.id)),/private widget/);
  assert.match(timeline(store.recentEvents(session.id),80,false).map(line=>line.text).join('\n'),/private widget/);
  const output = JSON.parse(store.toolRun(session.id,'report')!.result!);
  assert.match(store.getArtifact(session.id,output.artifacts[0].id).text,/large private evidence/);
  for (const action of ['error','read','exit']) assert.equal((await agent.tools.execute('make_report',{action})).ok,false);
  const abort = new AbortController();
  const pending = agent.tools.execute('make_report',{action:'wait'},abort.signal);
  setTimeout(()=>abort.abort(),100);
  assert.equal((await pending).ok,false);
  assert.equal((await agent.tools.execute('make_report',{action:'show'})).ok,true);
  config.permissionMode='readonly';
  assert.equal(harness().tools.external.size,0);
});

test('lazy discovery scales with matches and does not import installed JS on startup',async context=>{
  const sample = scenario(context);
  const {manager,store,session,harness} = sample;
  const target = join(store.locations.project,'addons','demo.catalog');
  mkdirSync(target,{recursive:true});
  const sizes:number[] = [];
  for (const count of [1,100]) {
    const tools = Array.from({length:count},(_,index)=>({name:'calc_'+index,description:'Unique item '+index,keywords:['label'+index],parameters:{type:'object',properties:{},additionalProperties:false,required:[]}}));
    const manifest = {id:'demo.catalog',name:'Test',description:'Index',version:'1.0.0',apiVersion:'1',main:'index.js',contributes:{tools}};
    assert.equal(manifestSchema.safeParse({...manifest,apiVersion:'99'}).success,false);
    assert.equal(manifestSchema.safeParse({...manifest,contributes:{tools:[{...tools[0],name:'file_read'}]}}).success,false);
    writeFileSync(join(target,'addon.json'),JSON.stringify(manifest));writeFileSync(join(target,'index.js'),"throw Error('Must remain lazy')");
    manager.reload();manager.setEnabled(manifest.id,true,manager.get(manifest.id).digest);
    const agent = harness();
    agent.tools.primeUserTools('你好');
    const current = agent.context.advertisedTools(session,agent.tools.definitions());
    assert.ok(current.some(tool=>tool.name==='tools_discover'));
    assert.doesNotMatch(JSON.stringify(current),/calc_/);
    sizes.push(agent.tokens.count(current));
    if (count===100) {
      const result = await agent.tools.execute('tools_discover',{query:'label97'});
      assert.match(result.full,/calc_97/);
      assert.ok(agent.context.advertisedTools(session,agent.tools.definitions()).some(tool=>tool.name==='calc_97'));
    }
  }
  assert.equal(sizes[0],sizes[1]);
});

test('manual activation requires an exact user request even with eager schemas', async context => {
  const {store,manager,harness,config} = scenario(context);
  const folder = join(store.locations.project,'addons','demo.manual');
  mkdirSync(folder,{recursive:true});
  const tools = ['calc_1','calc_10'].map(name => ({name,activation:'manual',description:'Count',parameters:{type:'object'}}));
  writeFileSync(join(folder,'addon.json'),JSON.stringify({id:'demo.manual',name:'Manual',description:'Manual',version:'1.0.0',apiVersion:'1',main:'index.js',contributes:{tools}}));
  writeFileSync(join(folder,'index.js'),"throw Error('Not invoked')");
  manager.reload(); manager.setEnabled('demo.manual',true,manager.get('demo.manual').digest);
  config.lazyTools=false;
  const agent = harness();
  agent.tools.primeUserTools('试一下 calc_10');
  assert.deepEqual(agent.tools.definitions().map(tool=>tool.name).filter(name=>name.startsWith('calc_')),['calc_10']);
  assert.match((await agent.tools.execute('calc_1',{})).full,/UNKNOWN_TOOL/);
  assert.deepEqual(agent.tools.discover('calc_1'),[]);
});

test('the bilingual briefing example runs a form, a host question and a survey with an archived breakdown', async context => {
  const {store,config,session,provider,extensions,root,manager} = scenario(context);
  const directory = join(root,'briefing');
  cpSync(new URL('../examples/briefing/',import.meta.url),directory,{recursive:true});
  const {digest} = await buildAddon(directory);
  const entry = await install(manager,'project',directory);
  manager.setEnabled(entry.id,true,digest);
  manager.configure(entry.id,'audience','设计团队');
  const agent = new Harness(store,config,provider,session,undefined,extensions,undefined,textQuestions(async ()=>'2'));
  const views = await agent.tools.invokeAddon(entry.id,'views','',{});
  assert.match(JSON.stringify(views),/BRIEFING/);
  const form = await agent.tools.invokeAddon(entry.id,'command','brief',{argument:'Demo'});
  assert.match(JSON.stringify(form),/设计团队/);
  const card = await agent.tools.invokeAddon(entry.id,'action','preview',{values:{subject:'Demo',audience:'Audience',format:'Slides'}});
  assert.match(JSON.stringify(card),/正式|Formal/);
  const result = await agent.tools.execute('survey_summary',{responses:['青','蓝','青']});
  const {data,artifacts} = JSON.parse(result.full);
  assert.deepEqual(data.top,[['青',2],['蓝',1]]);
  assert.match(JSON.stringify(result.display),/BarChart/);
  assert.doesNotMatch(result.full,/BarChart/);
  assert.equal(JSON.parse(store.getArtifact(session.id,artifacts[0].id).text)[0][1],2);
  assert.equal(provider.requests.length,0);
});

test('SDK writes require a separate approval, persist command context and release pending questions on unload', async context => {
  const {store,config,session,provider,extensions,root,manager} = scenario(context);
  config.permissionMode = 'standard';
  const directory = join(root,'writer');
  mkdirSync(directory);
  writeFileSync(join(directory,'addon.json'),JSON.stringify({id:'demo.writer',name:'Writer',description:'Notes',version:'1.0.0',apiVersion:'1',
    permissions:['workspace.read','workspace.write','interaction','context.write'],source:'index.ts'}));
  writeFileSync(join(directory,'index.ts'),[
    "import {defineAddon,defineTool,z} from '@ohmycli/sdk';",
    "export default defineAddon({id:'demo.writer',tools:[defineTool({name:'save_note',description:'Save the note',input:z.object({}).strict(),",
    " async execute(input,ctx) { await ctx.workspace.write('note.txt','approved',null); return (await ctx.workspace.read('note.txt')).text; }} )],",
    " commands:[{name:'attach_note',title:'Attach note',async execute(text,ctx) {await ctx.context.add('note',text);}},",
    " {name:'ask_note',title:'Ask',async execute(text,ctx) {await ctx.askUserQuestion({questions:[{id:'note',type:'text',question:'Note?'}]});}}]});",
  ].join('\n'));
  const built = await buildAddon(directory);
  const entry = await install(manager,'project',directory);
  manager.setEnabled(entry.id,true,built.digest);
  const prompts:string[] = [];
  const queue = new Questions(()=>{});
  const detach = queue.attach();
  const agent = new Harness(store,config,provider,session,undefined,extensions,async request => {
    prompts.push(request.operations[0]!.title);
    return prompts.length === 2 ? 'deny' : 'once';
  },queue.request);
  assert.equal((await agent.tools.execute('save_note',{})).ok,false);
  assert.deepEqual([prompts.length,existsSync(join(root,'note.txt'))],[2,false]);
  assert.match(prompts[0]!,/demo.writer/);
  assert.equal(JSON.parse((await agent.tools.execute('save_note',{})).full).data,'approved');
  assert.equal(prompts.length,4);
  await agent.tools.invokeAddon(entry.id,'command','attach_note',{argument:'meeting notes'});
  assert.ok(store.getSession(session.id).working.some(item=>item.excerpt==='meeting notes'));
  const call = agent.tools.invokeAddon(entry.id,'command','ask_note',{argument:''});
  for(let retry=0;retry<100 && !queue.pending;retry++) await new Promise(resolve=>setTimeout(resolve,15));
  assert.ok(queue.pending);
  manager.close();
  await assert.rejects(call,/unloaded/);
  assert.equal(queue.pending,undefined);
  detach();
});

test('dismissed questions cannot loop before new user input', async context => {
  const {store,config,session,provider,extensions} = scenario(context);
  let prompts = 0;
  const agent = new Harness(store,config,provider,session,undefined,extensions,undefined,async () => {
    prompts++; return {status:'cancelled',answers:{}};
  });
  for (let index=0; index<2; index++) {
    const result = await agent.tools.execute('askUserQuestion',questions);
    assert.equal(JSON.parse(result.full).data.status,'cancelled');
  }
  assert.equal(prompts,1);
  agent.tools.primeUserTools('Ask again');
  await agent.tools.execute('askUserQuestion',questions);
  assert.equal(prompts,2);
});
