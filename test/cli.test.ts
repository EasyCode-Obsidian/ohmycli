import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fixture } from './helpers.js';
import { VERSION } from '../src/version.js';
import { ModelInterfaces } from '../src/model-interfaces.js';
import { Store } from '../src/store.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const cwd = fileURLToPath(new URL('..', import.meta.url));
async function invoke(args: string[], root: string) {
  return exec(process.execPath, ['--import', 'tsx', cli, ...args, '--workspace', root], {
    cwd, windowsHide: true, timeout: 10000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'zh_CN.UTF-8', OHMYCLI_LANGUAGE: '', OPENAI_API_KEY: '', OHMYCLI_MODEL: '', OHMYCLI_PROVIDER: '', OPENAI_BASE_URL: '',
      OHMYCLI_HOME: join(root, 'test-user-data'), OHMYCLI_STORAGE_SCOPE: '', OHMYCLI_SPEED: '', OHMYCLI_PERSISTENT_REASONING: '' },
  });
}

test('CLI help, init and schema inspection work without a model key', async t => {
  const f = fixture(); t.after(() => f.close());
  const help = (await invoke(['--help'], f.root)).stdout;
  assert.ok(help.includes('ohmycli ' + VERSION));
  assert.doesNotMatch(help, /ohmycli (?:skills|mcp)\b|\/(?:skills|mcp)\b/);
  await assert.rejects(invoke(['mcp', 'list'], f.root), /UNKNOWN_COMMAND/);
  assert.match((await invoke(['init'], f.root)).stdout, /已初始化/);
  await assert.rejects(invoke(['init'], f.root));
  const schemas = JSON.parse((await invoke(['tools'], f.root)).stdout) as Array<{ name: string; parameters: Record<string, unknown> }>;
  assert.equal(schemas.length, 41);
  assert.ok(schemas.some(schema => schema.name === 'askUserQuestion'));
  assert.deepEqual(schemas.filter(schema => schema.name.startsWith('web_')).map(schema => schema.name), ['web_search', 'web_open']);
  assert.ok(schemas.some(s => s.name === 'file_edit'));
  assert.ok(schemas.some(s => s.name === 'command_run'));
  const checkObjects = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    const object = value as Record<string, unknown>;
    if (object.type === 'object') {
      assert.equal(object.additionalProperties, false);
      assert.deepEqual([...(object.required as string[])].sort(), Object.keys(object.properties as object).sort());
    }
    for (const child of Object.values(object)) if (Array.isArray(child)) child.forEach(checkObjects); else checkObjects(child);
  };
  schemas.forEach(schema => checkObjects(schema.parameters));
  assert.deepEqual(schemas.filter(tool => tool.name.startsWith('background_')).map(tool => tool.name),
    ['background_start', 'background_list', 'background_status', 'background_stop']);
  writeFileSync(join(f.store.directory, 'config.json'), JSON.stringify({ profile: 'reviewer', allowCommands: false }));
  assert.deepEqual(JSON.parse((await invoke(['tools'], f.root)).stdout), schemas);
  await invoke(['config', 'set', 'webSearch', 'false'], f.root);
  assert.doesNotMatch((await invoke(['tools'], f.root)).stdout, /web_search|web_open/);
  assert.ok(!('profile' in JSON.parse((await invoke(['config'], f.root)).stdout)));
});

test('model flags are temporary, protocol-aware and override saved workspace preferences', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const settings = async (...args: string[]) => JSON.parse((await invoke(['config', ...args], sample.root)).stdout);
  const temporary = await settings('--ultrafast', '--persistent', '--effort', 'max');
  assert.equal(temporary.speedMode, 'ultrafast');
  assert.equal(temporary.persistentReasoning, true);
  assert.equal(temporary.reasoningEffort, 'max');
  assert.equal((await settings()).speedMode, 'auto');
  await invoke(['config', 'set', 'persistentReasoning', 'true'], sample.root);
  const override = await settings('--fast', '--no-persistent');
  assert.equal(override.persistentReasoning, false);
  assert.equal(override.speedMode, 'fast');
  assert.equal((await settings()).persistentReasoning, true);
  await assert.rejects(settings('--fast', '--speed', 'auto'), /INVALID_MODE/);
  await assert.rejects(settings('--provider', 'claude', '--ultrafast'), /UNSUPPORTED_MODE/);
  assert.equal((await settings('--provider', 'chat', '--persistent')).persistentBackend, 'cli');
  assert.equal((await settings('--native-persistent')).persistentBackend, 'native');
  await assert.rejects(settings('--provider', 'chat', '--native-persistent'), /UNSUPPORTED_MODE/);
  await assert.rejects(settings('--persistent', '--native-persistent'), /INVALID_MODE/);
  await assert.rejects(settings('--provider', 'gemini', '--fast'), /UNSUPPORTED_MODE/);
  const doctor = JSON.parse((await invoke(['doctor', '--provider', 'claude', '--speed', 'fast'], sample.root)).stdout);
  assert.equal(doctor.speedMode, 'fast');
  assert.equal(doctor.persistentReasoning, true);
  assert.equal(doctor.persistentBackend, 'cli');
});

test('goal CLI preserves blocked work across processes, resumes with steering and prints only verified output', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  let count = 0;
  const server = createServer(async (request, response) => {
    request.resume();
    count++;
    const content = count % 2 ? count === 1 ? 'draft' : 'report: 100' : JSON.stringify({
      status: count === 2 ? 'blocked' : 'complete', reason: count === 2 ? 'need totals' : 'verified',
      checks: [{ criterion: 'totals', met: count === 4, evidence: count === 2 ? 'missing' : '100' }],
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  const args = ['--provider', 'chat', '--model', 'test', '--base-url', endpoint, '--no-stream'];
  await assert.rejects(invoke(['goal', 'Create a report', ...args], sample.root), /GOAL_BLOCKED/);
  const id = sample.store.sessions().find(row => row.id !== sample.session.id)!.id;
  const status = () => invoke(['goal', 'status', '--session', id], sample.root);
  assert.match((await status()).stdout, /need totals/);
  const resumed = await invoke(['goal', 'resume', 'Total is 100', '--session', id, ...args], sample.root);
  assert.equal(resumed.stdout.trim(), 'report: 100');
  assert.match((await status()).stdout, /已完成/);
  assert.equal(count, 4);
});

test('a second CLI can pause an in-flight goal without taking over its workspace or starting a second worker', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  let notify!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const server = createServer(request => { request.resume(); notify(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  const worker = invoke(['goal', 'Review totals', '--provider', 'chat', '--model', 'test', '--base-url', endpoint, '--no-stream'], sample.root);
  const interrupted = assert.rejects(worker, /GOAL_INTERRUPTED/);
  await Promise.race([started, interrupted]);
  const id = sample.store.sessions().find(row => row.id !== sample.session.id)!.id;
  assert.match((await invoke(['goal', 'pause', '--session', id], sample.root)).stdout, /pause/);
  await interrupted;
  assert.equal(sample.store.getSession(id).goal?.status, 'paused');
  assert.equal(sample.store.runs(id).length, 1);
  await invoke(['goal', 'stop', '--session', id], sample.root);
  assert.equal(sample.store.getSession(id).goal?.status, 'stopped');
});

test('CLI budget accepts K/M ranges and reports output reservations without an API request', async t => {
  const f = fixture(); t.after(() => f.close());
  const budget = JSON.parse((await invoke(['budget', '16k', '1m'], f.root)).stdout);
  assert.equal(budget.minTokens, 16000); assert.equal(budget.userMaxTokens, 1000000);
  assert.equal(budget.mode, 'adaptive'); assert.ok(budget.reservedTokens >= 4096);
  assert.equal(JSON.parse((await invoke(['budget'], f.root)).stdout).userMaxTokens, 1000000);
  await invoke(['config', 'set', 'modelContextTokens', '2M'], f.root);
  await invoke(['config', 'set', 'maxContextTokens', 'null'], f.root);
  const manual = JSON.parse((await invoke(['budget'], f.root)).stdout);
  assert.equal(manual.modelWindowSource, 'configured');
  assert.equal(manual.effectiveMaxTokens, 2_000_000 - manual.reservedTokens);
  await invoke(['config', 'set', 'modelContextTokens', 'null'], f.root);
  const restored = JSON.parse((await invoke(['budget', '--model', 'test-flash'], f.root)).stdout);
  assert.equal(restored.modelWindowSource, 'default');
  assert.equal(restored.effectiveMaxTokens, 128_000 - restored.reservedTokens);
});

test('CLI honors compression settings and retires legacy tool budgets on save', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const path = join(sample.store.directory, 'config.json');
  const legacy = { phaseCheckpointTokens: 12000, inlineToolTokens: 1400, toolHistoryTokens: 4000,
    maxToolRounds: 500, repeatedFailureLimit: 3, maxOutputTokens: 16000, maxContextTokens: 100000, modelContextTokens: null };
  writeFileSync(path, JSON.stringify(legacy));
  const initial = JSON.parse((await invoke(['config'], sample.root)).stdout);
  assert.equal(initial.compressionThreshold, '80%');
  assert.equal(initial.maxOutputTokens, 16000);
  assert.ok(!('maxToolRounds' in initial));
  await assert.rejects(invoke(['config', 'set', 'maxToolRounds', '5'], sample.root), /INVALID_CONFIG/);
  await invoke(['config', 'set', 'compressionThreshold', '48k'], sample.root);
  assert.equal(JSON.parse((await invoke(['budget'], sample.root)).stdout).softLimitTokens, 48_000);
  await invoke(['config', 'set', 'compressionThreshold', '65%'], sample.root);
  await invoke(['config', 'set', 'maxOutputTokens', 'null'], sample.root);
  assert.equal(JSON.parse((await invoke(['budget'], sample.root)).stdout).softLimitTokens, 65_000);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(saved.maxOutputTokens, null);
  assert.equal(saved.compressionThreshold, '65%');
  for (const key of ['maxToolRounds', 'inlineToolTokens', 'toolHistoryTokens', 'repeatedFailureLimit', 'phaseCheckpointTokens']) assert.ok(!(key in saved));
});

test('CLI keeps existing project sessions and opens the independent user store by scope', async t => {
  const f = fixture(); t.after(() => f.close());
  const user = new Store(f.root, { scope: 'user', userDirectory: join(f.root, 'test-user-data') });
  const id = user.createSession(f.provider.identity).id;
  const dataDirectory = user.directory;
  try {
    user.event(id, 'turn_item', { kind: 'user', text: 'user-only transcript' });
    assert.throws(() => user.getSession(f.session.id), /Unknown session/);
  } finally { user.close(); }

  const sessionIds = async (...args: string[]) => JSON.parse((await invoke(['sessions', ...args], f.root)).stdout)
    .map((session: { id: string }) => session.id);
  assert.deepEqual(await sessionIds(), [f.session.id]);
  assert.deepEqual(await sessionIds('--scope', 'user'), [id]);
  await assert.rejects(invoke(['inspect', '--session', id, '--scope', 'project'], f.root), /SESSION_NOT_FOUND/);
  const exportPath = (await invoke(['export', '--session', id, '--scope', 'user'], f.root)).stdout.trim();
  assert.equal(dirname(exportPath), join(dataDirectory, 'exports'));
  assert.match(readFileSync(exportPath, 'utf8'), /user-only transcript/);

  await invoke(['config', 'set', 'storageScope', 'user', '--scope', 'user'], f.root);
  assert.deepEqual(await sessionIds(), [id]);
  assert.deepEqual(await sessionIds('--scope', 'project'), [f.session.id]);
});

test('CLI runs Chat API tools and waits for background work before returning', async t => {
  const f = fixture(); t.after(() => f.close());
  writeFileSync(join(f.store.directory, 'config.json'), JSON.stringify({ allowCommands: false, backgroundTimeoutMs: 5000 }));
  let count = 0;
  const server = createServer(async (req, res) => {
    const buffers: Buffer[] = [];
    for await (const data of req) buffers.push(Buffer.from(data));
    const body = JSON.parse(Buffer.concat(buffers).toString());
    count++;
    const message = count === 1
      ? { role: 'assistant', content: null, tool_calls: [
        { id: 'cli-call', type: 'function', function: { name: 'file_create', arguments: '{"path":"cli.txt","content":"hello"}' } },
        { id: 'cli-job', type: 'function', function: { name: 'background_start', arguments: JSON.stringify({ executable: process.execPath, cwd: '.',
          args: ['-e', 'setTimeout(() => { require("node:fs").writeFileSync("background.txt", "done"); console.log("log saved"); }, 500)'], timeout_ms: null }) } },
      ] }
      : { role: 'assistant', content: 'CLI completed' };
    if (count === 2) assert.equal(body.messages.at(-1).tool_call_id, 'cli-job');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: `chat-${count}`, object: 'chat.completion', choices: [{ index: 0, finish_reason: count === 1 ? 'tool_calls' : 'stop', message }], usage: { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220 } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const task = 'create cli.txt and use background_start for the check';
  const result = await invoke(['exec', task, '--permission-mode', 'full-access', '--provider', 'chat', '--model', 'test', '--base-url', url, '--no-stream'], f.root);
  assert.equal(f.harness.workspace.read('cli.txt').text, 'hello');
  assert.equal(f.harness.workspace.read('background.txt').text, 'done');
  assert.match(result.stdout, /CLI completed/);
  assert.equal(count, 2);
  const session = /session_[A-Za-z0-9_-]+/.exec(result.stderr)?.[0];
  assert.ok(session);
  const inspection = JSON.parse((await invoke(['inspect', '--session', session], f.root)).stdout);
  assert.equal(inspection.instructions[0].text, task);
  assert.equal(inspection.metrics.length, 2);
  assert.ok(inspection.metrics.every((m: { reported: boolean }) => m.reported));
  const stats = JSON.parse((await invoke(['stats', '--session', session], f.root)).stdout);
  assert.equal(stats.requests, 2);
  assert.equal(stats.inputTokens, 400);
  assert.equal(stats.usageComplete, true);
  const jobs = JSON.parse((await invoke(['jobs', '--session', session], f.root)).stdout);
  assert.equal(jobs[0].status, 'completed');
  assert.equal(jobs[0].timeoutMs, 5000);
  assert.match(JSON.parse((await invoke(['jobs', jobs[0].id], f.root)).stdout).stdout.text, /log saved/);
});

test('CLI reloads the selected interface key and keeps it scoped to its endpoint', async t => {
  const f = fixture(); t.after(() => f.close());
  const received: { auth: string | undefined; url: string | undefined; model: string }[] = [];
  const server = createServer(async (req, res) => {
    const buffers: Buffer[] = [];
    for await (const data of req) buffers.push(Buffer.from(data));
    const { model } = JSON.parse(Buffer.concat(buffers).toString());
    received.push({ auth: req.headers.authorization, url: req.url, model });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ready' } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved = { provider: 'chat' as const, baseURL: `${address}/saved/v1`, model: 'test-managed' };
  const keyA = 'fixture-first-secret';
  const keyB = 'fixture-second-secret';
  writeFileSync(join(f.store.directory, 'config.json'), JSON.stringify({ stream: false, provider: 'chat', model: 'test-legacy' }));
  const interfaces = new ModelInterfaces(f.store.directory);
  interfaces.save({ ...saved, name: '接口 A', baseURL: `${saved.baseURL}//`, apiKey: keyA }, null, true);
  interfaces.save({ ...saved, name: '接口 B', apiKey: keyB }, null, true);
  const doctor = await invoke(['doctor'], f.root);
  assert.equal(JSON.parse(doctor.stdout).credentialConfigured, true);
  assert.equal(JSON.parse(doctor.stdout).modelInterface, '接口 B');
  assert.ok(!doctor.stdout.includes(keyB));
  const configuration = await invoke(['config'], f.root);
  assert.ok(!configuration.stdout.includes(keyB));
  await invoke(['run', 'verify selected endpoint'], f.root);
  const first = interfaces.list()[0]!;
  interfaces.select(first.id);
  await invoke(['run', 'verify alternate credential'], f.root);
  await invoke(['run', 'verify temporary endpoint', '--base-url', `${address}/other/v1`], f.root);
  assert.deepEqual(received, [
    { url: '/saved/v1/chat/completions', auth: `Bearer ${keyB}`, model: 'test-managed' },
    { url: '/saved/v1/chat/completions', auth: `Bearer ${keyA}`, model: 'test-managed' },
    { url: '/other/v1/chat/completions', auth: 'Bearer local-no-key', model: 'test-legacy' },
  ]);
  interfaces.save({ ...saved, name: first.name, baseURL: `${address}/other/v1` }, first.id, false);
  assert.equal(new ModelInterfaces(f.store.directory).authentication({ ...saved, baseURL: `${address}/other/v1` })?.apiKey, null);
});

test('CLI discovers user credentials for the configured endpoint', async t => {
  const f = fixture(); t.after(() => f.close());
  const user = join(f.root, 'test-user-data');
  mkdirSync(user);
  const baseURL = 'https://api.example.test/v1';
  writeFileSync(join(user, 'config.json'), JSON.stringify({ baseURL, model: 'user-model', provider: 'chat' }));
  const key = 'fixture-profile-key';
  writeFileSync(join(user, 'credentials.env'), `OPENAI_BASE_URL=${baseURL}\nOPENAI_API_KEY=${key}\n`);
  const { stdout } = await invoke(['doctor'], f.root);
  const configured = JSON.parse(stdout);
  assert.equal(configured.credentialConfigured, true);
  assert.equal(configured.model, 'user-model');
  assert.ok(!stdout.includes(key));
  const changed = await invoke(['doctor', '--base-url', 'https://other.example.test/v1'], f.root);
  assert.equal(JSON.parse(changed.stdout).credentialConfigured, false);
});

test('streaming CLI reports visible turn speed on stderr and persists it for stats', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta: object, finish_reason: string | null = null) => response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    send({ role: 'assistant', reasoning_content: 'not a visible token' });
    setTimeout(() => send({ content: '你好' }), 80);
    setTimeout(() => {
      send({ content: '世界' });
      send({}, 'stop');
      response.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 1 } } }) + '\n\n');
      response.end('data: [DONE]\n\n');
    }, 180);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  const result = await invoke(['exec', 'say hello', '--lang', 'en', '--provider', 'chat', '--model', 'test', '--base-url', endpoint], sample.root);
  assert.equal(result.stdout.trim(), '你好世界');
  assert.match(result.stderr, /\[Turn\] TTFS \d+ ms · TPS [\d.]+ tok\/s · \[Average\] TTFS/);
  const session = /session_[A-Za-z0-9_-]+/.exec(result.stderr)?.[0];
  assert.ok(session);
  const stats = JSON.parse((await invoke(['stats', '--session', session], sample.root)).stdout);
  assert.equal(stats.turns.length, 1);
  assert.ok(stats.latestRun.ttfsMs >= 60);
  assert.ok(stats.meanTps > 0 && Number.isFinite(stats.meanTps));
  assert.equal(stats.meanTps, stats.latestRun.tps);
  assert.equal(stats.meanTtfsMs, stats.latestRun.ttfsMs);
});
