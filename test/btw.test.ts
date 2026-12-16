import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AgentController } from '../src/controller.js';
import { Extensions } from '../src/extensions.js';
import { btwRequest, mainActivity } from '../src/addons/btw-context.js';
import { configSchema, type Config } from '../src/config.js';
import { sessionEfficiency } from '../src/metrics.js';
import { OpenAIProvider } from '../src/provider.js';
import { TokenCounter } from '../src/tokens.js';
import type { ContextRequest, ModelReply, Provider } from '../src/types.js';
import { requestLines } from '../src/ui/panels.js';
import { call, fixture, reply } from './helpers.js';

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(finish => { resolve = finish; });
  return { promise, resolve };
}

function setup(context: TestContext, generate?: Provider['generate'], options: Partial<Config> = {}) {
  const sample = fixture([], options);
  const extensions = new Extensions(sample.store.locations);
  const provider = generate ? { ...sample.provider, generate } : sample.provider;
  const controller = new AgentController(sample.store, sample.config, () => provider, sample.session.id, { extensions });
  context.after(async () => { await controller.close(); await extensions.close(); sample.close(); });
  return { ...sample, controller, btw: controller.btw, addons: extensions.addons };
}

test('title generation and BTW do not inherit main-thread speed or persistent reasoning', async context => {
  const sample = fixture([], { provider: 'responses', speedMode: 'ultrafast', persistentReasoning: true, reasoningEffort: 'max' });
  const extensions = new Extensions(sample.store.locations);
  const seen: unknown[] = [];
  const controller = new AgentController(sample.store, sample.config, config => ({
    identity: sample.provider.identity, kind: 'responses',
    async generate(request) {
      const purpose = request.purpose ?? (request.cacheKey?.startsWith('btw:') ? 'btw' : request.system.startsWith('Write one short') ? 'title' : 'main');
      seen.push([purpose, config.speedMode, config.persistentReasoning, config.reasoningEffort]);
      if (purpose === 'review') return reply(JSON.stringify({ status: 'complete', checks: [{ criterion: 'review', met: true, evidence: 'Review' }], reason: 'Done' }));
      return reply('Review', [], 'responses');
    },
  }), sample.session.id, { extensions });
  context.after(async () => { await controller.close(); await extensions.close(); sample.close(); });
  controller.submit('Review the report');
  assert.throws(() => controller.updateSettings({ persistentReasoning: false }), { code: 'SESSION_BUSY' });
  await controller.waitForIdle();
  controller.btw.open();
  await controller.btw.ask('What happened?');
  assert.deepEqual(seen, [['main', 'ultrafast', true, 'max'], ['review', 'ultrafast', true, 'max'], ['title', 'auto', false, ''], ['btw', 'auto', false, '']]);
});

test('BTW and the main thread stream concurrently; an explicit notice steers once at the existing tool boundary', async context => {
  const started = deferred<void>();
  const finishMain = deferred<ModelReply>();
  const finishSide = deferred<ModelReply>();
  const main: ContextRequest[] = [];
  const side: ContextRequest[] = [];
  const { btw, root, store, session, controller } = setup(context, async (request, onText, signal, onSummary) => {
    if (request.cacheKey?.startsWith('btw:')) {
      side.push(request);
      onText?.('Side stream');
      return finishSide.promise;
    }
    if (request.system.startsWith('Write one short')) return reply('Review');
    main.push(request);
    if (main.length > 1) return reply('Received the suggestion');
    onSummary?.('Checking totals');
    onText?.('Main partial');
    started.resolve();
    return finishMain.promise;
  });
  controller.submit('Review my report');
  await started.promise;
  const initialRevision = controller.dataRevision;
  const original = controller.harness().tools.definitions();
  btw.open();
  assert.equal(side.length, 0);
  const pending = btw.ask('Side question only');
  assert.equal(btw.answer, 'Side stream');
  assert.equal(controller.dataRevision, initialRevision);
  assert.equal(controller.activeId, session.id);
  assert.equal(controller.liveText.get(session.id), 'Main partial');
  assert.deepEqual(side[0]!.tools, []);
  assert.match(side[0]!.snapshot, /Checking totals/);
  assert.match(side[0]!.snapshot, /Main partial/);
  assert.match(side[0]!.snapshot, /Review my report/);
  await assert.rejects(btw.ask('Too soon'), /Ctrl\+C/);
  finishSide.resolve(reply('A side-only suggestion'));
  await pending;
  assert.equal(store.queued(session.id).length, 0);
  assert.equal(main.length, 1);
  assert.deepEqual(controller.harness().tools.definitions(), original);
  assert.doesNotMatch(JSON.stringify(store.historyItems(session.id)), /side-only|Side question/);
  btw.notifyMain('Double-check totals');
  assert.deepEqual(store.queued(session.id).map(message => message.text), ['[BTW] Double-check totals']);
  finishMain.resolve(reply('Main partial', [call('pending', 'file_create', { path: 'unwanted.txt', content: 'no' })]));
  await controller.waitForIdle();
  assert.equal(main.length, 2);
  assert.match(store.toolRun(session.id, 'pending')!.result!, /CANCELLED_TOOL/);
  assert.equal(existsSync(join(root, 'unwanted.txt')), false);
  assert.equal(store.queued(session.id).length, 0);
  assert.equal(main[1]!.items.filter(item => item.kind === 'user' && item.text === '[BTW] Double-check totals').length, 1);
  assert.doesNotMatch(JSON.stringify(main), /side-only|Side question/);
  assert.equal(controller.liveSummary.size, 0);
});

test('BTW reads only public updates, not replay, guidance, tool payloads, credentials or the master prompt', async context => {
  const { controller, btw, provider, store, session } = setup(context, undefined, { permissionMode: 'readonly' });
  const visible = reply('A public comment', [call('read', 'file_read', { path: 'report.csv', other: 'ARGUMENT_PRIVATE' })]);
  visible.reasoningSummary = 'Public summary';
  visible.replay = [{ encrypted_content: 'OPAQUE_INPUT', reasoning_content: 'PRIVATE_THOUGHT' }];
  store.event(session.id, 'turn_item', { kind: 'guidance', text: 'SYSTEM_RULE' });
  store.event(session.id, 'turn_item', { kind: 'notice', text: 'UNRELATED_EVIDENCE' });
  store.event(session.id, 'turn_item', { kind: 'user', text: 'Review it password=samplePassword' });
  store.event(session.id, 'turn_item', { kind: 'assistant', reply: visible });
  store.event(session.id, 'turn_item', { kind: 'tool', callId: 'read', text: JSON.stringify({ ok: true, data: { bytes: 95, text: 'SECRET_DOCUMENT' } }) });
  const state = controller.session();
  state.state.plan.push({ text: 'Check dates', status: 'doing', id: 'step1' });
  state.frame.snapshot = 'HIDDEN_SNAPSHOT';
  store.saveSession(state);
  const secret = 'sk-' + 'x'.repeat(24);
  provider.script.push(reply('First answer ' + secret), reply('Second answer'));
  btw.open();
  await btw.ask('How is it going? ' + secret);
  const sent = provider.requests[0]!;
  assert.match(sent.snapshot, /Check dates/);
  assert.match(sent.snapshot, /file_read report.csv bytes=95/);
  assert.match(sent.snapshot, /"ok":true/);
  assert.match(sent.snapshot, /A public comment/);
  assert.match(sent.snapshot, /Public summary/);
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|OPAQUE|SYSTEM_RULE|SECRET_DOCUMENT|HIDDEN_SNAPSHOT|UNRELATED_EVIDENCE|samplePassword|sk-xxx/);
  assert.doesNotMatch(JSON.stringify(store.btwTurns(session.id)), /sk-xxx/);
  btw.close();
  btw.open();
  await btw.ask('Now what?');
  assert.match(provider.requests[1]!.snapshot, /First answer/);
  assert.equal(controller.activeId, null);
  const metrics = store.metrics(session.id);
  assert.deepEqual(metrics.map(metric => metric.purpose), ['btw', 'btw']);
  assert.match(requestLines(metrics, 80).map(line => line.text).join(' '), /BTW/);
  const efficiency = sessionEfficiency(metrics);
  assert.equal(efficiency.inputTokens, 200);
  assert.equal(efficiency.estimatedInputTokens, 0);
  assert.equal(efficiency.latestRun, null);
  const history = store.historyItems(session.id);
  btw.clear();
  assert.deepEqual(store.btwTurns(session.id), []);
  assert.deepEqual(store.historyItems(session.id), history);
});

test('BTW cancels on switching, clearing, disabling and close; old streams cannot cross sessions', async context => {
  const requests: { signal: AbortSignal; write: (value: string) => void; finish: (answer: ModelReply) => void }[] = [];
  const { btw, controller, addons, store, session } = setup(context, async (_request, onText, signal) =>
    new Promise(resolve => requests.push({ signal: signal!, write: onText!, finish: resolve })));
  assert.equal(addons.enabled('ohmycli.btw'), true);
  btw.open();
  const first = btw.ask('First');
  requests[0]!.finish(reply('First answer'));
  await first;
  const stale = btw.ask('Old');
  const other = controller.newSession();
  assert.equal(btw.isOpen, false);
  assert.throws(() => btw.notifyMain('not for this session'), /btw/);
  btw.open();
  assert.equal(btw.turns.length, 0);
  const next = btw.ask('Next');
  assert.ok(requests[1]!.signal.aborted);
  requests[1]!.write('Old draft');
  requests[1]!.finish(reply('Old answer'));
  await stale;
  assert.ok(btw.busy);
  assert.equal(btw.answer, '');
  btw.clear();
  assert.ok(requests[2]!.signal.aborted);
  requests[2]!.finish(reply('Cleared'));
  await next;
  assert.deepEqual(store.btwTurns(other.id), []);
  controller.select(session.id);
  btw.open();
  assert.deepEqual(btw.turns.map(turn => turn.answer), ['First answer']);
  const abort = btw.ask('Stop');
  addons.setEnabled('btw', false);
  controller.refreshExtensions();
  assert.ok(requests[3]!.signal.aborted);
  assert.throws(() => btw.open(), /addons/);
  requests[3]!.finish(reply('Disabled'));
  await abort;
  addons.setEnabled('btw', true);
  controller.refreshExtensions();
  btw.open();
  controller.deleteSession(session.id);
  assert.deepEqual(store.btwTurns(session.id), []);
  assert.equal(btw.isOpen, false);
  btw.open();
  const shutdown = btw.ask('Closing');
  await controller.close();
  assert.ok(requests[4]!.signal.aborted);
  requests[4]!.finish(reply('Late answer'));
  await shutdown;
  assert.deepEqual(store.btwTurns(other.id), []);
});

test('BTW never executes returned calls and does not record failed or cancelled replies as conversation', async context => {
  const { btw, provider, store, session, root, controller } = setup(context);
  const delayed = deferred<ModelReply>();
  provider.script.push(() => delayed.promise, () => { throw new Error('Offline'); },
    reply('do it', [call('unsafe', 'file_create', { path: 'unsafe.txt', content: 'no' })]), reply('Try the draft'));
  btw.open();
  const cancelled = btw.ask('Wait');
  btw.cancel();
  delayed.resolve(reply('Cancelled answer'));
  await cancelled;
  await btw.ask('Retry');
  assert.match(btw.error, /Offline/);
  assert.equal(controller.lastError, null);
  await btw.ask('Can you run this?');
  assert.match(btw.error, /不会执行工具/);
  assert.equal(existsSync(join(root, 'unsafe.txt')), false);
  assert.deepEqual(store.btwTurns(session.id), []);
  await btw.ask('Draft instead');
  assert.equal(btw.error, '');
  assert.deepEqual(store.btwTurns(session.id), [{ question: 'Draft instead', answer: 'Try the draft' }]);
});

test('BTW respects a small context window without truncating the current question or requiring the entire main history', async context => {
  const { config, session } = setup(context, undefined, { maxContextTokens: 2000 });
  const main = mainActivity(session, []);
  for (let index = 0; index < 90; index++) main.updates.push({ kind: 'assistant', text: 'Note ' + index + ' ' + '重复数据'.repeat(500) });
  const turns = Array.from({ length: 30 }, (_, index) => ({ question: 'Question ' + index, answer: 'Long text '.repeat(2000) }));
  const { request, estimatedInputTokens } = btwRequest(config, session.id, 'Which part changed?', turns, main);
  const tokens = new TokenCounter();
  assert.ok(estimatedInputTokens <= 2000);
  assert.ok(tokens.count(request) < 2000);
  assert.match(request.snapshot, /Note 89/);
  assert.match(request.snapshot, /Question 29/);
  assert.doesNotMatch(request.snapshot, /Note 0 /);
  assert.deepEqual(request.items, [{ kind: 'user', text: 'Which part changed?' }]);
  assert.throws(() => btwRequest(config, session.id, 'word '.repeat(2200), turns, main), /问题太长/);
});

test('Responses streams only designated summary text into BTW, not private reasoning or the normal output', async context => {
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', model: 'test', baseURL: 'http://localhost/v1' }), 'local');
  context.mock.method(provider.client.responses, 'create', async () => ({ async *[Symbol.asyncIterator]() {
    yield { type: 'response.reasoning_text.delta', delta: 'PRIVATE' };
    yield { type: 'response.reasoning_summary_text.delta', delta: 'Public ' };
    yield { type: 'response.reasoning_summary_text.delta', delta: 'summary' };
    yield { type: 'response.output_text.delta', delta: 'Answer' };
    yield { type: 'response.completed', response: { id: 'r', status: 'completed', output: [
      { type: 'reasoning', encrypted_content: 'OPAQUE', summary: [{ type: 'summary_text', text: 'Public summary' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer', annotations: [] }] },
    ] } };
  } }));
  const text: string[] = [];
  const summaries: string[] = [];
  const result = await provider.generate({ system: 'Test', snapshot: '{}', items: [], tools: [] }, delta => text.push(delta), undefined,
    value => summaries.push(value));
  assert.deepEqual(text, ['Answer']);
  assert.deepEqual(summaries, ['Public ', 'Public summary']);
  assert.equal(result.reasoningSummary, 'Public summary');
  assert.equal(result.text, 'Answer');
});
