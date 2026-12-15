import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pendingCalls } from '../src/context.js';
import { sessionEfficiency } from '../src/metrics.js';
import { requestLines } from '../src/ui/panels.js';
import { usageCost } from '../src/harness.js';
import { call, fixture, reply } from './helpers.js';

test('latest run combines conversation rounds, excludes titles and refuses to invent missing billing counters', async context => {
  const pricing = { input: 2, output: 4, cachedInput: 1, cacheWrite: null };
  const sample = fixture([reply('first'), reply('', [call('list', 'directory_list', { path: '.' })]), reply('done')], { pricing });
  context.after(() => sample.close());
  await sample.harness.run('first task');
  await sample.harness.run('second task');
  const metrics = sample.store.metrics(sample.session.id);
  const last = metrics.at(-1)!;
  const title = { ...last, purpose: 'title' as const, runId: 'separate-title' };
  const summary = sessionEfficiency([...metrics, title]);
  assert.equal(summary.inputTokens, 400);
  const run = summary.latestRun!;
  assert.equal(run.runId, last.runId);
  assert.deepEqual([run.requests, run.requestedTools, run.inputTokens, run.outputTokens, run.totalTokens], [2, 1, 200, 40, 240]);
  assert.deepEqual([run.cachedTokens, run.uncachedInputTokens, run.estimatedCost], [100, 100, 0.00046]);
  const rows = requestLines([...metrics, title], 85).map(line => line.text).join('\n');
  assert.match(rows, /最近一轮合计[\s\S]*工具请求 1[\s\S]*合计 Token\s+240[\s\S]*上下文组装/);
  const unknown = { ...last, cacheReadReported: false, estimatedCost: null };
  assert.equal(usageCost(unknown, pricing), null);
  const incomplete = sessionEfficiency([...metrics.slice(0, -1), unknown]).latestRun!;
  assert.equal(incomplete.totalTokens, 240);
  assert.deepEqual([incomplete.cachedTokens, incomplete.uncachedInputTokens, incomplete.estimatedCost], [null, null, null]);
  const absent = sessionEfficiency([...metrics.slice(0, -1), { ...last, reported: false }]).latestRun!;
  assert.equal(absent.totalTokens, null);
  assert.equal(absent.inputTokens, null);
  assert.ok(absent.estimatedInputTokens > 0);
});

test('cache coverage excludes missing counters without dropping reported input or real zeroes', async context => {
  const sample = fixture([reply('ok')]);
  context.after(() => sample.close());
  await sample.harness.run('check');
  const [metric] = sample.store.metrics(sample.session.id);
  const missing = { ...metric!, inputTokens: 1000, cachedTokens: 0, cacheReadReported: false };
  const zero = { ...metric!, cachedTokens: 0, cacheReadReported: true };
  const totals = sessionEfficiency([metric!, missing, zero]);
  assert.equal(totals.inputTokens, 1200);
  assert.equal(totals.cacheReadRatio, 0.25);
  assert.equal(totals.cacheReportedRequests, 2);
  assert.equal(totals.uncachedInputTokens, null);
  assert.equal(sessionEfficiency([missing]).cachedTokens, null);
  assert.equal(sessionEfficiency([zero]).cacheReadRatio, 0);
  const partial = sessionEfficiency([{ ...metric!, inputTokensComplete: false, cacheWriteReported: false }]);
  assert.equal(partial.usageComplete, false);
  assert.equal(partial.cachedTokens, 50);
  assert.equal(partial.cacheReadRatio, null);
  assert.equal(partial.cacheWriteTokens, null);
  assert.equal(partial.ordinaryInputTokens, null);
  assert.equal(partial.latestRun?.totalTokens, null);
  assert.equal(partial.latestRun?.outputTokens, 20);
});

test('a re-materialized but identical tool list does not invalidate the prefix estimate', context => {
  const sample = fixture();
  context.after(() => sample.close());
  const { harness, session } = sample;
  const { request } = harness.context.prepare(session, harness.tools.definitions());
  const trace = harness.context.traceCache({ ...request, tools: structuredClone(request.tools) });
  assert.equal(trace.toolsChanged, false);
  assert.equal(trace.appendOnly, true);
});

test('large protected directives do not rewrite the prefix on every short follow-up', async context => {
  const sample = fixture([reply('ready'), reply('yes'), reply('done')], { phaseCheckpointTokens: 4000 });
  context.after(() => sample.close());
  const directive = 'Preserve this constraint. '.repeat(1300);
  await sample.harness.run(directive);
  const initialEpoch = sample.session.frame.epoch;
  await sample.harness.run('What about tests?');
  await sample.harness.run('Thanks');
  assert.equal(sample.session.frame.epoch, initialEpoch);
  const requests = sample.provider.requests;
  for (const [index, previous] of requests.slice(0, -1).entries()) {
    const next = requests[index + 1]!;
    assert.equal(next.snapshot, previous.snapshot);
    assert.deepEqual(next.tools, previous.tools);
    assert.deepEqual(next.items.slice(0, previous.items.length), previous.items);
  }
  assert.ok(sample.store.metrics(sample.session.id).slice(1).every(metric => metric.cache?.appendOnly));
  sample.harness.checkpoint('explicit');
  assert.ok(sample.session.frame.epoch > initialEpoch);
  assert.equal(JSON.parse(sample.session.frame.snapshot).activeUserDirectives[0].text, directive);
});

test('automatic archive lookup adds evidence without enabling a new model tool', async context => {
  const sample = fixture([reply('ready'), reply('found')]);
  context.after(() => sample.close());
  await sample.harness.run('Hello');
  await sample.harness.run('Search the archive for "hello".');
  const [previous, next] = sample.provider.requests;
  assert.ok(next!.items.some(item => item.kind === 'notice' && item.text.startsWith('Harness archive search')));
  assert.deepEqual(next!.tools.map(tool => tool.name), previous!.tools.map(tool => tool.name));
  assert.equal(sample.store.metrics(sample.session.id).at(-1)?.cache?.appendOnly, true);
});

test('tool activation is idempotent for repeated names and restored duplicate lists', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const { harness, session } = sample;
  const project = () => harness.context.advertisedTools(session, harness.tools.definitions());
  project();
  const activated = await harness.tools.execute('tools_enable', { names: ['file_edit', 'file_edit'] });
  assert.deepEqual(JSON.parse(activated.full).data.enabled, ['file_edit']);
  const after = project();
  session.frame.toolNames!.push('file_edit');
  assert.equal(project(), after);
  assert.equal(session.frame.toolNames!.filter(name => name === 'file_edit').length, 1);
  assert.equal(after.filter(tool => tool.name === 'file_edit').length, 1);
});

test('read tools accept omitted pagination but keep strict advertised schemas and validation', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const { tools, workspace } = sample.harness;
  workspace.write('example.txt', 'one\ntwo', null);
  const listed = await tools.execute('directory_list', { path: '.' });
  assert.ok(listed.ok, listed.inline);
  const searched = await tools.execute('file_search', { path: '.', query: 'two' });
  assert.ok(searched.ok, searched.inline);
  assert.equal(JSON.parse(searched.full).data.matches[0].line, 2);
  assert.ok((await tools.execute('artifact_read', { id: searched.artifactId })).ok);
  assert.ok((await tools.execute('history_read', {})).ok);
  assert.ok((await tools.execute('changes_list', {})).ok);
  assert.ok((await tools.execute('memory_search', { query: 'one' })).ok);
  assert.equal((await tools.execute('file_search', { path: '.', limit: 3 })).ok, false);
  assert.equal((await tools.execute('directory_list', { path: '.', limit: 0 })).ok, false);
  assert.equal((await tools.execute('file_search', { path: '.', query: 'two', regex: true })).ok, false);
  for (const name of ['directory_list', 'file_search', 'history_read', 'artifact_read']) {
    const schema = tools.definitions().find(tool => tool.name === name)!.parameters;
    assert.deepEqual(schema.required, Object.keys(schema.properties as object));
  }
});

test('a conflicting tool ID cannot strand pending calls or partially execute the batch', async context => {
  const sample = fixture([
    reply('', [call('used', 'path_stat', { path: '.' })]),
    reply('', [call('write', 'file_create', { path: 'no.txt', content: 'no' }), call('used', 'path_stat', { path: 'other' })]),
    reply('recovered'),
  ]);
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('inspect'), { code: 'DUPLICATE_TOOL_ID' });
  assert.equal(existsSync(join(sample.root, 'no.txt')), false);
  assert.equal(sample.store.toolRun(sample.session.id, 'write'), null);
  assert.deepEqual(pendingCalls(sample.store.getSession(sample.session.id).frame.items), []);
  assert.equal(await sample.harness.run(null), 'recovered');
});

test('parallel reads cannot bypass the failure limit by batching repeated calls', async context => {
  const sample = fixture([reply('', ['first', 'second', 'third'].map(id => call(id, 'file_read', { path: 'missing' }))), reply('unreachable')],
    { repeatedFailureLimit: 2 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('check'), { code: 'LOOP_DETECTED' });
  assert.match(sample.store.toolRun(sample.session.id, 'third')!.result!, /REPEATED_TOOL_FAILURE/);
  assert.deepEqual(pendingCalls(sample.session.frame.items), []);
});

test('TTFS starts at turn submission, skips tool arguments and whitespace; TPS uses visible streaming time', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  let clock = 0;
  context.mock.method(performance, 'now', () => clock);
  let request = 0;
  sample.provider.generate = async (_input, onText) => {
    request++;
    if (request === 1) {
      clock = 100;
      return reply('', [call('read', 'directory_list', { path: '.' })]);
    }
    clock += 100;
    onText?.(' ');
    clock += 200;
    onText?.('first');
    clock += request === 2 ? 500 : 1000;
    onText?.(' last');
    clock += 300;
    const result = reply(' first last');
    result.usage.reasoningTokens = 4;
    if (request === 4) result.usage.reported = false;
    return result;
  };
  await sample.harness.run('review');
  await sample.harness.run('next');
  await sample.harness.run('no counters');
  const metrics = sample.store.metrics(sample.session.id);
  assert.equal(metrics[0]?.turnSpeed, undefined);
  assert.deepEqual(metrics[1]?.turnSpeed, { ttfsMs: 400, tps: 32 });
  assert.deepEqual(metrics[2]?.turnSpeed, { ttfsMs: 300, tps: 16 });
  assert.deepEqual(metrics[3]?.turnSpeed, { ttfsMs: 300, tps: null });
  const history = sample.store.recentEvents(sample.session.id).filter(event => event.turnSpeed);
  assert.deepEqual(history[0]?.turnSpeed, metrics[1]?.turnSpeed);
  const summary = sessionEfficiency([...metrics, { ...metrics[1]!, purpose: 'title' }]);
  assert.equal(summary.turns.length, 3);
  assert.equal(summary.meanTtfsMs, 1000 / 3);
  assert.equal(summary.meanTps, 24);
  assert.equal(summary.latestRun?.ttfsMs, 300);
  assert.equal(summary.latestRun?.tps, null);
  assert.match(requestLines(metrics, 72).map(line => line.text).join('\n'), /TTFS 400 ms · TPS 32.0 tok\/s/);
});

test('non-streaming, interrupted, single-chunk and legacy requests never invent output speeds', async context => {
  const sample = fixture([reply('one'), reply('two'), reply('', [call('third', 'directory_list', { path: '.' })])]);
  context.after(() => sample.close());
  await sample.harness.run('first');
  sample.config.stream = false;
  await sample.harness.run('second');
  await assert.rejects(sample.harness.run('interrupt'), /Unexpected model call/);
  const metrics = sample.store.metrics(sample.session.id);
  const summary = sessionEfficiency(metrics);
  assert.equal(summary.turns.length, 2);
  assert.ok(summary.turns.every(turn => turn.tps === null && turn.ttfsMs !== null));
  assert.equal(summary.meanTps, null);
  const { turnSpeed: _speed, ...legacy } = metrics[0]!;
  assert.equal(sessionEfficiency([legacy]).meanTtfsMs, null);
  assert.equal(sessionEfficiency([]).meanTps, null);
});

test('a read batch observes the stricter retry limit reached by failures on different paths', async context => {
  const paths = ['missing', 'other', 'another', 'last', 'missing'];
  const sample = fixture([reply('', paths.map((path, index) => call(`read-${index}`, 'file_read', { path }))), reply('unreachable')],
    { repeatedFailureLimit: 2 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('check'), { code: 'LOOP_DETECTED' });
  assert.doesNotMatch(sample.store.toolRun(sample.session.id, 'read-3')!.result!, /REPEATED_TOOL_FAILURE/);
  assert.match(sample.store.toolRun(sample.session.id, 'read-4')!.result!, /REPEATED_TOOL_FAILURE/);
  assert.deepEqual(pendingCalls(sample.session.frame.items), []);
});
