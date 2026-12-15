import React from 'react';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { join } from 'node:path';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { fixture, reply, call } from './helpers.js';
import { AgentController } from '../src/controller.js';
import { TerminalApp } from '../src/ui/app.js';
import { Extensions } from '../src/extensions.js';
import { buildAddon } from '../src/addon-runtime/developer.js';
import { install } from '../src/addon-runtime/distribution.js';
import { safeNode, addonLines } from '../src/ui/addon-lines.js';
import { Card, Row, Text, Progress } from '../packages/ui/dist/index.js';
import { questionInput } from '../packages/sdk/dist/index.js';

const wait = (delay=80) => new Promise(resolve=>setTimeout(resolve,delay));
async function open(context:TestContext, custom:boolean|'briefing'=false, columns = 106, language: 'zh' | 'en' = 'zh') {
  const sample = fixture([],{model:'test-model',uiAnimations:false,language,uiMouse:true});
  const extensions = new Extensions(sample.store.locations);
  if (custom === 'briefing') {
    const directory = join(sample.root,'briefing');
    cpSync(new URL('../examples/briefing/',import.meta.url),directory,{recursive:true});
    const product = await buildAddon(directory);
    const item = await install(extensions.addons,'project',directory);
    extensions.addons.setEnabled(item.id,true,product.digest);
  } else if (custom) {
    const root = join(sample.root,'custom');mkdirSync(root);
    writeFileSync(join(root,'addon.json'),JSON.stringify({id:'demo.ui',name:'Demo',description:'Demo UI',version:'1.0.0',apiVersion:'1',source:'index.tsx',permissions:['ui','ui.layout']}));
    writeFileSync(join(root,'index.tsx'),[
      "import {defineAddon} from '@ohmycli/sdk';", "import {Column, Host, Text, Button, Input} from '@ohmycli/ui';",
      "export default defineAddon({id:'demo.ui', views:{layout:<Column><Text>Replacement layout</Text><Host slot='composer'/></Column>,statusBar:<Text>Demo status</Text>},",
      "commands:[{name:'demo',title:'Open demo',execute:()=> <Column><Input id='message' label='Value'/><Button action='send'>Submit form</Button></Column>}],",
      "onAction:(action, values) => <Text>Done: {values.message}</Text>});",
    ].join('\n'));
    const product = await buildAddon(root);
    const item = await install(extensions.addons,'project',root);
    extensions.addons.setEnabled(item.id,true,product.digest);
  }
  const controller = new AgentController(sample.store,sample.config,()=>sample.provider,sample.session.id,{extensions});
  const app = render(<TerminalApp controller={controller} dimensions={{columns,rows:34}}/>);
  Object.defineProperty(app.stdout,'columns',{value:columns,configurable:true});app.stdout.emit('resize');
  context.after(async()=>{app.unmount();app.cleanup();await controller.close();await extensions.close();sample.close();});
  const screen = () => app.lastFrame() ?? '';
  const expect = async (pattern:RegExp) => {
    for (let retry=0;retry<80 && !pattern.test(screen());retry++) await wait(50);
    assert.match(screen(),pattern);
  };
  const press = async (text:string) => {app.stdin.write(text); await wait();};
  await wait();
  return {sample,controller,app,screen,expect,press};
}

test('BTW docks alongside chat, switches drafts and requires confirmation before sending to the main thread', async context => {
  const { sample, controller, press, screen, expect } = await open(context);
  await press('/btw'); await press('\r');
  await expect(/BTW 侧聊/);
  assert.match(screen(), /ohmycli 2\./);
  assert.equal(sample.provider.requests.length, 0);
  await press('side draft'); await press('\t'); await press('main draft');
  assert.match(screen(), /side draft/);
  assert.match(screen(), /main draft/);
  await press('\t');
  sample.provider.script.push(reply('A side answer'));
  await press('\r'); await expect(/A side answer/);
  await press('\u000e'); await expect(/审核通知/);
  assert.equal(sample.store.historyItems(sample.session.id).length, 0);
  await press('\u001b');
  await press('/notify corrected plan'); await press('\r'); await expect(/审核通知/);
  assert.equal(sample.provider.requests.length, 1);
  sample.provider.script.push(reply('Noted'), reply('Plan'));
  await press('\r'); await controller.waitForIdle();
  await expect(/已通知主线程/);
  assert.deepEqual(controller.session().instructions.map(item => item.text), ['[BTW] corrected plan']);
  assert.match(screen(), /main draft/);
  await press('\u000f'); await expect(/Noted/);
  await press('\u000f'); await press('\u001b');
  assert.doesNotMatch(screen(), /BTW 侧聊|A side answer/);
  assert.match(screen(), /main draft/);
});

test('BTW narrow drawer scrolls independently and defers to questions and native approvals', async context => {
  const { sample, controller, app, press, screen, expect } = await open(context, false, 68, 'en');
  const answer = Array.from({ length: 70 }, (_, index) => 'Line ' + (index + 1)).join('\n\n');
  sample.provider.script.push(reply(answer));
  await press('/btw Explain'); await press('\r'); await expect(/Line 70/);
  assert.match(screen(), /BTW Side chat/);
  assert.doesNotMatch(screen(), /ohmycli 2\./);
  assert.ok(screen().split('\n').every(line => stringWidth(line) <= 68));
  assert.ok(screen().split('\n').length < 34);
  app.stdin.emit('ohmycli:wheel', { x: 12, y: 12, direction: -1, ctrl: true });
  await wait(100);
  assert.doesNotMatch(screen(), /Line 70/);
  await press('\u001b[6~'); await expect(/Line 70/);
  await press('my draft'); await press('\t'); await expect(/ohmycli 2\./);
  assert.doesNotMatch(screen(), /my draft/);
  await press('\t'); await expect(/my draft/);
  const approval = controller.approvals.request({sessionId:sample.session.id,workspace:sample.root,operations:[{title:'Review file',detail:'Disk write'}]});
  await expect(/Review file/);
  assert.doesNotMatch(screen(), /BTW Side chat/);
  assert.throws(() => controller.btw.notifyMain('no'), /prompt first/);
  await press('\u001b'); assert.equal(await approval, 'deny');
  const ask = controller.questions.request(questionInput.parse({questions:[{id:'field',type:'text',question:'Choose a topic'}]}));
  await expect(/Choose a topic/); await press('\u001b'); assert.equal((await ask).status, 'cancelled');
  await expect(/my draft/);
  await press('\u0015'); await press('/clear'); await press('\r');
  await expect(/Side chat cleared/);
  assert.equal(sample.provider.requests.length, 1);
});

test('BTW stops a side request without interrupting an active main task and restores the custom layout', async context => {
  const { sample, controller, screen, press, expect } = await open(context, true);
  await expect(/Replacement layout/);
  let finishMain!: () => void;
  let finishSide!: () => void;
  sample.provider.script.push(() => new Promise(resolve => { finishMain = () => resolve(reply('Main done')); }),
    () => new Promise(resolve => { finishSide = () => resolve(reply('Ignored')); }), reply('Title'));
  controller.submit('Main question');
  await wait(120);
  await press('/btw Other question'); await press('\r'); await expect(/BTW 侧聊/);
  assert.doesNotMatch(screen(), /Replacement layout/);
  assert.equal(controller.btw.busy, true);
  await press('\u0003');
  assert.equal(controller.btw.busy, false);
  assert.equal(controller.activeId, sample.session.id);
  finishSide(); finishMain(); await controller.waitForIdle();
  assert.equal(controller.session().status, 'idle');
  assert.deepEqual(sample.store.btwTurns(sample.session.id), []);
  await press('\u001b'); await expect(/Replacement layout/);
});

test('question dialog accepts multi-select, back, custom input and keeps answers in the timeline',async context=>{
  const {sample,controller,press,expect} = await open(context);
  sample.provider.script.push(reply('',[call('choice','askUserQuestion',{questions:[
    {id:'color',type:'single',question:'Theme?',options:[{label:'Night',recommended:true},{label:'Day'}]},
    {id:'channels',type:'multiple',question:'Channels?',options:[{label:'Email'},{label:'Phone'}]},
    {id:'topic',type:'text',question:'Subject?'},
  ]})]),reply('Ready now'));
  controller.submit('帮我做个表单');
  await expect(/Theme\?/);await press('2');await press('\r');await expect(/Channels\?/);
  await press('\u001b[Z');await expect(/Theme\?/);await press('\r');
  await press(' ');await press('\u001b[B');await press(' ');await press('\r');
  await expect(/Subject\?/);await press('季度简报');await press('\r');await expect(/Ready now/);
  assert.deepEqual(JSON.parse(sample.store.toolRun(sample.session.id,'choice')!.result!).data.answers,{color:'Day',channels:['Email','Phone'],topic:'季度简报'});
  await press('\u000f');await expect(/Email,Phone/);
});

test('framework addon replaces shell, returns to standard, invokes isolated UI and never covers approvals',async context=>{
  const {sample,screen,controller,press,expect} = await open(context,true);
  await expect(/Replacement layout/);
  const ask = controller.questions.request(questionInput.parse({questions:[{id:'input',type:'text',question:'Preferred topic?'}]}));
  await expect(/Preferred topic/);await press('\u001b');assert.equal((await ask).status,'cancelled');
  const approval = controller.approvals.request({sessionId:sample.session.id,workspace:sample.root,operations:[{title:'Native approval only',detail:'Disk write'}]});
  await expect(/Native approval only/);assert.doesNotMatch(screen(),/Replacement layout/);
  await press('\u001b');assert.equal(await approval,'deny');
  await press('\u000c');await expect(/Demo status/);
  await press('/demo');await press('\r');await expect(/Submit form/);
  await press('hello');await press(' ');await press('word');await press('\u001b[D');await press('l');
  await press('\t');await press('\r');await expect(/Done: hello world/);
  await press('\u001b');await press('/addons');await press('\r');await expect(/ohmycli.filesystem/);
  assert.equal(sample.provider.requests.length,0);
});

test('briefing desk works from the keyboard and readonly mode unloads then restores addons', async context => {
  const {controller,screen,expect,press,sample} = await open(context,'briefing');
  await expect(/BRIEFING/);
  const original = controller.harness();
  assert.ok(original.tools.external.has('survey_summary'));
  await press('\u0012');await expect(/New brief|新建简报/);
  await press('Quarterly updates');await press('\t');await press('\t');await press('\u001b[C');await press('\t');await press('\r');
  await expect(/Choose a tone|选择语气/);
  assert.doesNotMatch(screen(),/New brief|新建简报/);
  await press('2');await press('\r');await expect(/Local preview|本地预览/);
  assert.match(screen(),/Quarterly updates/);assert.match(screen(),/Slides|幻灯片/);
  await press('\u001b');await expect(/BRIEFING/);
  controller.updateSettings({permissionMode:'readonly'});
  await wait(180);
  assert.doesNotMatch(screen(),/BRIEFING/);
  assert.equal(controller.harness(),original);
  assert.equal(original.tools.external.size,0);
  assert.doesNotMatch(JSON.stringify(original.tools.definitions()),/survey_summary/);
  assert.match((await original.tools.execute('file_create',{path:'blocked.txt',content:'blocked'})).full,/PERMISSION_DENIED/);
  controller.updateSettings({permissionMode:'standard'});
  await expect(/BRIEFING/);
  assert.ok(controller.harness().tools.external.has('survey_summary'));
  assert.equal(sample.provider.requests.length,0);
});

test('alias help and argument completion produce an editable draft without submitting a model request', async context => {
  const {controller,press,expect,screen,sample} = await open(context,'briefing');
  await expect(/BRIEFING/);
  await press('/help ol'); await press('\r');
  await expect(/\/outline <topic>/);
  assert.match(screen(),/\/ol 季度调研/);
  await press('\u001b'); await press('/ol 季'); await expect(/季度调研/);
  await press('\t'); await expect(/\/ol 季度调研/);
  await press('\r'); await expect(/请为以下主题拟一份简报提纲：季度调研/);
  assert.equal(sample.provider.requests.length,0);
  assert.equal(controller.session().instructions.length,0);
  sample.provider.script.push(reply('Draft sent successfully'));
  await press('，用中文'); await press('\r');
  await expect(/Draft sent successfully/);
  assert.match(controller.session().instructions[0]!.text,/季度调研，用中文/);
});

test('ordinary keystrokes reuse addon metadata and persisted chat until invalidated', async context => {
  const {controller,press,sample,expect} = await open(context);
  const addons = controller.extensions!.addons;
  const list = context.mock.method(addons,'list');
  const settings = context.mock.method(addons,'settings');
  const events = context.mock.method(sample.store,'recentEvents');
  for (const letter of 'hello') await press(letter);
  await expect(/hello/);
  assert.equal(list.mock.callCount(),0);
  assert.equal(settings.mock.callCount(),0);
  assert.equal(events.mock.callCount(),0);
  addons.reload();controller.refreshExtensions();await wait(120);
  assert.ok(list.mock.callCount()>0);
  assert.ok(events.mock.callCount()>0);
  await expect(/hello/);
});

test('UI transport rejects malformed and deep trees and clips terminal escapes',()=>{
  const item = Card({title:'Stats',children:[Row({children:[Text({children:'\u001b[2JOK'})]}),Progress({value:25})]});
  const output = addonLines(safeNode(item)!,46).map(line=>line.text).join('\n');
  assert.match(output,/Stats[\s\S]*OK[\s\S]*25%/);assert.doesNotMatch(output,/\u001b/);
  assert.equal(safeNode({type:'Text',props:{height:1e6},children:[]}),null);
  let deep = item;
  for(let index=0;index<50;index++) deep=Card({children:deep});
  assert.equal(safeNode(deep),null);
});
