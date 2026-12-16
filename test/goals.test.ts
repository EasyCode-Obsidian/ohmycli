import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AgentController } from '../src/controller.js';
import { goalReport, parseGoal } from '../src/goals.js';
import { Harness } from '../src/harness.js';
import { sessionEfficiency } from '../src/metrics.js';
import { call, fixture, reply } from './helpers.js';

function review(status: 'complete' | 'continue' | 'blocked', reason = 'missing totals', met = status === 'complete') {
  return reply(JSON.stringify({ status, checks: [{ criterion: 'totals', met, evidence: met ? '100' : reason }], reason }));
}

test('persistent execution reviews draft answers out of band, continues normally through tools and charges the same run', async context => {
  const sample = fixture([
    reply('I will produce the report.'), review('continue'),
    reply('', [call('create', 'file_create', { path: 'report.csv', content: '100' })]),
    reply('Total 100'), review('complete', 'verified'),
  ], { persistentReasoning: true });
  context.after(() => sample.close());
  const { harness, session, provider, store } = sample;
  const output: string[] = [];
  assert.equal(await harness.run('Write report.csv with totals', { onText: text => output.push(text) }), 'Total 100');
  assert.deepEqual(output, ['I will produce the report.', 'Total 100']);
  assert.equal(harness.workspace.read('report.csv').text, '100');
  assert.equal(session.instructions.length, 1);
  assert.equal(session.goal?.mode, 'persistent');
  assert.equal(session.goal?.reviews, 2);
  assert.equal(session.goal?.steps, 3);
  assert.equal(store.getSession(session.id).goal?.status, 'completed');
  assert.deepEqual(provider.requests.map(request => request.purpose ?? 'work'), ['work', 'review', 'work', 'work', 'review']);
  assert.ok(provider.requests.filter(request => request.purpose).every(request => !request.tools.length && !request.items.length));
  assert.match(JSON.stringify(provider.requests[2]?.items), /missing totals/);
  assert.match(provider.requests[4]!.snapshot, /file_create OK/);
  assert.equal(store.runs(session.id).length, 1);
  const metrics = store.metrics(session.id);
  assert.equal(metrics.filter(metric => metric.purpose === 'review').length, 2);
  const summary = sessionEfficiency(metrics);
  assert.equal(summary.inputTokens, 500);
  assert.equal(summary.outputTokens, 100);
  assert.equal(summary.latestRun?.inputTokens, 500);
  assert.equal(summary.turns.length, 1);
  assert.equal(store.runs(session.id)[0]!.inputTokens, 500);
  assert.doesNotMatch(harness.context.system(session), /persistent execution/);
});

test('explicit goals keep the original objective across checkpoints, block for input and resume with corrections', async context => {
  const sample = fixture([reply('Which file?'), review('blocked', 'Need the source'), reply('100'), review('complete', 'verified'), reply('ordinary')]);
  context.after(() => sample.close());
  const { harness, session, provider, store } = sample;
  await assert.rejects(harness.run('Compute totals', { goal: 'start' }), { code: 'GOAL_BLOCKED' });
  assert.equal(session.goal?.status, 'blocked');
  assert.match(goalReport(session), /Need the source/);
  await assert.rejects(harness.run('Replace this', { goal: 'start' }), { code: 'GOAL_EXISTS' });
  harness.checkpoint('test');
  const restored = new Harness(store, sample.config, provider, store.getSession(session.id));
  assert.equal(await restored.run('Use the provided value 100', { goal: 'resume' }), '100');
  assert.equal(restored.session.goal?.deadline, session.goal?.deadline);
  assert.equal(restored.session.goal?.status, 'completed');
  assert.match(provider.requests[3]!.snapshot, /Compute totals/);
  assert.match(provider.requests[3]!.snapshot, /Use the provided value 100/);
  await assert.rejects(restored.run(null, { goal: 'resume' }), { code: 'NO_GOAL' });
  assert.equal(await restored.run('Separate question'), 'ordinary');
  assert.doesNotMatch(provider.requests.at(-1)!.system, /persistent execution/);
});

test('an invalid review or a reviewer tool call cannot mark success, run operations or enter the main tool history', async context => {
  const sample = fixture([reply('100'), reply('unparseable'),
    reply(review('complete').text, [call('forged', 'file_create', { path: 'not-allowed.txt', content: 'bad' })]),
    review('complete', 'verified')]);
  context.after(() => sample.close());
  const { session, harness, store, provider } = sample;
  await assert.rejects(harness.run('Provide totals', { goal: 'start' }), { code: 'GOAL_REVIEW_INVALID' });
  assert.equal(session.goal?.status, 'paused');
  assert.ok(store.getSession(session.id).goal?.pendingReview);
  await assert.rejects(harness.run(null), { code: 'GOAL_REVIEW_INVALID' });
  assert.equal(existsSync(join(sample.root, 'not-allowed.txt')), false);
  assert.equal(store.toolRun(session.id, 'forged'), null);
  assert.equal(await harness.run(null), '100');
  assert.equal(provider.requests.filter(request => !request.purpose).length, 1);
  assert.equal(session.instructions.length, 1);
});

test('inconsistent completion checks do not pass and lack of progress pauses instead of looping', async context => {
  const sample = fixture([reply('not done'), review('complete', 'missing', false), reply('still not done'), review('continue')], { repeatedFailureLimit: 2 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Sum totals', { goal: 'start' }), { code: 'GOAL_STALLED' });
  assert.equal(sample.session.goal?.status, 'paused');
  assert.equal(sample.session.goal?.reviews, 2);
  assert.equal(sample.provider.requests.length, 4);
});

test('repeated identical successful observations cannot keep a goal spinning in tools', async context => {
  const sample = fixture([1,2,3].map(index => reply('', [call('inspect-' + index, 'directory_list', { path: '.' })])), { repeatedFailureLimit: 2 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Check directory', { goal: 'start' }), { code: 'GOAL_STALLED' });
  assert.equal(sample.provider.requests.length, 2);
  assert.equal(sample.session.goal?.status, 'paused');
});

test('review shares the input budget, stores its pending candidate and never repeats the completed write on resume', async context => {
  const sample = fixture([reply('', [call('make', 'file_create', { path: 'one.txt', content: '100' })]),
    { ...reply('100'), usage: { ...reply('').usage, inputTokens: 30000 } }, review('complete', 'verified')], { maxRunInputTokens: 30000 });
  context.after(() => sample.close());
  const { store, provider, session, harness } = sample;
  await assert.rejects(harness.run('Write one.txt', { goal: 'start' }), { code: 'RUN_TOKEN_BUDGET' });
  assert.equal(provider.requests.length, 2);
  assert.equal(session.goal?.status, 'paused');
  const resumed = new Harness(store, sample.config, provider, store.getSession(session.id));
  assert.equal(await resumed.run(null), '100');
  assert.equal(provider.requests[2]?.purpose, 'review');
  assert.equal(store.changes(session.id).length, 1);
});

test('mid-review steering supersedes the old decision and follows the additional user instruction', async context => {
  const sample = fixture([reply('old'), () => {
    sample.store.enqueue(sample.session.id, 'also include totals');
    return review('complete');
  }, reply('100'), review('complete')]);
  context.after(() => sample.close());
  assert.equal(await sample.harness.run('Prepare a report', { goal: 'start' }), '100');
  assert.equal(sample.session.instructions.length, 2);
  assert.match(sample.provider.requests[3]!.snapshot, /also include totals/);
});

test('denied operations block automatic continuation without another model request or approval retry', async context => {
  const sample = fixture([reply('', [call('write', 'file_create', { path: 'denied.txt', content: '100' })])], { permissionMode: 'standard' });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Write totals', { goal: 'start' }), { code: 'GOAL_BLOCKED' });
  assert.equal(existsSync(join(sample.root, 'denied.txt')), false);
  assert.equal(sample.provider.requests.length, 1);
  assert.equal(sample.session.goal?.status, 'blocked');
  assert.match(sample.store.toolRun(sample.session.id, 'write')!.result!, /PERMISSION_DENIED/);
});

test('a goal-owned open plan prevents premature acceptance and survives checkpoint compaction', async context => {
  const plan = (status: string) => call('step-' + status, 'task_update', {
    phase: 'verify', focus: 'Totals', handoff: 'Check all totals', plan: [{ id: 'check', text: 'Check totals', status }], open_questions: [],
  });
  const sample = fixture([reply('', [plan('doing')]), reply('100'), review('complete'),
    reply('', [plan('done')]), reply('Verified: 100'), review('complete')], { maxToolRounds: 3 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Check totals', { goal: 'start' }), { code: 'ROUND_LIMIT' });
  assert.equal(sample.session.goal?.checks.at(-1)?.met, false);
  sample.harness.checkpoint('compress');
  assert.equal(await sample.harness.run(null, { goal: 'resume' }), 'Verified: 100');
  assert.equal(sample.session.goal?.status, 'completed');
  assert.match(JSON.stringify(sample.provider.requests[3]), /Check totals/);
});

test('a resumed review is visible to another terminal and a pause takes priority over a simultaneous acceptance', async context => {
  const sample = fixture([reply('100'), () => {
    assert.equal(sample.store.getSession(sample.session.id).goal?.status, 'running');
    assert.ok(sample.store.requestGoalInterrupt(sample.session.id, 'pause'));
    return review('complete');
  }, review('complete')], { maxToolRounds: 1 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Total', { goal: 'start' }), { code: 'ROUND_LIMIT' });
  await assert.rejects(sample.harness.run(null, { goal: 'resume' }), { code: 'GOAL_INTERRUPTED' });
  assert.equal(sample.session.goal?.status, 'paused');
  assert.ok(sample.session.goal?.pendingReview);
  assert.equal(await sample.harness.run(null, { goal: 'resume' }), '100');
  assert.equal(sample.session.goal?.status, 'completed');
  assert.equal(sample.provider.requests.length, 3);
});

test('a crashed run stays paused on reopen, and an elapsed window is renewed only on manual resume', async context => {
  const sample = fixture([reply('100'), review('complete')], { maxToolRounds: 1 });
  context.after(() => sample.close());
  await assert.rejects(sample.harness.run('Compute totals', { goal: 'start' }), { code: 'ROUND_LIMIT' });
  const { store, session, provider } = sample;
  session.status = 'running';
  session.goal!.status = 'running';
  session.goal!.deadline = new Date(0).toISOString();
  store.saveSession(session);
  store.saveRun({ ...store.runs(session.id)[0]!, status: 'running' });
  store.recoverRuns();
  const restored = store.getSession(session.id);
  assert.equal(restored.goal!.status, 'paused');
  assert.equal(Date.parse(restored.goal!.deadline), 0);
  assert.equal(provider.requests.length, 1);
  const harness = new Harness(store, sample.config, provider, restored);
  assert.equal(await harness.run(null, { goal: 'resume' }), '100');
  assert.ok(Date.parse(restored.goal!.deadline) > Date.now());
  assert.equal(provider.requests.at(-1)?.purpose, 'review');
});

test('pause and stop abort only the selected active goal and stopped work cannot be accidentally resumed', async context => {
  const sample = fixture();
  let notify!: () => void;
  let started = new Promise<void>(resolve => { notify = resolve; });
  const controller = new AgentController(sample.store, sample.config, () => ({
    kind: 'chat', identity: sample.provider.identity,
    async generate(_request, _onText, signal) {
      notify();
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }));
    },
  }), sample.session.id);
  context.after(async () => { await controller.close(); sample.close(); });
  controller.goal(parseGoal('Prepare a report'));
  await started;
  const other = controller.newSession();
  assert.throws(() => controller.goal(parseGoal('pause')), { code: 'NO_GOAL' });
  assert.equal(controller.activeId, sample.session.id);
  controller.select(sample.session.id);
  controller.goal(parseGoal('pause'));
  await controller.waitForIdle();
  assert.equal(sample.store.getSession(sample.session.id).goal?.status, 'paused');
  started = new Promise<void>(resolve => { notify = resolve; });
  controller.goal(parseGoal('resume'));
  await started;
  controller.goal(parseGoal('stop'));
  await controller.waitForIdle();
  assert.equal(controller.session().goal?.status, 'stopped');
  assert.equal(controller.session().status, 'idle');
  assert.throws(() => controller.goal(parseGoal('resume')), { code: 'NO_GOAL' });
  await assert.rejects(controller.harness().run(null), { code: 'GOAL_STOPPED' });
  assert.equal(controller.session(other.id).goal, undefined);
});
