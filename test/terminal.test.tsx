import React from 'react';
import { VERSION } from '../src/version.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { render } from 'ink';
import xterm from '@xterm/headless';
import type { Terminal as TerminalEmulator } from '@xterm/headless';
import { call, fixture, reply } from './helpers.js';
import { AgentController } from '../src/controller.js';
import { loadConfig } from '../src/config.js';
import { Extensions } from '../src/extensions.js';
import { ModelInterfaces } from '../src/model-interfaces.js';
import { readPermissions, savePermissions } from '../src/permissions/policy.js';
import { scopePaths, type StorageScope } from '../src/scopes.js';
import { TerminalApp } from '../src/ui/app.js';
import { palette, terminalColors } from '../src/ui/colors.js';
import { MouseInputTap } from '../src/ui/mouse-input.js';
import { openWindowTitle } from '../src/ui/window-title.js';
import type { Provider } from '../src/types.js';
import { setTimeout as delay } from 'node:timers/promises';
import chalk from 'chalk';
import stringWidth from 'string-width';
import { screenshotResponse } from './fixtures/fullscreen.js';

class TerminalInput extends PassThrough {
  isTTY = true;
  isRaw = false;
  setRawMode(value: boolean): this { this.isRaw = value; return this; }
}
class TerminalOutput extends Writable {
  isTTY = true;
  columns = 100;
  rows = 30;
  chunks: string[] = [];
  constructor(readonly terminal: TerminalEmulator) { super(); }
  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const value = chunk.toString(); this.chunks.push(value); this.terminal.write(value, callback);
  }
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 100));

function textPosition(screen: string, text: string, fromBottom = false): { x: number; y: number } {
  const rows = screen.split('\n');
  const row = fromBottom ? rows.findLastIndex(line => line.includes(text)) : rows.findIndex(line => line.includes(text));
  assert.ok(row >= 0, `Expected to find ${text} in the terminal`);
  const line = rows[row]!;
  return { x: stringWidth(line.slice(0, fromBottom ? line.lastIndexOf(text) : line.indexOf(text))) + 1, y: row + 1 };
}

function clickText(stdin: TerminalInput, screen: string, text: string, fromBottom = false): void {
  const { x, y } = textPosition(screen, text, fromBottom);
  stdin.write(`\u001b[<0;${x};${y}M\u001b[<0;${x};${y}m`);
}

function assertTransparentCorners(terminal: TerminalEmulator, { x, y }: { x: number; y: number }, width: number, height: number): void {
  const right = x + width - 1;
  const bottom = y + height - 1;
  for (const [column, row, mark] of [[x, y, '╭'], [right, y, '╮'], [x, bottom, '╰'], [right, bottom, '╯']] as const) {
    const cell = terminal.buffer.active.getLine(row - 1)!.getCell(column - 1)!;
    assert.equal(cell.getChars(), mark);
    assert.ok(cell.isBgDefault(), `corner ${mark} should show the terminal background`);
  }
}

test('native terminal preserves editing across resize and mouse navigation, and restores the shell', async t => {
  const oldTerm = process.env.TERM; process.env.TERM = 'xterm-256color';
  const previousColor = chalk.level; chalk.level = 3;
  const f = fixture([], { model: 'test-model' });
  f.session.state.plan = [{ id: 'inspect', text: '检查实现', status: 'done' }, { id: 'verify', text: '验证结果', status: 'doing' }];
  f.store.saveSession(f.session);
  const previous = f.store.createSession(f.provider.identity);
  previous.title = '历史会话样例'; f.store.saveSession(previous);
  await f.harness.tools.changes.perform('file_create', ['mouse-change.txt'], () => {
    f.harness.tools.workspace.write('mouse-change.txt', '差异内容\n', null);
  });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true,
    windowOptions: { pushTitle: true, popTitle: true } });
  const stdout = new TerminalOutput(terminal);
  const stdin = new TerminalInput();
  const input = new MouseInputTap(stdin);
  let title = '';
  terminal.onTitleChange(value => { title = value; });
  const windowTitle = openWindowTitle(f.root, stdout);
  await new Promise<void>(resolve => terminal.write('\u001b]2;Workspace PowerShell\u0007PS> previous command\r\nOLD_SHELL_HISTORY_MARKER\r\n', resolve));
  const app = render(<TerminalApp controller={controller} onTitleChange={windowTitle.update} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async (): Promise<void> => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = (): string => Array.from({ length: terminal.rows }, (_, row) => terminal.buffer.active.getLine(terminal.buffer.active.viewportY + row)?.translateToString(true) ?? '').join('\n');
  t.after(async () => { app.unmount(); await controller.close(); input.dispose(); windowTitle.restore(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); chalk.level = previousColor; if (oldTerm === undefined) delete process.env.TERM; else process.env.TERM = oldTerm; });
  await flush();
  assert.equal(title, `ohmycli · ${basename(f.root)}`);
  assert.equal(terminal.buffer.active.type, 'alternate');
  assert.equal(terminal.modes.mouseTrackingMode, 'any');
  assert.ok(terminal.buffer.active.getLine(0)!.getCell(0)!.isBgDefault(), 'the outer gutter uses the terminal background');
  assert.ok(terminal.buffer.active.getLine(terminal.rows - 1)!.getCell(0)!.isBgDefault(), 'the final terminal row shares that background');
  assert.ok(!screen().includes('OLD_SHELL_HISTORY_MARKER'));
  assert.ok((screen()).includes('ohmycli ' + VERSION));
  assert.match(screen(), /输入消息/);
  assert.match(screen(), /最近会话/);
  assertTransparentCorners(terminal, textPosition(screen(), '╭'), 24, 26);
  const selected = textPosition(screen(), '▏ 对话');
  const indicator = terminal.buffer.active.getLine(selected.y - 1)!.getCell(selected.x - 1)!;
  assert.equal(indicator.getFgColor(), Number.parseInt(palette.accent.slice(1), 16));
  assert.equal(indicator.getBgColor(), Number.parseInt(terminalColors.selected.slice(1), 16));
  clickText(stdin, screen(), '/help'); await flush();
  assert.match(screen(), /帮助[\s\S]*返回 Esc/);
  stdin.write('\u001b'); await flush();
  assert.match(screen(), /继续历史对话/);
  assert.equal(f.provider.requests.length, 0);
  const hoverPosition = textPosition(screen(), '变更');
  const foreground = () => terminal.buffer.active.getLine(hoverPosition.y - 1)!.getCell(hoverPosition.x - 1)!.getFgColor();
  const beforeHover = foreground();
  stdin.write(`\u001b[<35;${hoverPosition.x};${hoverPosition.y}M`); await flush();
  assert.notEqual(foreground(), beforeHover, 'mouse movement should animate the hovered action');
  stdin.write('\u001b[<35;1;1M'); await flush();
  assert.ok(stdout.chunks.join('').includes('\u001b[5 q'), 'native blinking-bar style must be requested');
  assert.ok(stdout.chunks.join('').includes('\u001b[?25h'), 'editing cursor must be visible');
  // xterm 6 keeps VT cursor overrides separately; its public options/DECRQSS report defaults.
  const cursorModes = (terminal as unknown as { _core: { coreService: { decPrivateModes: { cursorStyle: string; cursorBlink: boolean } } } })._core.coreService.decPrivateModes;
  assert.equal(cursorModes.cursorStyle, 'bar');
  assert.equal(cursorModes.cursorBlink, true);
  const initialY = terminal.buffer.active.cursorY;
  stdin.write('中文'); await flush();
  const buffer = terminal.buffer.active;
  assert.equal(buffer.cursorY, initialY, 'single-line input must remain pinned');
  assert.ok(buffer.getLine(buffer.cursorY)!.translateToString(false, 0, buffer.cursorX).endsWith('中文'));
  const afterTextX = buffer.cursorX;
  stdin.write('\u001b[D'); await flush();
  assert.equal(terminal.buffer.active.cursorX, afterTextX - 2);
  assert.equal(terminal.buffer.active.getLine(terminal.buffer.active.cursorY)!.getCell(terminal.buffer.active.cursorX)!.getChars(), '文');
  const dockedX = terminal.buffer.active.cursorX;
  clickText(stdin, screen(), '◫ 侧栏'); await flush(); await flush(); await flush();
  assert.ok(!screen().includes('最近会话'));
  assert.ok(terminal.buffer.active.cursorX < dockedX);
  stdin.write('\u0002'); await flush(); await flush(); await flush();
  assert.match(screen(), /最近会话/);
  assert.equal(terminal.buffer.active.cursorX, dockedX);
  for (const [columns, rows] of [[48, 14], [210, 12], [210, 45], [80, 24]]) {
    stdout.columns = columns!; stdout.rows = rows!; terminal.resize(columns!, rows!); stdout.emit('resize'); await flush();
    assert.ok(terminal.buffer.active.cursorX < columns! && terminal.buffer.active.cursorY < rows!);
    assert.equal(terminal.buffer.active.getLine(terminal.buffer.active.cursorY)!.getCell(terminal.buffer.active.cursorX)!.getChars(), '文');
    assert.ok(!screen().includes('OLD_SHELL_HISTORY_MARKER'));
    assert.match(screen(), /上下文/);
  }
  clickText(stdin, screen(), '◫ 侧栏'); await flush(); await flush(); await flush();
  assert.match(screen(), /最近会话/);
  assert.match(screen(), /历史会话样例/);
  const drawer = textPosition(screen(), '╭');
  assertTransparentCorners(terminal, drawer, 32, 15);
  assert.equal(terminal.buffer.active.getLine(drawer.y)!.getCell(drawer.x)!.getBgColor(), Number.parseInt(terminalColors.surface.slice(1), 16));
  assert.match(screen(), /中文/);
  clickText(stdin, screen(), '↑ 发送'); await flush(); await flush(); await flush();
  assert.ok(!screen().includes('最近会话'));
  assert.match(screen(), /中文/);
  assert.equal(f.provider.requests.length, 0);
  stdin.write('\u0002'); await flush(); await flush(); await flush();
  assert.match(screen(), /最近会话/);
  stdin.write('\u001b'); await flush(); await flush(); await flush();
  assert.ok(!screen().includes('最近会话'));
  assert.match(screen(), /中文/);
  clickText(stdin, screen(), '上下文'); await flush();
  assert.match(screen(), /上下文快照/); assert.match(screen(), /中文/);
  clickText(stdin, screen(), '返回 Esc'); await flush();
  clickText(stdin, screen(), '计划 1/2'); await flush();
  assert.match(screen(), /验证结果/); assert.match(screen(), /中文/);
  clickText(stdin, screen(), '返回 Esc'); await flush();
  clickText(stdin, screen(), '/ 命令'); await flush();
  clickText(stdin, screen(), '/help'); await flush();
  assert.match(screen(), /聊天与执行/);
  assert.match(screen(), /中文/);
  clickText(stdin, screen(), '变更', true); await flush();
  clickText(stdin, screen(), 'mouse-change.txt'); await flush(); await flush();
  assert.match(screen(), /文件差异/);
  assert.match(screen(), /\+差异内容/);
  const diffCell = textPosition(screen(), '+差异内容');
  const cell = terminal.buffer.active.getLine(diffCell.y - 1)!.getCell(diffCell.x - 1)!;
  assert.equal(cell.getFgColor(), Number.parseInt(palette.success.slice(1), 16));
  assert.ok(cell.isBgDefault());
  clickText(stdin, screen(), '返回 Esc'); await flush();
  assert.match(screen(), /mouse-change.txt/);
  clickText(stdin, screen(), '会话', true); await flush();
  clickText(stdin, screen(), previous.title); await flush();
  assert.equal(controller.selectedId, previous.id);
  assert.equal(title, `ohmycli · ${basename(f.root)} · ${previous.title}`);
  assert.match(screen(), /中文/);
  clickText(stdin, screen(), '中文'); await flush();
  assert.equal(terminal.buffer.active.getLine(terminal.buffer.active.cursorY)!.getCell(terminal.buffer.active.cursorX)!.getChars(), '中');
  assert.equal(f.provider.requests.length, 0);
  // Exercise the user command, not only a programmatic unmount: no state updates
  // may be queued after Ink starts tearing down its renderer.
  stdin.write('\u0005'); await flush(); stdin.write('\u0015'); await flush();
  stdin.write('/exit'); await flush(); stdin.write('\r');
  await app.waitUntilExit(); windowTitle.restore(); await new Promise<void>(resolve => terminal.write('', resolve));
  assert.equal(title, 'Workspace PowerShell');
  assert.equal(terminal.buffer.active.type, 'normal');
  assert.equal(terminal.modes.mouseTrackingMode, 'none');
  assert.match(screen(), /OLD_SHELL_HISTORY_MARKER/);
  assert.equal(cursorModes.cursorStyle, undefined);
  assert.equal(cursorModes.cursorBlink, undefined);
});

test('Running panel opens from the sidebar and compact layout, shows live output and stops a job', async t => {
  const f = fixture([], { allowCommands: true, uiAnimations: false });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal);
  const stdin = new TerminalInput();
  const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  t.after(async () => { app.unmount(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  const job = controller.background.start(f.session.id, { executable: process.execPath, cwd: '.', label: '后台构建', timeoutMs: 30000,
    args: ['-e', 'process.stdout.write("x".repeat(4100)+"\\n实时构建日志\\n"); setInterval(() => {}, 1000)'] });
  await flush();
  clickText(stdin, screen(), '运行中'); await flush();
  assert.match(screen(), /后台构建/);
  assert.match(screen(), /执行中/);
  clickText(stdin, screen(), '后台构建'); await flush();
  const deadline = Date.now() + 5000;
  while (!controller.background.output(controller.background.get(job.id), 'stdout', 80).text.includes('实时构建日志') && Date.now() < deadline) await delay(25);
  stdin.write('\u001b[6~'); await flush();
  assert.match(screen(), /(?:^|│)[ \t]*实时构建日志[ \t]*▎?$/m);
  clickText(stdin, screen(), '停止任务');
  await flush(); await controller.background.waitForAll(); await flush();
  assert.equal(controller.background.get(job.id).status, 'cancelled');
  clickText(stdin, screen(), '输出'); await flush();
  assert.match(screen(), /下一页/);
  clickText(stdin, screen(), '下一页'); await flush();
  assert.match(screen(), /(?:^|│)[ \t]*实时构建日志[ \t]*▎?$/m);

  stdout.columns = 53; stdout.rows = 18; terminal.resize(53, 18); stdout.emit('resize'); await flush();
  stdin.write('\u0007'); await flush();
  assert.match(screen(), /后台构建/);
  assert.match(screen(), /已停止/);
  stdin.write('\r'); await flush();
  assert.match(screen(), /耗时 \/ 上限/);
  assert.equal(f.provider.requests.length, 0);
});

for (const compact of [true, false]) test(`thinking shows one status without a summary or transcript placeholder (compact=${compact})`, async context => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const sample = fixture([async () => { await gate; return reply('正式答复'); }, reply('整理记录')],
    { uiAnimations: false, uiCompactMessages: compact, uiAssistantName: '小满' });
  sample.store.event(sample.session.id, 'turn_item', { kind: 'assistant', reply: reply('上次答复'), summary: '历史摘要内容' });
  const controller = new AgentController(sample.store, sample.config, () => sample.provider, sample.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 42, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal), stdin = new TerminalInput(), tap = new MouseInputTap(stdin);
  stdout.rows = terminal.rows;
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true) ?? '').join('\n');
  context.after(async () => { release(); app.unmount(); await controller.close(); tap.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); sample.close(); });
  await flush(); controller.submit('帮我整理'); await flush();
  assert.match(screen(), /上次答复/);
  assert.equal(screen().match(/小满/g)?.length, 1);
  assert.equal(screen().match(/思考中/g)?.length, 1);
  assert.doesNotMatch(screen(), /摘要|思考中\s+\d+s/);
  stdin.write('草稿保留'); await flush();
  clickText(stdin, screen(), '思考中'); await flush();
  stdin.write('\u0012'); await flush();
  assert.match(screen(), /草稿保留/);
  assert.doesNotMatch(screen(), /摘要/);
  release(); await controller.waitForIdle(); await flush();
  assert.match(screen(), /正式答复/);
  assert.doesNotMatch(screen(), /思考中|摘要/);
});

test('native approval modal scrolls, defaults to deny and keeps the underlying editor intact', async context => {
  const workspace = fixture([], { permissionMode: 'standard', uiAnimations: false });
  const controller = new AgentController(workspace.store, workspace.config, () => workspace.provider, workspace.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal);
  const stdin = new TerminalInput();
  const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) ?? '').join('\n');
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  context.after(async () => { app.unmount(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); workspace.close(); });
  await flush();
  await press('正在编辑');
  const file = { path: 'draft.txt', content: 'paragraph\n'.repeat(50) + 'last-line' };
  const registry = controller.harness().tools;
  const denied = registry.execute('file_create', file);
  await flush();
  assert.match(screen(), /需要授权 · 1 项操作/);
  assert.match(screen(), /4\. 拒绝/);
  assert.doesNotMatch(screen(), /last-line/);
  await press('\u001b[<65;60;10M');
  assert.match(screen(), /需要授权 · 1 项操作 +4–/);
  await press('\u001b[F');
  assert.match(screen(), /last-line/);
  await press('\r');
  assert.match((await denied).full, /PERMISSION_DENIED/);
  assert.equal(existsSync(join(workspace.root, file.path)), false);
  const accepted = registry.execute('file_create', file);
  await flush();
  await press('1');
  assert.equal(existsSync(join(workspace.root, file.path)), false);
  await press('\r');
  assert.equal((await accepted).ok, true);
  assert.match(screen(), /正在编辑/);
  assert.doesNotMatch(screen(), /需要授权/);
  await press('\u0002');
  assert.doesNotMatch(screen(), /最近会话/);
  const saved = () => loadConfig(workspace.root, {}, workspace.store.locations.user);
  assert.equal(saved().uiSidebarHidden, true);
  controller.updateSettings({ uiRememberSidebar: false });
  await flush();
  await press('\u0002');
  assert.match(screen(), /最近会话/);
  assert.equal(saved().uiSidebarHidden, true);
});

test('Settings groups controls, confirms choices and preserves text edits on resize', async t => {
  const f = fixture();
  const controller = new AgentController(f.store, f.config);
  const initial = controller.selectedId;
  f.store.event(initial, 'turn_item', { kind: 'user', text: '已保存的问题' });
  f.store.event(initial, 'turn_item', { kind: 'assistant', reply: reply('已保存的回复') });
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string, fromBottom = false) => { clickText(stdin, screen(), label, fromBottom); await flush(); };
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  const replace = async (value: string) => { await press('\u0015'); await press(value); };
  t.after(async () => { app.unmount(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  await flush(); await press('保留这条草稿');
  await click('设置'); await click('鼠标操作');
  assert.equal(controller.config.uiMouse, false);
  assert.equal(terminal.modes.mouseTrackingMode, 'none');
  await press('\u0014'); await press('\u0014'); await press('\u001b[B'); await press(' ');
  assert.equal(controller.config.uiMouse, true);
  assert.equal(terminal.modes.mouseTrackingMode, 'any');
  await click('界面动效');
  assert.equal(controller.config.uiAnimations, false);
  await click('界面语言'); await click('English');
  assert.equal(loadConfig(f.root, {}, f.store.locations.user).language, 'en');
  assert.match(screen(), /Interface[\s\S]*Animations[\s\S]*Language.*English/);
  await click('Permissions');
  assert.match(screen(), /Permission mode.*Full access/);
  assert.doesNotMatch(screen(), /Clear remembered approvals/);
  await click('Interface');
  await press('\u001b');
  assert.match(screen(), /You[\s\S]*已保存的问题[\s\S]*Assistant[\s\S]*已保存的回复[\s\S]*保留这条草稿/);
  await click('Settings'); await click('Language'); await click('Chinese (Simplified)');
  assert.equal(controller.config.language, 'zh');
  assert.match(screen(), /界面语言.*简体中文/);
  assert.equal(controller.selectedId, initial);
  assert.equal(controller.config.uiCompactMessages, true);
  await click('紧凑对话');
  assert.equal(controller.config.uiCompactMessages, false);
  await click('助手名称'); await replace('项目搭档'); await click('保存');
  assert.equal(controller.config.uiAssistantName, '项目搭档');
  await click('用户名称'); await replace('项目成员'); await click('保存');
  assert.equal(controller.config.uiUserName, '项目成员');
  assert.equal(controller.selectedId, initial);
  await press('\u001b');
  assert.match(screen(), /│ 项目成员 +\d{2}:\d{2}:\d{2}[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]* 已保存的问题/);
  assert.match(screen(), / 项目搭档 +\d{2}:\d{2}:\d{2}[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]* 已保存的回复/);
  await press('\u0014');

  await click('滚轮步长'); await replace('25'); await press('\r');
  assert.equal(controller.config.uiScrollLines, 3);
  assert.match(screen(), /25/);
  assert.match(screen(), /1–20 行/);
  await replace('6'); await click('保存');
  assert.equal(controller.config.uiScrollLines, 6);
  await click('模型与请求');
  assert.doesNotMatch(screen(), /界面动效/);
  assert.match(screen(), /持久推理/);
  assert.doesNotMatch(screen(), /自适应思考/);
  await click('推理速度');
  assert.doesNotMatch(screen(), /Ultrafast/);
  await click('Fast');
  assert.equal(controller.config.speedMode, 'fast');
  assert.equal(controller.selectedId, initial);
  await click('流式重试次数'); await press('\u001b[B');
  assert.equal(controller.config.streamRetries, 1);
  await press('\u001b');
  assert.equal(controller.config.streamRetries, 1);
  await click('流式重试次数'); await click('2 次');
  assert.equal(controller.config.streamRetries, 2);

  assert.match(screen(), /单次输出上限.*跟随服务端/);
  assert.doesNotMatch(screen(), /Chat 输出字段/);
  await click('单次输出上限'); await replace('16k'); await press('\r');
  assert.equal(controller.config.maxOutputTokens, 16000);
  assert.match(screen(), /Chat 输出字段/);
  await click('单次输出上限'); await press('\u0015'); await press('\r');
  assert.equal(controller.config.maxOutputTokens, null);

  await click('待设置'); await press('\u001b[200~offline-settings-model\u001b[201~'); await press('\r');
  assert.equal(controller.config.model, 'offline-settings-model');
  assert.notEqual(controller.selectedId, initial);
  assert.equal(controller.session().providerIdentity, 'chat:https://api.openai.com/v1:offline-settings-model');

  await click('上下文', true);
  assert.match(screen(), /模型窗口.*默认 · 128,000/);
  assert.match(screen(), /单次输入上限.*自动 · 103,424/);
  assert.match(screen(), /压缩阈值.*80% · 82,739/);
  assert.match(screen(), /起始工作目标.*64,000/);
  assert.doesNotMatch(screen(), /固定工作目标|工具历史额度|阶段整理阈值/);
  await click('模型窗口'); await replace('256k'); await press('\r');
  assert.match(screen(), /单次输入上限.*自动 · 231,424/);
  assert.match(screen(), /压缩阈值.*80% · 185,139/);
  await click('单次输入上限'); await replace('200k'); await press('\r');
  await click('模型窗口'); await press('\u0015'); await press('\r');
  assert.match(screen(), /单次输入上限.*200,000 → 103,424/);
  await click('单次输入上限'); await press('\u0015'); await press('\r');
  assert.match(screen(), /单次输入上限.*自动 · 103,424/);
  await click('单次输入上限'); await replace('100k'); await press('\r');
  assert.match(screen(), /压缩阈值.*80% · 80,000/);
  await click('压缩阈值'); await replace('101%'); await press('\r');
  assert.match(screen(), /1%–100%/);
  await replace('40k'); await press('\r');
  assert.equal(controller.budgetInfo().softLimitTokens, 40_000);
  await click('自动压缩');
  assert.doesNotMatch(screen(), /压缩阈值/);
  assert.equal(controller.budgetInfo().autoCompact, false);
  await click('自动压缩');
  await click('压缩阈值'); await replace('75%'); await press('\r');
  assert.match(screen(), /压缩阈值.*75% · 75,000/);
  await click('工作目标策略'); await click('固定');
  assert.match(screen(), /固定工作目标/);
  assert.doesNotMatch(screen(), /起始工作目标/);
  await click('工具与执行');
  assert.match(screen(), /严格工具参数[\s\S]*工具按需加载[\s\S]*预读相关文件/);
  assert.doesNotMatch(screen(), /轮次上限|失败上限|工具输出预览|额度/);
  await click('操作权限'); await click('标准审批');
  assert.equal(controller.config.permissionMode, 'standard');
  await click('权限');
  assert.match(screen(), /权限模式.*标准审批/);
  await click('权限模式'); await click('只读');
  assert.equal(controller.config.permissionMode, 'readonly');
  assert.equal(loadConfig(f.root, {}, f.store.locations.user).permissionMode, 'readonly');
  assert.match(screen(), /当前工作区：禁止文件变更、命令和外部工具/);
  assert.doesNotMatch(screen(), /清除已记住的授权/);
  await click('权限模式'); await click('标准审批');
  savePermissions(f.store.locations, 'standard', ['a'.repeat(64)]);
  await click('清除已记住的授权'); await press('\r');
  assert.equal(readPermissions(f.store.locations)?.grants.length, 1);
  await click('清除已记住的授权'); await click('确认清除');
  assert.deepEqual(readPermissions(f.store.locations), { mode: 'standard', grants: [] });
  await click('权限模式'); await click('完全访问');
  assert.match(screen(), /确认完全访问/);
  assert.match(screen(), /调用外部工具无需审批。/);
  await press('\r');
  assert.equal(controller.config.permissionMode, 'standard');
  await click('工具与执行');
  assert.match(screen(), /操作权限.*标准审批/);
  await click('操作权限'); await click('完全访问'); await click('确认，允许直接执行');
  assert.equal(controller.config.permissionMode, 'full-access');
  assert.equal(loadConfig(f.root, {}, f.store.locations.user).permissionMode, 'full-access');
  await click('操作权限'); await click('标准审批');

  await click('后台任务'); await click('默认任务超时'); await replace('120.5');
  stdout.columns = 39; stdout.rows = 13; terminal.resize(39, 13); stdout.emit('resize'); await flush();
  assert.match(screen(), /120\.5/);
  await press('\r');
  assert.equal(controller.config.backgroundTimeoutMs, 120500);
  await press('\r'); await replace('240'); await press('\u001b');
  assert.equal(controller.config.backgroundTimeoutMs, 120500);
  await press('\u001b');
  assert.match(screen(), /保留这条草稿/);
  await click('设置', true);
  assert.match(screen(), /默认任务超时/);
  await press('\u001b[C');
  assert.match(screen(), /切换当前会话库/);
  await press('\u001b[C');
  assert.match(screen(), /聊天与输入宽度.*144 列/);
  assert.match(screen(), /隐藏侧栏后宽度.*168 列/);
  await press('\u001b[C');
  assert.match(screen(), /界面动效/);

  const reloaded = loadConfig(f.root);
  assert.equal(reloaded.uiAnimations, false);
  assert.equal(reloaded.uiCompactMessages, false);
  assert.equal(reloaded.uiAssistantName, '项目搭档');
  assert.equal(reloaded.uiUserName, '项目成员');
  assert.equal(reloaded.uiMouse, true);
  assert.equal(reloaded.uiScrollLines, 6);
  assert.equal(reloaded.streamRetries, 2);
  assert.equal(reloaded.speedMode, 'fast');
  assert.equal(reloaded.compressionThreshold, '75%');
  assert.equal(reloaded.maxContextTokens, 100_000);
  assert.equal(reloaded.maxOutputTokens, null);
  assert.equal(reloaded.backgroundTimeoutMs, 120500);
  assert.equal(f.store.metrics(controller.selectedId).length, 0);
  await click('用户名称'); await press('\u0015'); await press('\r');
  assert.equal(loadConfig(f.root).uiUserName, '你');
});

test('Skill settings import a folder, preview and restore all package files, and create a new package', async t => {
  const f = fixture([], { uiAnimations: false });
  const paths = scopePaths(f.root, join(f.root, 'test-user-data'));
  const skill = join(paths.user, 'skills', 'scoped-review');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: scoped-review\ndescription: Inspect changes\nlicense: MIT\n---\nCheck the workspace.\n');
  const source = join(f.root, '本地 技能包');
  mkdirSync(join(source, 'references'), { recursive: true });
  mkdirSync(join(source, 'scripts'));
  for (let index = 0; index < 30; index++) mkdirSync(join(source, `subfolder-${index}`));
  writeFileSync(join(source, 'SKILL.md'), '---\nname: project-review\ndescription: 项目检查\n---\nRead references/guide.md.\n');
  writeFileSync(join(source, 'references', 'guide.md'), 'Project reference');
  writeFileSync(join(source, 'scripts', 'verify.mjs'), 'console.log("verified")');
  const extensions = new Extensions(paths);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id, { extensions });
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  let target: StorageScope | undefined;
  const app = render(<TerminalApp controller={controller} onScopeChange={scope => { target = scope; }} />,
    { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60 });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string) => { clickText(stdin, screen(), label); await flush(); };
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  t.after(async () => { app.unmount(); await controller.close(); await extensions.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  await flush(); await click('设置'); await click('存储与扩展'); await click('Skill 管理');
  assert.match(screen(), /scoped-review.*继承.*已启用/);
  await click('停用');
  assert.equal(extensions.skills.list()[0]?.enabled, false);
  assert.equal(extensions.skills.list('user')[0]?.enabled, true);
  await click('scoped-review'); await click('更多'); await click('恢复继承');
  assert.equal(extensions.skills.list()[0]?.enabled, true);
  await click('返回 Esc');
  await click('导入目录'); await click('本地 技能包/');
  assert.match(screen(), /本地 技能包\s*│/);
  await click('导入此文件夹');
  const deadline = Date.now() + 3500;
  while (!screen().includes('project-review') && Date.now() < deadline) await flush();
  assert.match(screen(), /project-review.*已启用/);
  await click('project-review');
  assert.match(screen(), /包内文件[\s\S]*SKILL\.md[\s\S]*guide\.md[\s\S]*verify\.mjs/);
  assert.match(screen(), /打开目录/);
  const directory = join(paths.project, 'skills', 'project-review');
  await click('更多'); await click('移到回收站'); await press('\r');
  assert.equal(extensions.skills.list('project').length, 0);
  assert.equal(existsSync(directory), false);
  assert.equal(readFileSync(join(source, 'references', 'guide.md'), 'utf8'), 'Project reference');
  await click('回收站'); await click('project-review');
  assert.equal(readFileSync(join(directory, 'references', 'guide.md'), 'utf8'), 'Project reference');
  assert.equal(readFileSync(join(directory, 'scripts', 'verify.mjs'), 'utf8'), 'console.log("verified")');

  await click('项目级 ▾'); await click('用户级'); await click('新建包');
  await click('技能包名称'); await press('new-skill'); await press('\r');
  await click('用途说明'); await press('技能包测试'); await press('\r'); await click('创建');
  assert.deepEqual(readdirSync(extensions.skills.packageDirectory('user', 'new-skill')).sort(), ['SKILL.md', 'assets', 'references', 'scripts']);
  await click('返回 Esc');
  await click('返回 Esc'); await click('切换当前会话库');
  clickText(stdin, screen(), '用户级');
  await app.waitUntilExit();
  assert.equal(target, 'user');
  assert.equal(f.provider.requests.length, 0);
});

test('chat completes enabled Skills at the cursor by keyboard and mouse', async t => {
  const f = fixture([reply('技能检查完成'), reply('技能检查')], { uiAnimations: false });
  const extensions = new Extensions(scopePaths(f.root, join(f.root, 'test-user-data')));
  extensions.skills.createPackage('user', { name: 'review', description: '用户审查' });
  extensions.skills.createPackage('project', { name: 'review', description: '项目审查' });
  extensions.skills.createPackage('user', { name: 'release', description: '发布检查' });
  extensions.skills.createPackage('project', { name: 'lint', description: '代码规范' });
  extensions.skills.setEnabled('project', 'lint', false);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id, { extensions });
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />,
    { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60 });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  t.after(async () => { app.unmount(); await controller.close(); await extensions.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  await flush(); await press('请用$');
  assert.match(screen(), /\$review.*项目审查/);
  assert.match(screen(), /\$release.*发布检查/);
  assert.doesNotMatch(screen(), /用户审查|\$lint/);
  await press('\u001b');
  assert.doesNotMatch(screen(), /项目审查/);

  await press('re'); await press('\u001b[B'); await press('\t');
  assert.match(screen(), /请用\$review/);
  await press('和 $x 检查'); await press('\u001b[D'.repeat(4));
  clickText(stdin, screen(), '$release'); await flush();
  assert.match(screen(), /请用\$review 和 \$release 检查/);
  assert.doesNotMatch(screen(), /发布检查/);

  await press('\u0005'); await press('，再用 $rev');
  assert.match(screen(), /\$review.*项目审查/);
  assert.doesNotMatch(screen(), /发布检查/);
  await press('\r');
  assert.match(screen(), /再用 \$review/);
  assert.equal(f.provider.requests.length, 0);
  await press('\r'); await controller.waitForIdle(); await flush();
  assert.equal(controller.session().instructions.at(-1)?.text.trim(), '请用$review 和 $release 检查，再用 $review');
  assert.match(screen(), /技能检查完成/);
});

test('instruction pack settings create, edit and enable a folder for the next chat request', async t => {
  const f = fixture([request => {
    assert.match(request.system, /Use ELI5/);
    assert.match(request.system, /用自然中文。[\s\S]*先说结果。/);
    return reply('已使用指令包');
  }, reply('指令包设置')], { uiAnimations: false });
  const extensions = new Extensions(scopePaths(f.root, join(f.root, 'test-user-data')));
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id, { extensions });
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />,
    { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60 });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string) => { clickText(stdin, screen(), label); await flush(); };
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  t.after(async () => { app.unmount(); await controller.close(); await extensions.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  await flush(); await click('设置'); await click('存储与扩展'); await click('指令包管理');
  assert.match(screen(), /language-guide.*内置.*已启用/);
  await click('language-guide'); await click('停用');
  assert.equal(extensions.instructionPacks.list().find(pack => pack.name === 'language-guide')?.enabled, false);
  await click('更多'); await click('恢复继承'); await click('返回 Esc');
  await click('新建包');
  await click('指令包名称'); await press('clear-writing'); await press('\r');
  await click('用途说明'); await press('清晰沟通'); await press('\r');
  await click('指令正文'); await press('先说结果。'); await press('\r'); await click('创建');
  assert.match(screen(), /INSTRUCTIONS\.md[\s\S]*rules\//);
  assert.equal(extensions.instructionPacks.list().find(pack => pack.name === 'clear-writing')?.enabled, false);
  await click('编辑正文'); await press('用自然中文。'); await press('\r');
  await click('启用');
  assert.equal(extensions.instructionPacks.list().find(pack => pack.name === 'clear-writing')?.enabled, true);
  await press('\u001b'); await press('\u001b'); await press('\u001b');
  await press('汇报检查结果'); await press('\r'); await controller.waitForIdle(); await flush();
  assert.match(screen(), /已使用指令包/);
});

test('MCP settings save a scoped service, mask headers, test the connection and remove the configuration', async t => {
  const f = fixture([], { uiAnimations: false });
  const paths = scopePaths(f.root, join(f.root, 'test-user-data'));
  const extensions = new Extensions(paths);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id, { extensions });
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />,
    { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60 });
  const received: Array<string | undefined> = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    received.push(req.headers.authorization);
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    const request = JSON.parse(Buffer.concat(body).toString());
    if (request.id === undefined) { res.writeHead(202).end(); return; }
    const result = request.method === 'initialize' ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' } } : { tools: [{ name: 'lookup_docs', inputSchema: { type: 'object' } }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string) => { clickText(stdin, screen(), label); await flush(); };
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  t.after(async () => {
    app.unmount(); await controller.close(); await extensions.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });

  await flush(); await click('设置'); await click('存储与扩展'); await click('MCP 管理');
  await click('项目级 ▾'); await click('用户级'); await click('新增服务');
  await click('服务名称'); await press('docs'); await press('\r');
  stdout.columns = 42; stdout.rows = 17; terminal.resize(42, 17); stdout.emit('resize'); await flush();
  await click('传输方式'); await click('stdio');
  assert.match(screen(), /可执行文件/);
  await click('传输方式'); await click('Streamable HTTP');
  await click('服务地址'); await press(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`); await press('\r');
  await click('请求头');
  const token = 'fixture-mcp-private-value';
  await press(`\u001b[200~Authorization=Bearer ${token}\r\nX-Fixture=local-only\u001b[201~`);
  assert.match(screen(), /•{5,}/);
  assert.ok(!stdout.chunks.join('').includes(token));
  await press('\r'); await click('保存');
  assert.equal(received.length, 0);
  assert.equal(extensions.mcp.list('user')[0]?.name, 'docs');
  stdout.columns = 100; stdout.rows = 30; terminal.resize(100, 30); stdout.emit('resize'); await flush();
  await click('docs'); await click('检查连接');
  const deadline = Date.now() + 3500;
  while (!screen().includes('lookup_docs') && Date.now() < deadline) await flush();
  assert.match(screen(), /lookup_docs/);
  assert.ok(received.length >= 3 && received.every(auth => auth === `Bearer ${token}`));
  await press('\u001b'); await click('docs'); await click('移除服务');
  await press('\r');
  assert.deepEqual(extensions.mcp.list('user'), []);
  assert.equal(f.provider.requests.length, 0);
});

test('Model interface management masks a pasted key, restores the selected endpoint and preserves sessions', async t => {
  const f = fixture([], { model: 'offline-model', uiAnimations: false });
  const controller = new AgentController(f.store, f.config);
  const initial = controller.selectedId;
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string) => { clickText(stdin, screen(), label); await flush(); };
  const press = async (keys: string) => { stdin.write(keys); await flush(); };
  t.after(async () => { app.unmount(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });

  await flush(); await click('设置'); await click('模型与请求'); await click('模型接口管理'); await click('新增接口');
  await click('接口协议');
  assert.match(screen(), /Responses API/);
  assert.match(screen(), /Chat Completions/);
  assert.match(screen(), /Claude Messages/);
  await click('Gemini GenerateContent');
  assert.match(screen(), /generativelanguage\.googleapis\.com/);
  await click('接口名称'); await press('本地接口'); await press('\r');
  await click('API Key');
  const key = 'fixture-secret-model-interface';
  await press(`\u001b[200~${key}\u001b[201~`);
  assert.match(screen(), /•{5,}/);
  assert.ok(!stdout.chunks.join('').includes(key));
  await press('\r');
  assert.match(screen(), /API Key.*待保存/);
  await click('保存并使用');
  assert.match(screen(), /本地接口.*使用中/);
  const selected = controller.selectedId;
  assert.notEqual(selected, initial);
  assert.equal(controller.config.provider, 'gemini');
  assert.equal(controller.config.baseURL, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(controller.config.apiKeyEnv, 'GEMINI_API_KEY');
  assert.equal(new ModelInterfaces(f.store.directory).authentication(controller.config)?.apiKey, key);
  assert.ok(!stdout.chunks.join('').includes(key));

  stdout.columns = 39; stdout.rows = 13; terminal.resize(39, 13); stdout.emit('resize'); await flush();
  await click('工作区配置');
  assert.equal(controller.selectedId, selected);
  await press('\r');
  assert.equal(controller.selectedId, initial);
  assert.equal(controller.config.apiKeyEnv, 'OPENAI_API_KEY');
  await click('本地接口'); await click('使用此接口');
  assert.equal(controller.selectedId, selected);
  assert.equal(new ModelInterfaces(f.store.directory).active?.name, '本地接口');
  await click('编辑接口'); await click('更多'); await click('清除 API Key');
  assert.match(screen(), /API Key.*待清除/);
  await click('取消');
  assert.equal(new ModelInterfaces(f.store.directory).authentication(controller.config)?.apiKey, key);
  await press('e'); await click('更多'); await click('移除接口'); await press('\r');
  assert.equal(new ModelInterfaces(f.store.directory).active, null);
  assert.equal(controller.selectedId, initial);
  assert.equal(f.store.getSession(selected).id, selected);
  assert.ok(!readFileSync(join(f.store.directory, 'model-interfaces.json'), 'utf8').includes(key));
});

test('automatic titles replace legacy names and keep working after switching sessions', async t => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = fixture([reply('账单已排序'), async () => { await pending; return reply('“账单 CSV 稳定排序”'); }], { uiAnimations: false });
  const sessionId = f.session.id;
  f.store.db.prepare("UPDATE sessions SET data=json_set(data,'$.title',?,'$.titleState.mode','manual') WHERE id=?")
    .run('旧版手动标题', sessionId);
  f.store.event(sessionId, 'turn_item', { kind: 'user', text: '保留账单 CSV 表头。' });
  for (let n = 0; n < 6; n++) f.store.event(sessionId, 'turn_item', { kind: 'assistant', reply: reply('账单排序样例。'.repeat(200)) });
  f.store.event(sessionId, 'turn_item', { kind: 'tool', callId: 'fixture', text: '工具日志不参与拟题' });
  f.store.metric({ sessionId, epoch: 0, reported: true, estimatedInputTokens: 2000, inputTokens: 1500, outputTokens: 120,
    cachedTokens: 0, cacheWriteTokens: 0, fullHistoryEstimate: 2500, durationMs: 1000, firstTokenMs: 100 });
  const other = f.store.createSession(f.provider.identity);
  other.title = '另一段会话'; f.store.saveSession(other);
  const controller = new AgentController(f.store, f.config, () => f.provider, sessionId);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  t.after(async () => { release(); app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });
  await flush();
  assert.equal(f.provider.requests.length, 0);
  assert.match(screen().split('\n')[1]!, /上次输入 1,500.*会话用量 1,620/);
  stdin.write('未提交草稿'); await flush();
  controller.submit('同一时间的账单按订单号排序。'); await flush();
  assert.equal(controller.activeId, null);
  assert.equal(f.provider.requests.length, 2);
  const request = f.provider.requests[1]!;
  const history = f.store.historyItems(sessionId);
  assert.match(request.snapshot, /保留账单 CSV 表头/);
  assert.match(request.snapshot, /按订单号排序/);
  assert.doesNotMatch(request.snapshot, /工具日志不参与拟题/);
  assert.ok(request.snapshot.length < 2000);
  assert.deepEqual(request.items, []);
  assert.deepEqual(request.tools, []);
  controller.select(other.id); release(); await controller.waitForIdle(); await flush();
  assert.equal(controller.selectedId, other.id);
  assert.equal(f.store.getSession(other.id).title, other.title);
  assert.equal(f.store.getSession(sessionId).title, '账单 CSV 稳定排序');
  assert.equal(f.store.metrics(sessionId).at(-1)?.purpose, 'title');
  assert.deepEqual(f.store.historyItems(sessionId), history);
  controller.select(sessionId); await flush();
  assert.match(screen().split('\n')[1]!, /会话用量 1,860/);
  assert.match(screen(), /未提交草稿/);
  clickText(stdin, screen(), '会话用量'); await flush();
  assert.match(screen(), /累计用量/);
  assert.equal(f.provider.requests.length, 2);
});

test('session usage opens the context snapshot after dialogue compression without losing the draft', async t => {
  const f = fixture([], { uiAnimations: false });
  f.session.instructions = [
    { id: 'old', active: false, text: '已替换的要求', replaces: null },
    { id: 'instruction-check', active: true, text: '保留原始表头', replaces: 'old' },
  ];
  f.session.frame.toolProfile = 'dialogue';
  f.session.frame.toolNames = [];
  f.harness.context.checkpoint(f.session, 'compact dialogue', true, undefined, '继续');
  const snapshot = f.session.frame.snapshot;
  assert.deepEqual(JSON.parse(snapshot).activeUserDirectives, [{ text: '保留原始表头' }]);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) ?? '').join('\n');
  t.after(async () => { app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });
  await flush();
  stdin.write('未发送的草稿'); await flush();
  clickText(stdin, screen(), '会话用量'); await flush();
  assert.match(screen(), /累计用量/);
  clickText(stdin, screen(), '上下文约'); await flush();
  assert.match(screen(), /上下文快照[\s\S]*instruction-check[\s\S]*保留原始表头/);
  assert.doesNotMatch(screen(), /undefined|已替换的要求/);
  clickText(stdin, screen(), '返回 Esc'); await flush();
  assert.match(screen(), /累计用量[\s\S]*未发送的草稿/);
  assert.equal(f.store.getSession(f.session.id).frame.snapshot, snapshot);
  assert.equal(f.provider.requests.length, 0);
});

test('recent and full session lists offer independent mouse actions in docked and narrow layouts', async t => {
  const previousColor = chalk.level; chalk.level = 3;
  const f = fixture([], { uiAnimations: false });
  f.session.title = '保留会话';
  f.store.saveSession(f.session);
  const managed = f.store.createSession(f.provider.identity);
  managed.title = '用于列表操作的会话';
  f.store.saveSession(managed);
  const recent = f.store.createSession(f.provider.identity);
  recent.title = '待删侧栏会话';
  f.store.saveSession(recent);
  f.store.event(recent.id, 'turn_item', { kind: 'user', text: '此记录随会话删除' });
  const setUpdatedAt = f.store.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?');
  setUpdatedAt.run('2026-01-01', f.session.id);
  setUpdatedAt.run('2026-01-02', managed.id);
  setUpdatedAt.run('2026-01-03', recent.id);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  const click = async (label: string) => { clickText(stdin, screen(), label); await flush(); };
  t.after(async () => { app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); chalk.level = previousColor; });

  await flush();
  assert.match(screen(), /待删侧栏会话[^\n]*×/);
  await click('×');
  const dialogTitle = textPosition(screen(), '删除「待删侧栏会话」');
  assertTransparentCorners(terminal, { x: dialogTitle.x - 2, y: dialogTitle.y - 1 }, 54, 5);
  assert.equal(terminal.buffer.active.getLine(dialogTitle.y - 1)!.getCell(dialogTitle.x - 1)!.getBgColor(), Number.parseInt(terminalColors.surface.slice(1), 16));
  await click('取消');
  assert.equal(f.store.getSession(recent.id).title, recent.title);
  await click('×');
  await click('确认删除');
  assert.throws(() => f.store.getSession(recent.id), { code: 'SESSION_NOT_FOUND' });
  assert.deepEqual(f.store.historyItems(recent.id), []);
  assert.equal(controller.selectedId, f.session.id);

  await click(' 会话 ');
  assert.match(screen(), /全部会话  2 个/);
  assert.match(screen(), /保留会话  当前会话[^\n]*│/);
  assert.match(screen(), /\d{2}:\d{2}[^\n]*打开[^\n]*归档[^\n]*删除/);
  assert.ok(!screen().includes(managed.id));
  await click('归档');
  assert.equal(f.store.getSession(managed.id).archived, true);
  await click('恢复');
  assert.equal(f.store.getSession(managed.id).archived, false);
  await click('打开');
  assert.equal(controller.selectedId, managed.id);

  stdout.columns = 44; stdout.rows = 24; terminal.resize(44, 24); stdout.emit('resize'); await flush();
  await click(' 会话 ');
  assert.match(screen(), /\d{2}:\d{2}[^\n]*\n[^\n]*打开[^\n]*归档[^\n]*删除/);
  await click('删除');
  assert.match(screen(), /删除「用于列表操作的会话」/);
  stdin.write('\r'); await flush();
  assert.equal(controller.selectedId, f.session.id);
  assert.throws(() => f.store.getSession(managed.id), { code: 'SESSION_NOT_FOUND' });
  assert.equal(f.provider.requests.length, 0);
});

test('mouse controls scroll live history, submit once, and stop and resume a request', async t => {
  const oldTerm = process.env.TERM; process.env.TERM = 'xterm-256color';
  const f = fixture([], { model: 'test-model' });
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let emit: ((text: string) => void) | undefined; let generated = ''; let calls = 0; let stopped = false;
  const provider: Provider = { identity: f.provider.identity, kind: 'chat', generate: async (request, onText, signal) => {
    if (!request.tools.length) return reply('流式输出与中断验证');
    calls++;
    if (calls === 3) return new Promise((_resolve, reject) => {
      signal!.throwIfAborted();
      signal!.addEventListener('abort', () => { stopped = true; reject(signal!.reason); }, { once: true });
    });
    if (calls > 1) return reply(calls === 2 ? '草稿已收到' : '任务已恢复');
    emit = text => { generated += text; onText?.(text); };
    emit('# 实时输出\n\n' + Array.from({ length: 60 }, (_, i) => `- row-${String(i).padStart(3, '0')}\n`).join(''));
    await gate; return reply(generated);
  } };
  const controller = new AgentController(f.store, f.config, () => provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  t.after(async () => { release(); await controller.close(); app.unmount(); await app.waitUntilExit(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); if (oldTerm === undefined) delete process.env.TERM; else process.env.TERM = oldTerm; });
  await flush(); controller.submit('查看流式输出'); await flush();
  assert.match(screen(), /row-059/);
  const wheelX = textPosition(screen(), 'row-059').x;
  const wheel = (button: number, count: number) => stdin.write(`\u001b[<${button};${wheelX};8M`.repeat(count));
  stdin.write('draft'); await flush();
  wheel(64, 5); await flush();
  assert.ok(!screen().includes('row-059'));
  const historicalRows = screen().match(/row-\d+/g);
  assert.ok(historicalRows?.length);
  emit!(Array.from({ length: 15 }, (_, i) => `- row-${String(i + 60).padStart(3, '0')}\n`).join('')); await flush();
  assert.deepEqual(screen().match(/row-\d+/g), historicalRows);
  assert.match(screen(), /新输出/);
  assert.match(screen(), /draft/); assert.ok(!screen().includes('[<64'));
  wheel(65, 30); await flush();
  assert.match(screen(), /row-074/);
  emit!('- row-075\n'); await flush(); assert.match(screen(), /row-075/);
  wheel(64, 3); await flush();
  emit!('- row-076\n'); await flush(); assert.ok(!screen().includes('row-076'));
  stdin.write('\u001b[1;5F'); await flush(); assert.match(screen(), /row-076/);
  const thumb = textPosition(screen(), '▎');
  stdin.write(`\u001b[<0;${thumb.x};${thumb.y}M\u001b[<32;${thumb.x};4M\u001b[<0;${thumb.x};4m`); await flush();
  const heading = textPosition(screen(), '› 你');
  assert.ok(terminal.buffer.active.getLine(heading.y + 1)!.translateToString(true, heading.x + 1).startsWith('查看流式输出'));
  wheel(65, 1); await flush();
  assert.match(screen(), /row-000/);
  clickText(stdin, screen(), '↓ 底部'); await flush(); assert.match(screen(), /row-076/);
  assert.equal(calls, 1, 'wheel and auto-follow must not cause model calls');
  // Mouse-looking text in a bracketed paste must not scroll or execute commands.
  stdin.write('\u001b[200~ pasted\u001b[201~'); await flush();
  release(); await controller.waitForIdle(); await flush();
  clickText(stdin, screen(), '发送');
  clickText(stdin, screen(), '发送');
  await flush(); await controller.waitForIdle(); await flush();
  assert.equal(calls, 2);
  assert.equal(controller.session().instructions.at(-1)?.text, 'draft pasted');
  controller.submit('验证停止与恢复'); await flush();
  clickText(stdin, screen(), '停止 Esc'); await flush();
  assert.equal(stopped, true);
  await controller.waitForIdle(); await flush();
  assert.equal(controller.session().status, 'interrupted');
  clickText(stdin, screen(), ' 继续'); await flush(); await controller.waitForIdle(); await flush();
  assert.match(screen(), /任务已恢复/);
});

test('tool cards open by mouse and keyboard and keep log sections in a narrow terminal', async t => {
  const f = fixture([], { uiAnimations: false, uiCompactMessages: false });
  const id = f.session.id;
  f.store.event(id, 'turn_item', { kind: 'assistant', reply: reply('', [call('check', 'command_run', {
    executable: 'node', args: ['-e', 'const fixture = "inline script";\nprocess.stdout.write(fixture);'], cwd: '.',
  })]) });
  const result = { ok: false, data: { exitCode: 2, stdout: '第一行\n  第二行', stderr: '校验未通过' },
    error: { code: 'COMMAND_FAILED', message: 'Command exited with 2. Inspect stdout/stderr in data; no success is implied.' } };
  f.store.event(id, 'tool_result', { callId: 'check', name: 'command_run', ok: false, artifactId: 'artifact_fixture' });
  f.store.event(id, 'turn_item', { kind: 'tool', callId: 'check', text: JSON.stringify(result) });
  const controller = new AgentController(f.store, f.config, () => f.provider, id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 48, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); stdout.rows = terminal.rows;
  const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  t.after(async () => { app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) ?? '').join('\n');

  await flush();
  assert.match(screen(), /│ 运行 node -e … · 退出码 2 +失败 +│[^\n]*\n[^\n]*╰─+╯/);
  assert.doesNotMatch(screen(), /调用参数|标准输出|const fixture|Inspect stdout/);
  clickText(stdin, screen(), '展开工具'); await flush();
  assert.match(screen(), /│ ╭─ 运行 node -e …[^\n]*失败[^\n]*╮ │[\s\S]*调用参数[\s\S]*const fixture[\s\S]*错误[\s\S]*退出码[\s\S]*标准输出[\s\S]*│     第二行[\s\S]*标准错误[\s\S]*校验未通过/);
  assert.doesNotMatch(screen(), /"(?:arguments|exitCode|stderr)":|第二行\\n/);
  stdout.columns = 42; terminal.resize(42, 48); stdout.emit('resize'); await flush();
  assert.match(screen(), /标准错误[\s\S]*校验未通过[\s\S]*\/artifact artifact_fixture/);
  stdin.write('\u000f'); await flush();
  assert.doesNotMatch(screen(), /标准错误|调用参数/);
  assert.equal(f.provider.requests.length, 0);
});

test('chat frames the transcript, separates rounds and keeps nickname spacing across resize', async context => {
  const previousColor = chalk.level; chalk.level = 3;
  const sample = fixture([], { uiAnimations: false, uiAssistantName: '小满', uiUserName: '小舟' });
  sample.store.event(sample.session.id, 'turn_item', { kind: 'user', text: '想读 **春天** 的诗' });
  sample.store.event(sample.session.id, 'turn_item', { kind: 'assistant', reply: reply('来读一首春日小诗吧。') });
  sample.store.event(sample.session.id, 'turn_item', { kind: 'user', text: '再写一句' });
  sample.store.event(sample.session.id, 'turn_item', { kind: 'assistant', reply: reply('花开满枝。') });
  const controller = new AgentController(sample.store, sample.config, () => sample.provider, sample.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true,
    exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  context.after(async () => {
    app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy();
    terminal.dispose(); sample.close(); chalk.level = previousColor;
  });
  const flush = async () => { await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve)); };
  const screen = () => Array.from({ length: terminal.rows }, (_, row) => terminal.buffer.active.getLine(row)!.translateToString(true)).join('\n');
  const rgb = (color: string) => Number.parseInt(color.slice(1), 16);
  const cellAt = (text: string) => {
    const position = textPosition(screen(), text);
    return terminal.buffer.active.getLine(position.y - 1)!.getCell(position.x - 1)!;
  };
  await flush();
  for (const columns of [100, 43]) {
    if (columns !== stdout.columns) {
      stdout.columns = columns; terminal.resize(columns, terminal.rows); stdout.emit('resize'); await flush();
    }
    const frame = screen();
    const composer = textPosition(frame, '╭', true);
    const right = textPosition(frame, '╮', true).x;
    const width = right - composer.x + 1;
    const edge = '─'.repeat(width - 2);
    const top = textPosition(frame, `╭${edge}╮`);
    const bottom = textPosition(frame, `╰${edge}╯`);
    assert.equal(top.x, composer.x);
    assert.ok(top.y < textPosition(frame, '展开详情').y && bottom.y < composer.y);
    assertTransparentCorners(terminal, top, width, bottom.y - top.y + 1);
    for (let row = top.y; row < bottom.y - 1; row++) {
      const line = terminal.buffer.active.getLine(row)!;
      assert.equal(line.getCell(top.x - 1)!.getChars(), '│');
      assert.equal(line.getCell(right - 1)!.getChars(), '│');
    }
    assert.match(frame, /来读一首春日小诗吧。[^\n]*\n[^\n]*│ +─+ +│\n[^\n]*› 小舟/);
    const column = textPosition(frame, '小舟').x;
    for (const [name, message] of [['小舟', '想读'], ['小满', '来读']] as const) {
      const heading = textPosition(frame, name);
      assert.equal(heading.x, column);
      assert.deepEqual(textPosition(frame, message), { x: column, y: heading.y + 2 });
      assert.equal(terminal.buffer.active.getLine(heading.y)!.translateToString(true, top.x, right - 1).trim(), '');
    }
    assert.equal(cellAt('小舟').getFgColor(), rgb(palette.userTitle));
    assert.equal(cellAt('小满').getFgColor(), rgb(palette.assistantTitle));
    assert.equal(cellAt('展开详情').getFgColor(), rgb(palette.info));
    assert.equal(cellAt('春天').getFgColor(), rgb(palette.markdownStrong));
    const divider = terminal.buffer.active.getLine(textPosition(frame, '来读').y)!.getCell(column - 1)!;
    assert.equal(divider.getFgColor(), rgb(palette.turnDivider));
    assert.ok(cellAt('想读').isBgDefault());
    assert.ok(cellAt('春天').isBold());
    assert.ok(cellAt('来读').isBgDefault());
    assert.doesNotMatch(frame, /输入 100|缓存 50%/);
  }
  clickText(stdin, screen(), '展开详情'); await flush();
  assert.match(screen(), /收起详情[\s\S]*来读[\s\S]*输入 100[\s\S]*缓存 50%/);
  assert.equal(cellAt('100  ·').getFgColor(), rgb(palette.input));
  assert.equal(cellAt('20  ·').getFgColor(), rgb(palette.output));
  assert.equal(cellAt('50%').getFgColor(), rgb(palette.success));
  stdin.write('\u000f'); await flush();
  assert.doesNotMatch(screen(), /输入 100|缓存 50%/);
  assert.equal(sample.provider.requests.length, 0);
});

test('Markdown emphasis is rendered as terminal attributes rather than literal punctuation', async t => {
  const previousColor = chalk.level; chalk.level = 1;
  const f = fixture([], { model: 'test-model' });
  f.store.event(f.session.id, 'turn_item', { kind: 'assistant', reply: reply('## 标题\n\n这段有 **粗体** 和 `code()`。') });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  t.after(async () => { app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); chalk.level = previousColor; });
  await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve));
  let found = false;
  for (let y = 0; y < terminal.rows; y++) {
    const line = terminal.buffer.active.getLine(y)!; const text = line.translateToString(true); const index = text.indexOf('粗体');
    if (index >= 0) {
      assert.ok(!text.includes('**'));
      assert.ok(line.getCell(stringWidth(text.slice(0, index)))!.isBold()); found = true;
    }
  }
  assert.equal(found, true);
});

test('wide conversation distinguishes user and assistant cards and preserves transparent corners', async t => {
  const previousColor = chalk.level; chalk.level = 3;
  const f = fixture([], { model: 'gpt-6.1-sol', uiCompactMessages: false });
  f.session.title = '截图回归（离线样例）'; f.session.frame.epoch = 2; f.store.saveSession(f.session);
  f.store.event(f.session.id, 'turn_item', { kind: 'user', text: '请检查项目结构' }, 25);
  f.store.event(f.session.id, 'turn_item', { kind: 'assistant', reply: reply(screenshotResponse) });
  f.store.metric({ sessionId: f.session.id, epoch: 2, reported: true, estimatedInputTokens: 19462, inputTokens: 16113, outputTokens: 1000, cachedTokens: 0, cacheWriteTokens: 0, fullHistoryEstimate: 20000, durationMs: 1000, firstTokenMs: 50 });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const terminal = new xterm.Terminal({ cols: 210, rows: 69, allowProposedApi: true, convertEol: true });
  const stdout = new TerminalOutput(terminal); stdout.columns = terminal.cols; stdout.rows = terminal.rows;
  const stdin = new TerminalInput(); const input = new MouseInputTap(stdin);
  const app = render(<TerminalApp controller={controller} />, { stdout, stdin, stderr: stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false, maxFps: 60, kittyKeyboard: { mode: 'disabled' } });
  t.after(async () => { app.unmount(); await app.waitUntilExit(); await controller.close(); input.dispose(); stdin.destroy(); stdout.destroy(); terminal.dispose(); f.close(); chalk.level = previousColor; });
  await tick(); await app.waitUntilRenderFlush(); await new Promise<void>(resolve => terminal.write('', resolve));
  const rows = Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(y)!.translateToString(true));
  const screen = rows.join('\n');
  const header = rows.find(row => row.includes('ohmycli'))!;
  assert.equal(stringWidth(header.slice(0, header.indexOf('ohmycli'))), 7, 'the workspace expands to the window gutters');
  const inputPosition = textPosition(screen, '输入消息');
  const promptPosition = textPosition(screen, '请检查项目结构');
  const replyPosition = textPosition(screen, '项目结构', true);
  assert.equal(promptPosition.x, inputPosition.x);
  assert.equal(replyPosition.x, inputPosition.x);
  const rgb = (color: string) => Number.parseInt(color.slice(1), 16);
  const cell = (x: number, y: number) => terminal.buffer.active.getLine(y - 1)!.getCell(x - 1)!;
  const metadata = textPosition(screen, '[ 输入 100 Token ]');
  const width = 137;
  const frames = [
    { body: promptPosition, lastRow: textPosition(screen, '[ 估算 25 Token ]').y, outline: palette.userOutline, divider: palette.userDivider },
    { body: replyPosition, lastRow: metadata.y, outline: palette.assistantOutline, divider: palette.assistantDivider },
  ];
  for (const { body: { x, y }, lastRow, outline, divider } of frames) {
    const top = y - 4;
    const left = x - 2;
    assertTransparentCorners(terminal, { x: left, y: top }, width, lastRow + 2 - top);
    for (const row of [y - 2, lastRow - 1]) {
      assert.equal(cell(left, row).getChars(), '│');
      assert.equal(cell(left + width - 1, row).getChars(), '│');
      assert.equal(cell(left + 1, row).getChars(), ' ');
      assert.equal(cell(left + width - 2, row).getChars(), ' ');
      assert.equal(cell(x, row).getChars(), '─');
      assert.equal(cell(x, row).getFgColor(), rgb(divider));
      assert.ok(cell(x, row).isBgDefault());
    }
    for (const row of [y - 1, lastRow - 2]) {
      const padding = terminal.buffer.active.getLine(row - 1)!.translateToString(false, left - 1, left + width - 1);
      assert.match(padding, /^│ +│$/);
    }
    assert.ok(cell(x, y).isBgDefault());
    assert.equal(cell(x - 2, y).getChars(), '│');
    assert.equal(cell(x - 2, y).getFgColor(), rgb(outline));
    assert.ok(cell(x - 2, y).isBgDefault());
    assert.equal(cell(x, top).getFgColor(), rgb(outline));
  }
  const userTitle = textPosition(screen, '│ 你 ');
  const assistantTitle = textPosition(screen, '│ 助手 ');
  assert.equal(cell(userTitle.x + 2, userTitle.y).getFgColor(), rgb(palette.userTitle));
  assert.equal(cell(assistantTitle.x + 2, assistantTitle.y).getFgColor(), rgb(palette.assistantTitle));
  assert.ok(cell(metadata.x, metadata.y).isBgDefault());
  const tokenValue = textPosition(screen, '100 Token');
  assert.equal(cell(tokenValue.x, tokenValue.y).getFgColor(), rgb(palette.secondary));
  assert.equal(cell(replyPosition.x, replyPosition.y).getFgColor(), rgb(palette.markdownHeading));
  assert.ok(cell(inputPosition.x, inputPosition.y).isBgDefault());
  const inputBorder = rows[inputPosition.y - 2]!;
  const borderStart = inputBorder.lastIndexOf('╭');
  const borderEnd = inputBorder.indexOf('╮', borderStart);
  assert.ok(borderStart >= 0 && borderEnd > borderStart);
  assert.equal(stringWidth(inputBorder.slice(borderStart, borderEnd + 1)), 144);
  const sendPosition = textPosition(screen, '↑ 发送');
  assert.ok(cell(sendPosition.x, sendPosition.y).isBgDefault());
  const composer = { x: stringWidth(inputBorder.slice(0, borderStart)) + 1, y: inputPosition.y - 1 };
  assertTransparentCorners(terminal, composer, 144, sendPosition.y + 2 - composer.y);
  assert.equal(terminal.buffer.active.cursorX, inputPosition.x - 1);
  assert.match(screen, /Alt\+Enter 换行[^\n]*\/ 命令[^\n]*↑ 发送/);
  assert.match(screen, /gpt-6\.1-sol[^\n]*Ctrl\+B 侧栏/);
  assert.match(screen, /上次输入 16\.1k/); assert.match(screen, /上限 103\.4k/); assert.ok(!screen.includes('/ 16k'));
  assert.ok(!screen.includes('**验证限制'));
  const labelY = rows.findIndex(row => row.includes('验证限制：'));
  const labelX = stringWidth(rows[labelY]!.slice(0, rows[labelY]!.indexOf('验证限制：')));
  assert.ok(terminal.buffer.active.getLine(labelY)!.getCell(labelX)!.isBold());
  const headerY = rows.findIndex(row => row.includes('文件') && row.includes('主要职责'));
  assert.ok(headerY >= 0);
  const tableHeader = rows[headerY]!;
  const tableEdges = [tableHeader.lastIndexOf('│', tableHeader.indexOf('文件')), tableHeader.indexOf('│', tableHeader.indexOf('文件')),
    tableHeader.indexOf('│', tableHeader.indexOf('主要职责'))].map(index => stringWidth(tableHeader.slice(0, index)));
  const joints = (offset: number) => tableEdges.map(column => terminal.buffer.active.getLine(headerY + offset)!.getCell(column)!.getChars()).join('');
  assert.equal(joints(-1), '╭┬╮');
  assert.equal(joints(0), '│││');
  for (let index = 1; index <= 8; index++) {
    assert.equal(joints(2 * index - 1), '├┼┤');
    assert.equal(joints(2 * index), '│││');
  }
  assert.equal(joints(17), '╰┴╯');
  assert.equal(f.provider.requests.length, 0);
  assert.equal(f.store.getSession(f.session.id).frame.budget, undefined);
});
