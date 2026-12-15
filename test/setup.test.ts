import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { json } from 'node:stream/consumers';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers.js';
import { ModelInterfaces } from '../src/model-interfaces.js';
import { discoverModels } from '../src/model-discovery.js';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const key = 'offline-separate-test-key';
const url = 'http://127.0.0.1:53219/v1';
const initial = ['chat', '工作区模型', url, key, 'model-A', 'n', 'standard', 'n', 'y'];

function invoke(root: string, args: string[], lines: string[] = [], changes: Record<string, string> = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(OHMYCLI|OPENAI|ANTHROPIC|GEMINI)_/i.test(name)));
  return new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, ['--import', 'tsx', cli, '-C', root, ...args], {
      windowsHide: true, timeout: 20_000, env: { ...env, LC_ALL: 'zh_CN.UTF-8', OHMYCLI_HOME: join(root, '.ohmycli', 'test-user'), ...changes },
    }, (error, stdout, stderr) => {
      if (error) return reject(error);
      if ((stdout + stderr).includes(key)) return reject(new Error('Credential in setup output'));
      resolve(stdout);
    });
    child.stdin?.end(lines.join('\n') + '\n');
  });
}

test('setup saves separated credentials, preserves other entries, edits and switches without inheritance across URLs', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const root = workspace.root;
  const directory = workspace.store.locations.project;
  assert.match(await invoke(root, ['setup'], initial), /已保存到/);
  const interfaces = new ModelInterfaces(directory);
  assert.equal(interfaces.active?.model, 'model-A');
  assert.equal(interfaces.credential(interfaces.active!.id).apiKey, key);
  for (const file of ['config.json', 'model-interfaces.json', 'permissions.json']) assert.doesNotMatch(readFileSync(join(directory, file), 'utf8'), /offline-separate-test-key|"apiKey"/);
  assert.match(readFileSync(join(directory, '.gitignore'), 'utf8'), /\/credentials.env/);
  const first = JSON.parse(await invoke(root, ['doctor']));
  assert.equal(first.credentialConfigured, true);
  assert.equal(first.provider, 'chat');
  assert.equal(first.permissionMode, 'standard');
  await invoke(root, ['setup'], ['add', 'claude', '乙', url, 'second-fixture', 'model-B', 'y', '256k', 'y', '75%', 'explicit', '1h', 'n', 'readonly', 'n', 'y']);
  const second = JSON.parse(await invoke(root, ['config']));
  assert.equal(second.provider, 'claude');
  assert.equal(second.model, 'model-B');
  assert.equal(second.modelContextTokens, 256000);
  assert.equal(second.compressionThreshold, '75%');
  assert.equal(second.promptCacheTTL, '1h');
  assert.equal(second.promptCacheBreakpoints, 'explicit');
  assert.equal(second.permissionMode, 'readonly');
  const temporary = JSON.parse(await invoke(root, ['doctor'], [], { ANTHROPIC_BASE_URL: url + '/temporary', OHMYCLI_MODEL: 'temp-model' }));
  assert.equal(temporary.provider, 'claude');
  assert.equal(temporary.baseURL, url + '/temporary');
  assert.equal(temporary.model, 'temp-model');
  assert.equal(temporary.credentialConfigured, false);
  await invoke(root, ['setup'], ['switch', '1']);
  assert.equal(new ModelInterfaces(directory).active?.model, 'model-A');
  await invoke(root, ['setup'], ['edit', '1', '', '', url + '/other', '', '', 'n', 'standard', 'n', 'y']);
  const edited = new ModelInterfaces(directory);
  assert.equal(edited.list().length, 2);
  assert.equal(edited.active?.hasKey, false);
  assert.equal(edited.credential(edited.list()[1]!.id).apiKey, 'second-fixture');
});

test('setup cancellation and EOF leave no model or policy files, full-access requires an explicit second approval', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const { root, store } = workspace;
  const input = [...initial.slice(0, 6), 'full-access'];
  for (const lines of [[...input, 'n'], ['chat'], [...initial.slice(0, -1), 'n']]) {
    assert.match(await invoke(root, ['setup'], lines), /已退出设置/);
    for (const name of ['credentials.env', 'model-interfaces.json', 'config.json', 'permissions.json']) assert.equal(existsSync(join(store.directory, name)), false);
  }
  await invoke(root, ['setup'], [...input, 'y', 'n', 'y']);
  assert.equal(JSON.parse(await invoke(root, ['doctor'])).permissionMode, 'full-access');
  await invoke(root, ['setup'], ['permissions', 'standard', 'y']);
  assert.equal(JSON.parse(await invoke(root, ['doctor'])).permissionMode, 'standard');
});

test('setup connection test only sends a minimal request and unattended exec refuses an attempted write', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const requests: { headers: string | undefined; body: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    requests.push({ headers: request.headers.authorization, body: await json(request) as Record<string, unknown> });
    const write = requests.length === 2;
    const message = write ? { role: 'assistant', content: null, tool_calls: [{ id: 'proposal', type: 'function', function: {
      name: 'file_create', arguments: JSON.stringify({ path: 'draft.txt', content: 'draft' }) } }] } : { role: 'assistant', content: 'OK' };
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'fixture', object: 'chat.completion',
      choices: [{ index: 0, finish_reason: write ? 'tool_calls' : 'stop', message }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const output = await invoke(workspace.root, ['setup'], ['chat', '本地服务', address, key, 'local', 'n', 'standard', 'y', 'y']);
  assert.match(output, /连接成功/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.headers, `Bearer ${key}`);
  assert.doesNotMatch(JSON.stringify(requests[0]!.body), /file_read|file_create|workspace_apply/);
  await invoke(workspace.root, ['exec', '保存草稿', '--no-stream']);
  assert.match(JSON.stringify(requests.at(-1)?.body), /PERMISSION_DENIED/);
  assert.equal(existsSync(join(workspace.root, 'draft.txt')), false);
});

test('a failed setup check can be corrected before saving and never prints credentials', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: `Invalid key: ${key}` } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const result = await invoke(workspace.root, ['setup'], ['chat', '测试', address, key, 'original', 'n', 'standard', 'y', 'y',
    '', '', 'corrected-test-key', 'corrected', 'n', 'standard', 'n', 'y']);
  assert.match(result, /连接失败[\s\S]+已保存到/);
  const saved = new ModelInterfaces(workspace.store.directory);
  assert.equal(saved.list().length, 1);
  assert.equal(saved.active?.model, 'corrected');
  assert.equal(saved.credential(saved.active!.id).apiKey, 'corrected-test-key');
});

test('public config variables expand with explicit CLI over env over file and reject secret placeholders', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const path = join(workspace.store.directory, 'config.json');
  writeFileSync(path, JSON.stringify({ model: '${TEAM_MODEL}', baseURL: '${TEAM_URL}', modelContextTokens: '${TEAM_WINDOW}', compressionThreshold: '70%' }));
  const env = { TEAM_MODEL: 'from-file', TEAM_URL: url, TEAM_WINDOW: '256k' };
  const file = JSON.parse(await invoke(workspace.root, ['config'], [], env));
  assert.equal(file.model, 'from-file');
  assert.equal(file.baseURL, url);
  assert.equal(file.modelContextTokens, 256000);
  const overridden = JSON.parse(await invoke(workspace.root, ['config', '--model', 'flag'], [], { ...env, OHMYCLI_MODEL: 'env',
    OHMYCLI_BASE_URL: url + '/env', OHMYCLI_CONTEXT_WINDOW: '128k', OHMYCLI_COMPRESSION_THRESHOLD: '81%', OHMYCLI_PERMISSION_MODE: 'readonly' }));
  assert.equal(overridden.model, 'flag');
  assert.equal(overridden.baseURL, url + '/env');
  assert.equal(overridden.modelContextTokens, 128000);
  assert.equal(overridden.compressionThreshold, '81%');
  assert.equal(overridden.permissionMode, 'readonly');
  const protocol = JSON.parse(await invoke(workspace.root, ['config', '--provider', 'claude'], [], { ...env, ANTHROPIC_BASE_URL: url + '/claude' }));
  assert.equal(protocol.provider, 'claude');
  assert.equal(protocol.apiKeyEnv, 'ANTHROPIC_API_KEY');
  assert.equal(protocol.baseURL, url + '/claude');
  const explicit = JSON.parse(await invoke(workspace.root, ['config', '--provider', 'claude', '--base-url', url + '/flag'], [], { ...env, OHMYCLI_BASE_URL: url + '/env' }));
  assert.equal(explicit.baseURL, url + '/flag');
  writeFileSync(path, JSON.stringify({ model: '${TEAM_SECRET}' }));
  await assert.rejects(invoke(workspace.root, ['config'], [], { TEAM_SECRET: key }), /INVALID_VARIABLE/);
});

test('legacy inline credentials migrate on save without exposing a key to a changed endpoint', context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const directory = workspace.store.directory;
  const path = join(directory, 'model-interfaces.json');
  const id = randomUUID();
  const entry = { id, name: '旧配置', provider: 'chat', baseURL: url, model: 'model-A', apiKey: key };
  writeFileSync(path, JSON.stringify({ interfaces: [entry], active: id }));
  const interfaces = new ModelInterfaces(directory);
  assert.equal(interfaces.credential(id).apiKey, key);
  interfaces.select(id);
  const metadata = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(metadata.interfaces[0].apiKey, undefined);
  assert.equal(new ModelInterfaces(directory).credential(id).apiKey, key);
  metadata.interfaces[0].baseURL = url + '/changed';
  writeFileSync(path, JSON.stringify(metadata));
  assert.equal(new ModelInterfaces(directory).credential(id).apiKey, null);
});

test('setup browses /models without generation, filters unsafe IDs and keeps keys bound to the selected URL', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const requests: [string | undefined, string | undefined, string | undefined][] = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url, request.headers.authorization]);
    if (request.url === '/broken/v1/models') {
      response.writeHead(401).end(JSON.stringify({ error: key }));
      return;
    }
    response.end(JSON.stringify({ data: [null, { id: 'alpha' }, { id: key }, { id: 'alpha' }, { id: 'bad\nline' }, { id: 'beta' }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const saved = () => new ModelInterfaces(workspace.store.directory).active!;
  const finish = ['n', 'standard', 'n', 'y'];
  const first = await invoke(workspace.root, ['setup', '--lang', 'en'], ['chat', 'endpoint', origin + '/api/v1/', key, '/models', '2', ...finish]);
  assert.match(first, /Workspace setup[\s\S]+1\. alpha[\s\S]+2\. beta[\s\S]+Enter model ID manually/);
  assert.doesNotMatch(first, /bad|[\p{Script=Han}]/u);
  assert.equal(saved().model, 'beta');
  await invoke(workspace.root, ['setup'], ['edit', '1', '', '', '', '', '/models', '/manual', 'not-listed', ...finish]);
  assert.equal(saved().model, 'not-listed');
  assert.equal(saved().hasKey, true);
  const fallback = await invoke(workspace.root, ['setup'], ['edit', '1', '', '', origin + '/broken/v1', '', '/models', 'custom', ...finish]);
  assert.match(fallback, /无法获取模型列表/);
  assert.equal(saved().model, 'custom');
  assert.equal(saved().hasKey, false);
  assert.deepEqual(requests, [['GET', '/api/v1/models', 'Bearer ' + key], ['GET', '/api/v1/models', 'Bearer ' + key], ['GET', '/broken/v1/models', undefined]]);
});

test('discovery uses native headers, follows model pages, rejects redirects and respects timeouts', async context => {
  const requests: { url?: string | undefined; auth: unknown[] }[] = [];
  const server = createServer((request, response) => {
    const headers = request.headers;
    requests.push({ url: request.url, auth: [headers.authorization, headers['x-api-key'], headers['x-goog-api-key'], headers['anthropic-version']] });
    if (request.url === '/wait/models') return;
    if (request.url === '/redirect/models') return response.writeHead(302, { Location: '/new/models' }).end();
    if (request.url?.startsWith('/gemini')) {
      const next = request.url.includes('pageToken=second');
      return response.end(JSON.stringify({ models: [{ name: next ? 'models/blue' : 'models/green' }], nextPageToken: next ? undefined : 'second' }));
    }
    const last = request.url?.includes('after_id=alpha');
    response.end(JSON.stringify({ data: [{ id: last ? 'beta' : 'alpha' }], has_more: !last, last_id: 'alpha' }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const config = { baseURL: origin + '/claude/v1', provider: 'claude' as const, requestTimeoutMs: 2000 };
  assert.deepEqual(await discoverModels(config, key), ['alpha', 'beta']);
  assert.deepEqual(requests[0]?.auth, [undefined, key, undefined, '2023-06-01']);
  assert.deepEqual(await discoverModels({ ...config, baseURL: origin + '/gemini', provider: 'gemini' }, key), ['green', 'blue']);
  assert.deepEqual(requests[2]?.auth, [undefined, undefined, key, undefined]);
  await assert.rejects(discoverModels({ ...config, baseURL: origin + '/redirect' }, key));
  await assert.rejects(discoverModels({ ...config, baseURL: origin + '/wait', requestTimeoutMs: 60 }, null), { name: 'TimeoutError' });
  assert.ok(!requests.some(request => request.url === '/new/models'));
});

test('language follows the system unless overridden by workspace, environment or CLI', async context => {
  const workspace = fixture();
  context.after(() => workspace.close());
  const check = async (args: string[] = [], env: Record<string, string> = {}) => JSON.parse(await invoke(workspace.root, ['doctor', ...args], [], env));
  const auto = await check([], { LC_ALL: 'zh_TW.UTF-8' });
  assert.equal(auto.language, 'auto');
  assert.equal(auto.locale, 'zh');
  assert.equal((await check([], { LC_ALL: 'de_DE.UTF-8' })).locale, 'en');
  await invoke(workspace.root, ['config', 'set', 'language', 'en']);
  assert.equal((await check()).locale, 'en');
  assert.match(await invoke(workspace.root, ['--help']), /Usage:[\s\S]*--lang auto/);
  const env = { OHMYCLI_LANGUAGE: 'zh' };
  assert.equal((await check([], env)).locale, 'zh');
  assert.equal((await check(['--lang', 'en'], env)).locale, 'en');
  await assert.rejects(check(['--lang', 'fr']), /INVALID_LANGUAGE/);
});
