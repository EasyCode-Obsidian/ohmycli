import React from 'react';
import { VERSION } from '../src/version.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { fixture, reply, call } from './helpers.js';
import { AgentController } from '../src/controller.js';
import { TerminalApp } from '../src/ui/app.js';
import { palette, terminalColors } from '../src/ui/colors.js';
import { editInput } from '../src/ui/editor.js';
import { motionEnabled, spinnerFrame } from '../src/ui/motion.js';
import { matchingCommands } from '../src/ui/commands.js';
import { messageLines, timeline } from '../src/ui/view.js';
import type { Event } from '../src/store.js';
import type { Provider } from '../src/types.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 80));
function animatedTerminal(t: TestContext): void {
  const keys = ['TERM', 'OHMYCLI_REDUCED_MOTION', 'INK_SCREEN_READER'] as const;
  const previous = keys.map(key => process.env[key]);
  process.env.TERM = 'xterm-256color'; delete process.env.OHMYCLI_REDUCED_MOTION; delete process.env.INK_SCREEN_READER;
  t.after(() => keys.forEach((key, index) => { const value = previous[index]; if (value === undefined) delete process.env[key]; else process.env[key] = value; }));
}

test('text colors stay legible on dark terminal, dialog and selection backgrounds', () => {
  function luminance(hex: string) {
    const channel = (start: number) => {
      const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  }
  for (const background of [terminalColors.canvas, terminalColors.surface, terminalColors.selected]) {
    for (const [name, color] of Object.entries(palette)) {
      if (/outline|divider/i.test(name)) continue;
      const contrast = (luminance(color) + 0.05) / (luminance(background) + 0.05);
      assert.ok(contrast >= 4.5, `${name} against ${background}: ${contrast}`);
    }
  }
  assert.equal(new Set([palette.userTitle, palette.assistantTitle, palette.accent, palette.info]).size, 4);
});

test('editor preserves Chinese, emoji graphemes and multi-line paste', () => {
  let state = editInput({ text: '', cursor: 0 }, '中文👨‍👩‍👧\nsecond', {});
  assert.equal(state.text, '中文👨‍👩‍👧\nsecond');
  state = { text: '中👨‍👩‍👧文', cursor: '中👨‍👩‍👧'.length };
  state = editInput(state, '', { backspace: true });
  assert.deepEqual(state, { text: '中文', cursor: 1 });
  state = editInput(state, 'j', { ctrl: true });
  assert.equal(state.text, '中\n文');
});

test('chat groups an answer across tools and reveals request details only on demand', async context => {
  const sample = fixture([reply('检查文件', [call('read', 'directory_list', { path: '.' })]), reply('检查完成'), reply('项目检查')],
    { uiAnimations: false, model: 'test-model' });
  const controller = new AgentController(sample.store, sample.config, () => sample.provider, sample.session.id);
  const dimensions = { columns: 110, rows: 32 };
  const app = render(<TerminalApp controller={controller} dimensions={dimensions} />);
  context.after(async () => { app.unmount(); app.cleanup(); await controller.close(); sample.close(); });
  Object.defineProperty(app.stdout, 'columns', { value: dimensions.columns, configurable: true });
  app.stdout.emit('resize');
  await tick();
  assert.match(app.lastFrame()!, /\/sessions[\s\S]*\/models[\s\S]*\/help/);
  assert.equal(sample.provider.requests.length, 0);
  controller.submit('检查项目目录');
  await controller.waitForIdle();
  await tick();
  const frame = app.lastFrame()!;
  assert.doesNotMatch(frame, /\/sessions/);
  assert.match(frame, /展开详情[\s\S]*› 你[\s\S]*检查项目目录[\s\S]*◆ 助手[\s\S]*检查文件[\s\S]*列出目录 .*已完成[^\n]*\n[^\n]*\n[^\n]*检查完成/);
  assert.equal(frame.match(/◆ 助手/g)?.length, 1);
  assert.doesNotMatch(frame, /缓存 50%|输出 20|估算 \d+/);
  app.stdin.write('\u000f'); await tick();
  assert.match(app.lastFrame()!, /收起详情[\s\S]*检查完成[\s\S]*输入 100.*输出 20.*缓存 50%/);
  app.stdin.write('\u000f'); await tick();
  assert.doesNotMatch(app.lastFrame()!, /缓存 50%|调用参数/);
  app.stdin.write('/metrics'); await tick(); app.stdin.write('\r'); await tick();
  assert.match(app.lastFrame()!, /最近对话请求[\s\S]*仅追加[\s\S]*可复用估算/);
  assert.equal(sample.provider.requests.length, 3);
});

test('terminal /goal runs without the workspace toggle, shows checked progress and keeps review JSON private', async context => {
  const review = (met: boolean) => reply(JSON.stringify({ status: met ? 'complete' : 'continue',
    checks: [{ criterion: '检查附件', met, evidence: met ? '三份' : '未确认' }], reason: met ? '均已确认' : '缺少附件数量' }));
  const sample = fixture([reply('初稿'), review(false), reply('三份附件'), review(true), reply('附件清单')], { uiAnimations: false });
  const controller = new AgentController(sample.store, sample.config, () => sample.provider, sample.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 108, rows: 36 }} />);
  context.after(async () => { app.unmount(); app.cleanup(); await controller.close(); sample.close(); });
  Object.defineProperty(app.stdout, 'columns', { value: 108, configurable: true });
  app.stdout.emit('resize');
  await tick();
  app.stdin.write('/goal 整理附件数量'); await tick(); app.stdin.write('\r'); await tick();
  await controller.waitForIdle(); await tick();
  assert.equal(controller.config.persistentReasoning, false);
  assert.equal(controller.session().goal?.status, 'completed');
  assert.match(app.lastFrame()!, /验收未通过[\s\S]*缺少附件数量[\s\S]*三份附件[\s\S]*目标验收通过/);
  assert.doesNotMatch(app.lastFrame()!, /"criterion"|"checks"/);
  app.stdin.write('/goal status'); await tick(); app.stdin.write('\r'); await tick();
  assert.match(app.lastFrame()!, /目标状态[\s\S]*已完成[\s\S]*检查附件[\s\S]*均已确认/);
  assert.equal(sample.provider.requests.length, 5);
});

test('chat aligns both roles on the left and separates each nickname from the message once', () => {
  const details = { compact: true, timestamp: new Date().setHours(19, 25), userName: '小舟' };
  for (const [role, name] of [['user', '› 小舟'], ['assistant', '◆ 助手']] as const) {
    const heading = `${name}  19:25`;
    const normal = messageLines('你好\n第二行', 72, role, 'message', details);
    assert.deepEqual(normal.map(row => row.text), [heading, '', '  你好', '  第二行']);
    const short = messageLines('你好', 72, role, 'short', { ...details, roomy: false });
    assert.deepEqual(short.map(row => row.text), [heading, '  你好']);
  }
  const source = '一起去 **看海** 👨‍👩‍👧\n\n' + '周末要不要准备便当？'.repeat(5);
  for (const width of [8, 9, 14, 20, 37, 74, 120]) {
    const rows = messageLines(source, width, 'user', 'trip', { ...details, userName: '很长的名字🌟'.repeat(4) });
    assert.ok(rows.every(row => stringWidth(row.text) <= width));
    assert.equal(rows[1]!.text, '');
    assert.ok(rows.some(row => row.text.includes('👨‍👩‍👧')));
    assert.ok(rows.some(row => row.spans?.some(span => span.bold && span.text.includes('看'))));
    assert.equal(rows.find(row => row.text.includes('一起'))?.anchor?.key, 'trip:block:0');
    assert.ok(rows.some(row => row.anchor?.key === 'trip:block:2'));
  }
  const queued = messageLines('别忘了防晒', 37, 'user', 'queued:2', { ...details, pending: true });
  assert.match(queued[0]!.text, /^› 待处理/);
  assert.equal(queued[2]!.anchor?.key, 'queued:2:block:0');
});

test('chat separates rounds but keeps follow-up input, tools and continuing answers together', () => {
  const events = [
    { kind: 'user', text: '查看目录' },
    { kind: 'user', text: '只看第一层' },
    { kind: 'assistant', reply: reply('正在查看', [call('list', 'directory_list', { path: '.' })]) },
    { kind: 'tool', callId: 'list', text: JSON.stringify({ ok: true, data: [] }) },
    { kind: 'assistant', reply: reply('目录为空。') },
    { kind: 'user', text: '写一句问候' },
    { kind: 'assistant', reply: reply('早安！') },
    { kind: 'user', text: '再写一句' },
    { kind: 'assistant', reply: reply('晚安！') },
  ].map((data, id) => ({ id, kind: 'turn_item', createdAt: '', data }));
  for (const width of [24, 72]) for (const expanded of [false, true]) {
    const rows = timeline(events, width, expanded, width === 72, '小满', '小舟', true);
    const dividers = rows.flatMap((row, index) => row.text === '─'.repeat(width) ? [index] : []);
    assert.deepEqual(dividers.map(index => rows[index + 1]?.anchor?.key), ['event:5:heading', 'event:7:heading']);
    assert.ok(dividers.every(index => rows[index]?.decorative && rows[index - 1]?.text.trim()));
  }
});

test('streaming chat keeps completed Markdown in place and leaves a cell for the cursor', () => {
  const source = '## 周末计划\n\n| 时间 | 内容 |\n|---|---|\n|上午|图书馆|\n\n```txt\n读书清单\n```\n\n带好借书证。';
  const details = { compact: true, timestamp: undefined, assistantName: '小满' };
  for (const width of [16, 37, 92]) {
    const live = messageLines(source, width, 'assistant', 'reply', { ...details, streaming: true });
    const done = messageLines(source, width, 'assistant', 'reply', details);
    assert.ok(live.every(row => stringWidth(row.text) <= width));
    assert.equal(live[0]!.text, '◆ 小满');
    assert.equal(live[1]!.text, '');
    assert.equal(live.at(-1)!.spans?.at(-1)?.cursor, true);
    assert.deepEqual(live.map(row => row.anchor), done.map(row => row.anchor));
    assert.deepEqual(live.map(row => row.text.trimEnd()), done.map(row => row.text.trimEnd()));
    assert.ok(done.some(row => row.spans?.some(span => span.tone === 'markdownHeading')));
  }
});

test('screen reader chat uses spoken labels without extra spacing or decorative marks', context => {
  const previous = process.env.INK_SCREEN_READER;
  context.after(() => { if (previous === undefined) delete process.env.INK_SCREEN_READER; else process.env.INK_SCREEN_READER = previous; });
  process.env.INK_SCREEN_READER = 'true';
  const details = { compact: true, timestamp: undefined };
  assert.deepEqual(messageLines('你好', 80, 'user', 'q', details).map(row => row.text), ['你', '你好']);
  assert.deepEqual(messageLines('早上好', 80, 'assistant', 'a', details).map(row => row.text), ['助手', '早上好']);
  const events = [{ kind: 'assistant', reply: reply('早上好') }, { kind: 'user', text: '你好' }]
    .map((data, id) => ({ id, kind: 'turn_item', createdAt: '', data }));
  assert.deepEqual(timeline(events, 80, false, false, '助手', '你', true).map(row => row.text), ['助手', '早上好', '你', '你好']);
});

test('expanded chat details fit the viewport and omit unknown cache ratios', () => {
  const response = reply('结果：保留 👨‍👩‍👧 和中文。');
  response.usage.cacheReadReported = false;
  const event = { id: 1, kind: 'turn_item', createdAt: new Date().toISOString(), data: { kind: 'assistant', reply: response } };
  for (const width of [9, 14, 20, 37, 74, 120]) {
    const rows = timeline([event], width, true, true, '项目助手', '你', true);
    assert.ok(rows.every(row => stringWidth(row.text) <= width));
    assert.ok(rows.some(row => row.text.includes('👨‍👩‍👧')));
    assert.ok(!rows.some(row => row.text.includes('缓存')));
  }
  response.usage.cacheReadReported = true;
  response.usage.inputTokens = 10000;
  response.usage.cachedTokens = 1;
  const expanded = () => timeline([event], 72, true, true, undefined, undefined, true).map(row => row.text).join('\n');
  assert.match(expanded(), /结果：[\s\S]*缓存 <1%/);
  response.usage.reported = false;
  assert.doesNotMatch(expanded(), /输入|输出|缓存|↑|↓/);
});

test('card layout displays the model result and maintains the session title automatically', async t => {
  const f = fixture([reply('已完成终端测试'), reply('终端项目检查'), reply('好的'), reply('已切换到 CSV 导出任务'),
    request => {
      assert.equal(JSON.parse(request.snapshot).currentTitle, '终端项目检查');
      assert.match(request.snapshot, /账单 CSV 导出/);
      return reply('账单导出修复');
    }], { model: 'test-model', uiCompactMessages: false });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 110, rows: 32 }} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  Object.defineProperty(app.stdout, 'columns', { value: 110, configurable: true });
  app.stdout.emit('resize');
  await tick();
  assert.ok((app.lastFrame() ?? '').includes('ohmycli ' + VERSION));
  assert.ok(!(app.lastFrame() ?? '').includes('当前任务'));
  assert.ok(!(app.lastFrame() ?? '').includes('从一个具体任务开始'));
  assert.ok(!(app.lastFrame() ?? '').includes('Tab'));
  assert.ok(!(app.lastFrame() ?? '').includes('┌'));
  assert.ok((app.lastFrame() ?? '').split('\n').length <= 32);
  assert.ok((app.lastFrame() ?? '').split('\n').length >= 30);
  assert.match(app.lastFrame() ?? '', /╭/);
  assert.match(app.lastFrame() ?? '', /最近会话/);
  assert.match(app.lastFrame() ?? '', /› .*输入消息/);
  assert.equal(f.provider.requests.length, 0);
  app.stdin.write('检查项目'); await tick(); app.stdin.write('\r'); await tick(); await controller.waitForIdle(); await tick();
  assert.equal(controller.session().instructions[0]?.text, '检查项目');
  assert.match(app.lastFrame() ?? '', /│ 你 +[^\n]*\d{2}:\d{2}:\d{2} │[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ 检查项目 +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ \[ 估算 \d+ Token \]/);
  assert.match(app.lastFrame() ?? '', /│ 助手 +[^\n]*\d{2}:\d{2}:\d{2} │[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ 已完成终端测试 +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ \[ 输入 100 Token \] \[ 输出 20 Token \] \[ 总耗时 [\d.]+(?:ms|s) \] +│/);
  assert.match(app.lastFrame() ?? '', /终端项目检查/);
  assert.equal(f.store.getSession(f.session.id).title, '终端项目检查');
  const compact = timeline(f.store.recentEvents(f.session.id), 19, false, false);
  assert.deepEqual(compact.filter(row => row.decorative).map(row => row.text[0]), ['╭', '│', '│', '╰', '╭', '│', '│', '╰']);
  const compactText = compact.map(row => row.text).join('\n');
  assert.match(compactText, /│ 你 +\d{2}:\d{2}:\d{2} │\n│ ─+ │\n│ 检查项目 +│\n│ ─+ │\n[^\n]*估算 \d+ Token/);
  assert.match(compactText, /│ 助手 +\d{2}:\d{2}:\d{2} │\n│ ─+ │\n│ 已完成终端测试 +│\n│ ─+ │\n│ 输入 100 Token +│\n│ 输出 20 Token +│/);
  assert.match(compactText, /│ 输出 20 Token +│\n[^\n]*总耗时 [\d.]+(?:ms|s)/);
  assert.ok(compact.every(row => stringWidth(row.text) <= 19));
  controller.submit('好的！'); await controller.waitForIdle();
  assert.equal(f.provider.requests.length, 3);
  controller.submit('换个任务，修复账单 CSV 导出'); await controller.waitForIdle(); await tick();
  assert.match(app.lastFrame() ?? '', /账单导出修复/);
  assert.equal(f.store.getSession(f.session.id).title, '账单导出修复');
  assert.equal(f.store.metrics(f.session.id).filter(metric => metric.purpose === 'title').length, 2);
  assert.equal(f.provider.requests.length, 5);
  assert.doesNotMatch(app.lastFrame() ?? '', /AI 标题|改名/);
  assert.match(app.lastFrame() ?? '', /│ 换个任务，修复账单 CSV 导出 +│/);
  for (const line of (app.lastFrame() ?? '').split('\n')) assert.ok(stringWidth(line) <= 110, `wide line: ${line}`);
});

test('narrow CLI opens task/help views on demand and Escape returns to conversation', async t => {
  const f = fixture([], { model: 'test-model' }); t.after(() => f.close());
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 72, rows: 26 }} />);
  Object.defineProperty(app.stdout, 'columns', { value: 72, configurable: true });
  app.stdout.emit('resize');
  await tick();
  assert.ok(!(app.lastFrame() ?? '').includes('当前任务'));
  app.stdin.write('/jobs'); await tick(); app.stdin.write('\r'); await tick();
  assert.match(app.lastFrame() ?? '', /暂无后台任务/);
  app.stdin.write('/state'); await tick(); app.stdin.write('\r'); await tick(); assert.match(app.lastFrame() ?? '', /返回 Esc/);
  app.stdin.write('\u001b'); await tick(); assert.ok(!(app.lastFrame() ?? '').includes('返回 Esc'));
  app.stdin.write('/help'); await tick(); app.stdin.write('\r'); await tick(); assert.match(app.lastFrame() ?? '', /聊天与执行/);
  for (const line of (app.lastFrame() ?? '').split('\n')) assert.ok(stringWidth(line) <= 72, `narrow line: ${line}`);
  app.unmount(); app.cleanup(); await controller.close();
});

test('idle CLI stays still instead of running an animation loop', async t => {
  const f = fixture();
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  await tick(); const frames = app.frames.length;
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(app.frames.length, frames);
});

test('input caret blinks without querying history or starting model requests', async t => {
  animatedTerminal(t);
  const f = fixture();
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  let reads = 0;
  const original = f.store.recentEvents.bind(f.store);
  f.store.recentEvents = (...args) => { reads++; return original(...args); };
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  await tick(); const before = reads;
  assert.match(app.lastFrame() ?? '', /› ▏输入消息/);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.ok(app.frames.some(frame => frame.includes('› ▏输入消息')));
  assert.ok(app.frames.some(frame => frame.includes('›  输入消息')));
  assert.equal(reads, before); assert.equal(f.provider.requests.length, 0);
});

test('resizing the output stream keeps the draft and composer inside wide, narrow and short windows', async t => {
  const f = fixture([reply('已收到'), reply('窗口缩放验证')]);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  await tick();
  const draft = '中文🙂 输入内容 '.repeat(8) + '\n最后一行';
  app.stdin.write(draft); await tick();
  for (const dimensions of [{ columns: 200, rows: 42 }, { columns: 48, rows: 14 }, { columns: 80, rows: 24 }, { columns: 24, rows: 7 }]) {
    Object.defineProperty(app.stdout, 'columns', { value: dimensions.columns, configurable: true });
    Object.defineProperty(app.stdout, 'rows', { value: dimensions.rows, configurable: true });
    app.stdout.emit('resize'); await tick();
    const frame = app.lastFrame() ?? '';
    assert.ok(frame.split('\n').length <= dimensions.rows, `height overflow for ${dimensions.columns}x${dimensions.rows}`);
    for (const line of frame.split('\n')) assert.ok(stringWidth(line) <= dimensions.columns, `width overflow: ${line}`);
    assert.match(frame, /最后一行/);
    assert.equal(f.provider.requests.length, 0);
  }
  app.stdin.write('\r'); await tick(); await controller.waitForIdle();
  assert.equal(controller.session().instructions[0]?.text, draft);
});

test('slash menu filters commands, completes settings and opens the panel without a model call', async t => {
  const f = fixture([], { uiAnimations: false });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  await tick(); app.stdin.write('/set'); await tick();
  assert.match(app.lastFrame() ?? '', /打开设置/);
  app.stdin.write('\t'); await tick();
  assert.match(app.lastFrame() ?? '', /› \/settings/);
  app.stdin.write('\r'); await tick();
  assert.match(app.lastFrame() ?? '', /界面动效.*关闭/);
  assert.equal(f.store.sessions()[0]!.id, f.session.id);
  assert.equal(f.provider.requests.length, 0);
});

test('waiting indicator animates without rereading transcript data or issuing extra requests', async t => {
  animatedTerminal(t);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture([async () => { await gate; return reply('完成'); }, reply('等待状态验证')]);
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  let reads = 0;
  const original = f.store.recentEvents.bind(f.store);
  f.store.recentEvents = (...args) => { reads++; return original(...args); };
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { release(); await controller.close(); app.unmount(); app.cleanup(); f.close(); });
  await tick(); controller.submit('等待完成'); await tick();
  assert.match(app.lastFrame() ?? '', /╰─{16,}╯ *\n[^\n]*思考中/);
  const before = reads;
  await new Promise(resolve => setTimeout(resolve, 350));
  const glyphs = new Set(app.frames.flatMap(frame => frame.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g) ?? []));
  assert.ok(glyphs.size > 1, 'activity should display multiple real animation frames');
  assert.equal(reads, before, 'animation must not reload the history');
  assert.equal(f.provider.requests.length, 1);
  release(); await controller.waitForIdle(); await tick();
  assert.match(app.lastFrame() ?? '', /本轮结束/);
  assert.ok(!/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(app.lastFrame() ?? ''));
});

test('provider cutoffs appear once in the conversation, with a resume action', async context => {
  const sample = fixture([() => { throw new Error('已达输出限制（max_output_tokens）'); }]);
  const controller = new AgentController(sample.store, sample.config, () => sample.provider, sample.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  context.after(async () => { await controller.close(); app.unmount(); app.cleanup(); sample.close(); });
  await tick(); controller.submit('写一篇长文'); await controller.waitForIdle(); await tick();
  const screen = app.lastFrame() ?? '';
  assert.match(screen, /响应未完成：已达输出限制/);
  assert.equal(screen.match(/max_output_tokens/g)?.length, 1);
  assert.match(screen, /继续/);
});

test('streaming text appears immediately and becomes a single completed message', async t => {
  animatedTerminal(t);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture([], { uiAssistantName: '项目助手', uiCompactMessages: false });
  const provider: Provider = { identity: f.provider.identity, kind: 'chat', generate: async (request, onText) => {
    if (!request.tools.length) return reply('流式回复验证');
    onText?.('**已经收到第一段**'); await gate; return reply('**已经收到第一段**，第二段完成。');
  } };
  const controller = new AgentController(f.store, f.config, () => provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { release(); await controller.close(); app.unmount(); app.cleanup(); f.close(); });
  await tick(); controller.submit('流式测试'); await tick();
  assert.match(app.lastFrame() ?? '', /│ 项目助手 +[^\n]*\d{2}:\d{2}:\d{2} │[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ 已经收到第一段▏? +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*╰─+╯/);
  assert.ok(app.frames.some(frame => / 已经收到第一段▏/.test(frame)));
  assert.match(app.lastFrame() ?? '', /回复中/);
  release(); await controller.waitForIdle(); await tick();
  assert.match(app.lastFrame() ?? '', / 项目助手 +/);
  assert.match(app.lastFrame() ?? '', /│ 已经收到第一段，第二段完成。 +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ \[ 输入 100 Token \] \[ 输出 20 Token \]/);
  assert.match(app.lastFrame() ?? '', /\[ 总耗时 [\d.]+(?:ms|s) \]/);
  assert.equal((app.lastFrame() ?? '').match(/已经收到第一段/g)?.length, 1);
  assert.ok(!(app.lastFrame() ?? '').includes('回复中'));
});

test('tool execution uses the actual command name and settles without a fake progress bar', async t => {
  animatedTerminal(t);
  const f = fixture([reply('先运行检查', [call('slow-command', 'command_run', { executable: process.execPath, args: ['-e', 'setTimeout(()=>{},600)'], cwd: '.', timeout_ms: 5000 })]), reply('检查完成'), reply('命令检查')], { allowCommands: true, uiCompactMessages: false });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 36 }} />);
  t.after(async () => { await controller.close(); app.unmount(); app.cleanup(); f.close(); });
  await tick(); controller.submit('执行检查'); await tick();
  assert.match(app.lastFrame() ?? '', /│ 工具调用 +│[^\n]*\n[^\n]*│ 运行 node(?:\.exe)? -e … +等待结果 +│/);
  assert.match(app.lastFrame() ?? '', /─{16,} *\n[^\n]*运行 node(?:\.exe)? -e …/);
  assert.doesNotMatch(app.lastFrame() ?? '', /setTimeout/);
  assert.equal(controller.progress.get(f.session.id)?.phase, 'tool');
  await controller.waitForIdle(); await tick();
  assert.match(app.lastFrame() ?? '', /检查完成/);
  assert.match(app.lastFrame() ?? '', /│ 先运行检查 +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ 工具调用 +│[^\n]*\n[^\n]*│ 运行 node(?:\.exe)? -e … +已完成 +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ \[ 输入 100 Token \] \[ 输出 20 Token \] +│[^\n]*\n[^\n]*╰─+╯/);
  assert.match(app.lastFrame() ?? '', /│ 检查完成 +│[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ \[ 输入 100 Token \] \[ 输出 20 Token \][^\n]*\n[^\n]*│ \[ 总耗时 [\d.]+(?:ms|s) \]/);
  const final = f.store.recentEvents(f.session.id).find(event => event.runToolCalls === 1);
  assert.ok((final?.runDurationMs ?? 0) >= 600);
  assert.equal(controller.progress.get(f.session.id)?.phase, 'done');
});

test('Escape stops a running request and leaves a static resumable state', async t => {
  animatedTerminal(t);
  const f = fixture();
  const provider: Provider = { identity: f.provider.identity, kind: 'chat', generate: async (_request, _onText, signal) => new Promise((_resolve, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) };
  const controller = new AgentController(f.store, f.config, () => provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { await controller.close(); app.unmount(); app.cleanup(); f.close(); });
  await tick(); controller.submit('执行任务'); await tick(); app.stdin.write('\u001b'); await tick();
  await controller.waitForIdle(); await tick();
  assert.equal(controller.session().status, 'interrupted');
  assert.match(app.lastFrame() ?? '', /已中断/);
  assert.ok(!/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(app.lastFrame() ?? ''));
});

test('reduced motion keeps a static indicator and cancels cleanly', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture([async () => { await gate; return reply('已结束'); }, reply('静态模式验证')], { uiAnimations: false });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 28 }} />);
  t.after(async () => { release(); await controller.close(); app.unmount(); app.cleanup(); f.close(); });
  await tick(); controller.submit('静态模式'); await tick(); await new Promise(resolve => setTimeout(resolve, 180));
  assert.match(app.lastFrame() ?? '', /• 思考中/);
  assert.ok(!/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(app.lastFrame() ?? ''));
  release(); await controller.waitForIdle();
});

test('motion configuration and terminal preferences use a static accessible fallback', t => {
  const previous = process.env.OHMYCLI_REDUCED_MOTION;
  t.after(() => { if (previous === undefined) delete process.env.OHMYCLI_REDUCED_MOTION; else process.env.OHMYCLI_REDUCED_MOTION = previous; });
  process.env.OHMYCLI_REDUCED_MOTION = '1';
  assert.equal(motionEnabled(true), false);
  assert.equal(spinnerFrame(180, false), '•');
  assert.notEqual(spinnerFrame(0), spinnerFrame(180));
  assert.deepEqual(matchingCommands('/mo').map(command => command.name), ['/models']);
});

test('consecutive file reads collapse while real tool errors remain visible', () => {
  const events: Event[] = [];
  for (let index = 0; index < 3; index++) {
    events.push({ id: index * 2, kind: 'turn_item', createdAt: '', data: { kind: 'assistant', reply: reply('', [call(`read-${index}`, 'file_read', { path: `src/${index}.ts` })]) } });
    events.push({ id: index * 2 + 1, kind: 'turn_item', createdAt: '', data: { kind: 'tool', callId: `read-${index}`, text: JSON.stringify(index < 2 ? { ok: true, data: { path: `src/${index}.ts`, content: 'original source' } } : { ok: false, error: { message: '文件不存在' } }) } });
  }
  const collapsed = timeline(events, 72, false).map(line => line.text).join('\n');
  assert.match(collapsed, /│ 助手 +│\n│ ─+ │\n│ 工具调用 +│\n│ 读取 2 个文件.*已完成 +│\n│ 读取 src\/2\.ts.*文件不存在.*失败 +│\n╰─+╯/);
  assert.ok(!collapsed.includes('original source'));
  const expanded = timeline(events, 72, true).map(line => line.text).join('\n');
  assert.match(expanded, /╭─ 读取 src\/0\.ts .*已完成.*╮/);
  assert.match(expanded, /调用参数[\s\S]*结果[\s\S]*内容[\s\S]*original source/);
  assert.match(expanded, /╭─ 读取 src\/2\.ts .*失败.*╮[\s\S]*错误[\s\S]*文件不存在/);
  assert.doesNotMatch(expanded, /"(?:path|ok|content)":|\\"/);
  for (const row of timeline(events, 18, true)) assert.ok(stringWidth(row.text) <= 18, row.text);
});

test('successful internal bookkeeping stays out of the default conversation but is inspectable', () => {
  const events: Event[] = [
    { id: 1, kind: 'turn_item', createdAt: '', data: { kind: 'assistant', reply: reply('', [call('plan', 'task_update', {})]) } },
    { id: 2, kind: 'turn_item', createdAt: '', data: { kind: 'tool', callId: 'plan', text: JSON.stringify({ ok: true, data: { focus: 'recorded plan' } }) } },
  ];
  assert.equal(timeline(events, 80, false).length, 0);
  assert.match(timeline(events, 80, true).map(line => line.text).join('\n'), /recorded plan/);
});

test('history, budget, stats and saved evidence open as readable detail views', async t => {
  const f = fixture([], { uiAnimations: false, uiCompactMessages: false });
  const { session, store } = f;
  session.state.focus = '核对导出字段';
  session.instructions = [{ id: 'instruction-fixture', text: '保留账单表头\n以订单号排序', active: true, replaces: null }];
  const content = '{"actual_source":true}\n账单字段';
  const artifact = store.artifact(session.id, 'file_read result', JSON.stringify({ ok: true, data: { path: 'invoice.json', content } }));
  session.frame.snapshot = JSON.stringify({ activeUserDirectives: session.instructions,
    workingIndex: [{ id: 'work-fixture', artifactId: artifact.id, label: 'invoice.json', stale: false }],
    memoryIndex: [{ id: 'memory-fixture', kind: 'fact', excerpt: '已确认字段', stale: false }] });
  store.saveSession(session);
  store.enqueue(session.id, '待查发票格式');
  store.event(session.id, 'turn_item', { kind: 'user', text: '查找收据号\n保留原文' });
  store.event(session.id, 'turn_item', { kind: 'assistant', reply: reply('', [call('lookup', 'file_search', { query: '收据号' })]) });
  const controller = new AgentController(store, f.config, () => f.provider, session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 96, rows: 43 }} />);
  t.after(async () => { app.unmount(); app.cleanup(); await controller.close(); f.close(); });
  Object.defineProperty(app.stdout, 'columns', { value: 96, configurable: true });
  const open = async (command: string) => {
    app.stdin.write(command); await tick(); app.stdin.write('\r'); await tick();
    const frame = app.lastFrame() ?? '';
    assert.doesNotMatch(frame, /"(?:ok|data|activeUserDirectives|userMaxTokens|requests|kind|query|arguments|sessionId)":|\\"/);
    app.stdin.write('\u001b'); await tick();
    return frame;
  };
  await tick();
  assert.match(app.lastFrame() ?? '', /│ 待处理 +[^\n]*\d{2}:\d{2}:\d{2} │[^\n]*\n[^\n]*│ ─+ │[^\n]*\n[^\n]*│ +│[^\n]*\n[^\n]*│ 待查发票格式 +│/);
  assert.match(await open('/stats'), /累计用量[\s\S]*对话输入估算/);
  assert.match(await open('/budget'), /当前输入预算[\s\S]*任务累计输入上限.*不限[\s\S]*压缩阈值/);
  assert.match(await open('/context'), /核对导出字段[\s\S]*工作材料索引[\s\S]*记忆索引/);
  assert.match(await open('/instructions'), /生效中[\s\S]*保留账单表头[\s\S]*以订单号排序/);
  assert.match(await open('/queue'), /待查发票格式/);
  assert.match(await open('/history 收据号'), /查找收据号[\s\S]*保留原文/);
  assert.match(await open(`/artifact ${artifact.id}`), /归档证据[\s\S]*\{"actual_source":true\}/);
  assert.equal(f.provider.requests.length, 0);
});

test('multiline cursor movement preserves graphemes and empty first lines', () => {
  assert.deepEqual(editInput({ text: '\n文', cursor: 1 }, '', { upArrow: true }), { text: '\n文', cursor: 0 });
  assert.deepEqual(editInput({ text: '\n文', cursor: 0 }, '', { home: true }), { text: '\n文', cursor: 0 });
  const text = 'ab\n中👨‍👩‍👧文';
  const state = editInput({ text, cursor: 2 }, '', { downArrow: true });
  assert.equal(state.cursor, 'ab\n中👨‍👩‍👧'.length);
});

test('TUI keeps an invalid command in the input and reports an actionable error', async t => {
  const f = fixture(); t.after(() => f.close());
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const app = render(<TerminalApp controller={controller} dimensions={{ columns: 90, rows: 26 }} />);
  Object.defineProperty(app.stdout, 'columns', { value: 90, configurable: true });
  app.stdout.emit('resize');
  await tick(); app.stdin.write('/mode invalid'); await tick(); app.stdin.write('\r'); await tick();
  assert.match(app.lastFrame() ?? '', /未知命令/); assert.match(app.lastFrame() ?? '', /\/mode invalid/);
  app.unmount(); app.cleanup(); await controller.close();
});
