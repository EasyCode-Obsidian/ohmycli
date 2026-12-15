import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentController } from '../src/controller.js';
import { Store } from '../src/store.js';
import { call, fixture, reply } from './helpers.js';

test('a model turn starts a background command, then a later turn can check its archived result', async t => {
  const f = fixture([], { allowCommands: true });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  t.after(async () => { await controller.close(); f.close(); });
  const sessionId = f.session.id;
  const options = { executable: process.execPath, cwd: '.', label: 'Background check', timeout_ms: 30000,
    args: ['-e', `const fs = require('node:fs'); console.log('开始检查');
      const tick = setInterval(() => { if (fs.existsSync('release')) { clearInterval(tick); console.error('check failed'); process.exitCode = 7; } }, 25);`] };
  let id = '';
  f.provider.script.push(request => {
    assert.ok(request.tools.some(tool => tool.name === 'background_start'));
    assert.ok(!request.tools.some(tool => tool.name === 'background_status'));
    return reply('', [call('start-job', 'background_start', options)]);
  }, request => {
    const item = request.items.at(-1);
    assert.equal(item?.kind, 'tool');
    if (item?.kind !== 'tool') throw new Error('Missing background start result');
    const result = JSON.parse(item.text);
    assert.equal(result.ok, true);
    assert.equal(result.data.status, 'running');
    id = result.data.id;
    return reply('后台检查已启动');
  });
  const harness = controller.harness();
  await harness.run('Use background_start to run the check.');
  assert.equal(controller.background.get(id).status, 'running');

  const signal = new AbortController();
  const waiting = harness.tools.execute('background_status', { id, wait_ms: 20000 }, signal.signal);
  signal.abort();
  assert.equal((await waiting).ok, false);
  assert.equal(controller.background.get(id).status, 'running');

  const other = controller.newSession();
  const tools = controller.harness(other.id).tools;
  for (const tool of ['background_status', 'background_stop']) {
    assert.equal(JSON.parse((await tools.execute(tool, { id })).full).error.code, 'JOB_NOT_FOUND');
  }
  assert.deepEqual(JSON.parse((await tools.execute('background_list', {})).full).data, []);
  const deadline = Date.now() + 5000;
  let preview = '';
  while (!preview && Date.now() < deadline) {
    preview = controller.background.output(controller.background.get(id), 'stdout', 400).text;
    if (!preview) await delay(25);
  }
  assert.match(preview, /开始检查/);
  writeFileSync(join(f.root, 'release'), '');
  const result = JSON.parse((await harness.tools.execute('background_status', { id, wait_ms: 5000 })).full);
  assert.equal(result.data.status, 'failed');
  assert.equal(result.data.exitCode, 7);
  assert.match(result.data.stderr, /check failed/);
  const reopened = new Store(f.root);
  try {
    const job = reopened.getBackgroundJob(id, sessionId);
    assert.equal(job.status, 'failed');
    assert.match(reopened.getArtifact(sessionId, job.stdoutRef!).text, /开始检查/);
    assert.match(reopened.getArtifact(sessionId, job.stderrRef!).text, /check failed/);
  } finally { reopened.close(); }
});

test('background timeouts, cancellation and interactive shutdown settle and persist', async t => {
  const f = fixture([], { allowCommands: true });
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  t.after(async () => { await controller.close(); f.close(); });
  const { background } = controller;
  const sessionId = f.session.id;
  const spec = { executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: '.', label: null, timeoutMs: 10000 };
  const timed = background.start(sessionId, { ...spec, timeoutMs: 250 });
  const stopped = background.start(sessionId, spec);
  const missing = background.start(sessionId, { ...spec, executable: join(f.root, 'missing-executable') });
  assert.equal(background.stop(stopped.id).status, 'stopping');
  await background.waitForAll();
  assert.deepEqual([timed, stopped, missing].map(job => background.get(job.id).status), ['timed_out', 'cancelled', 'failed']);
  assert.ok(background.get(missing.id).error);

  const closing = background.start(sessionId, spec);
  assert.throws(() => controller.deleteSession(sessionId), /后台任务/);
  await controller.close();
  assert.equal(f.store.getBackgroundJob(closing.id).status, 'interrupted');
  assert.equal(background.count, 0);
  const stale = { ...closing, id: 'stale-job' };
  f.store.saveBackgroundJob(stale);
  f.store.recoverBackgroundJobs();
  assert.equal(f.store.getBackgroundJob(stale.id).status, 'interrupted');
  controller.deleteSession(sessionId);
  assert.deepEqual(f.store.backgroundJobs(sessionId, 40), []);
});
