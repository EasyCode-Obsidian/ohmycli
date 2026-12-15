import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { Extensions } from '../src/extensions.js';
import { Harness } from '../src/harness.js';
import { buildPrompt } from '../src/prompts.js';
import { chatMessages, responsesInput } from '../src/provider.js';
import { scopePaths } from '../src/scopes.js';
import { call, fixture, reply } from './helpers.js';

test('an imported project Skill keeps its files and overrides a user Skill without loading unrelated content', async t => {
  const f = fixture(); t.after(() => f.close());
  const paths = scopePaths(f.root, join(f.root, 'test-user-data'));
  const createSkill = (scope: 'user' | 'project', name: string, body: string) => {
    const directory = join(paths[scope], 'skills', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: Guide to ${name}\n---\n${body}\n`);
    return directory;
  };
  createSkill('user', 'workflow', 'user workflow');
  createSkill('user', 'review', 'inherited review');
  const source = join(f.root, 'workflow download');
  mkdirSync(join(source, 'references'), { recursive: true });
  mkdirSync(join(source, 'assets'));
  const instructions = '---\nname: workflow\ndescription: Guide to workflow\nlicense: MIT\n---\nproject workflow\n';
  writeFileSync(join(source, 'SKILL.md'), instructions);
  writeFileSync(join(source, 'references', 'guide.md'), 'project reference');
  writeFileSync(join(source, 'assets', 'data.bin'), Buffer.from([0, 1, 255]));
  writeFileSync(join(f.root, 'references'), 'workspace file with the same name as the Skill folder');
  const extensions = new Extensions(paths);
  assert.equal(await extensions.skills.importPackage('project', source), 'workflow');
  const installed = extensions.skills.packageDirectory('project', 'workflow');
  assert.equal(readFileSync(join(installed, 'SKILL.md'), 'utf8'), instructions);
  assert.deepEqual(readFileSync(join(installed, 'assets', 'data.bin')), Buffer.from([0, 1, 255]));
  await assert.rejects(extensions.skills.importPackage('project', source), /此范围已有/);
  extensions.skills.setEnabled('project', 'review', false);
  assert.equal(extensions.skills.list('user').find(item => item.name === 'review')?.enabled, true);
  assert.equal(extensions.skills.list('project').find(item => item.name === 'review')?.enabled, false);
  assert.equal(extensions.skills.read('workflow', undefined, 'user').content.includes('user workflow'), true);

  f.provider.script.push(request => {
    assert.ok(request.tools.some(tool => tool.name === 'skill_read'));
    const payload = JSON.stringify(request.items);
    assert.match(payload, /project workflow/);
    assert.doesNotMatch(payload, /user workflow|inherited review|project reference/);
    return reply('', [call('ref', 'skill_read', { name: 'workflow', path: 'references/guide.md' })]);
  }, request => {
    assert.match(JSON.stringify(request.items), /project reference/);
    return reply('已读取项目规则');
  });
  const harness = new Harness(f.store, f.config, f.provider, f.session, undefined, extensions);
  assert.equal(await harness.run('按 $workflow 检查'), '已读取项目规则');
  assert.equal(f.provider.requests.length, 2);
});

test('instruction packs compose in the model prefix and stay stable through checkpoints', async t => {
  const f = fixture(); t.after(() => f.close());
  const paths = scopePaths(f.root, join(f.root, 'test-user-data'));
  const extensions = new Extensions(paths);
  const packs = extensions.instructionPacks;
  const defaultPrefix = packs.compose();
  assert.match(defaultPrefix, /^## language-guide \(built-in\)[\s\S]*Use ELI5/);
  assert.throws(() => packs.archivePackage('user', 'language-guide'), /内置指令包/);
  assert.equal(existsSync(paths.user), false);
  packs.createPackage('user', { name: 'voice', description: 'Clear language' }, 'Use direct language.');
  packs.createPackage('user', { name: 'code-style', description: 'Personal conventions' }, 'Use personal naming.');
  packs.setEnabled('user', 'code-style', true);
  const source = join(f.root, 'team rules');
  mkdirSync(join(source, 'rules'), { recursive: true });
  writeFileSync(join(source, 'INSTRUCTIONS.md'), `---\nname: code-style\ndescription: Project conventions\ninclude:\n  - rules/names.md\n  - rules/checks.md\n  - rules/names.md\n---\n\nKeep public APIs stable.\n`);
  writeFileSync(join(source, 'rules', 'names.md'), 'Use project naming.');
  writeFileSync(join(source, 'rules', 'checks.md'), 'Verify public behavior.');
  writeFileSync(join(source, 'rules', 'notes.md'), 'UNLISTED NOTES');
  await packs.importPackage('project', source);
  assert.equal(packs.compose(), defaultPrefix);
  packs.setEnabled('user', 'voice', true);
  packs.setEnabled('project', 'code-style', true);
  const harness = new Harness(f.store, f.config, f.provider, f.session, undefined, extensions);
  const prompt = buildPrompt('', packs.compose());

  f.provider.script.push(request => {
    assert.equal(request.system, prompt.text);
    assert.match(prompt.text, /Use direct language\.[\s\S]*Keep public APIs stable\.[\s\S]*Use project naming\.[\s\S]*Verify public behavior\./);
    assert.equal(prompt.text.split('Use project naming.').length, 2);
    assert.doesNotMatch(JSON.stringify(request), /Use personal naming|UNLISTED NOTES/);
    assert.deepEqual(chatMessages(request)[0], { role: 'system', content: prompt.text });
    assert.deepEqual(responsesInput(request)[0], { role: 'developer', content: prompt.text });
    packs.saveBody('project', 'code-style', '\nKeep public APIs compatible.\n', packs.body('project', 'code-style'));
    return reply('', [call('checkpoint', 'context_checkpoint', { reason: 'Check prompt stability', handoff: 'Continue with the same directives.' })]);
  }, request => {
    assert.equal(request.system, prompt.text);
    assert.doesNotMatch(request.snapshot, /Keep public APIs stable/);
    return reply('检查完成');
  });
  assert.equal(await harness.run('按照规范检查。'), '检查完成');
  assert.equal(f.session.promptVersion, `${prompt.version}:${prompt.hash.slice(0, 12)}`);
  assert.ok(f.session.frame.epoch > 1);
  assert.equal(f.store.metrics(f.session.id)[0]?.contextBreakdown?.system, harness.tokens.count(prompt.text));

  f.provider.script.push(request => {
    assert.match(request.system, /Keep public APIs compatible\.[\s\S]*Use project naming\./);
    assert.doesNotMatch(request.system, /Keep public APIs stable/);
    return reply('新规范已生效');
  });
  assert.equal(await harness.run('按更新后的约定继续。'), '新规范已生效');
  packs.setEnabled('project', 'voice', false);
  packs.setEnabled('project', 'code-style', false);
  packs.setEnabled('project', 'language-guide', false);
  f.provider.script.push(request => {
    assert.equal(request.system, buildPrompt().text);
    return reply('已切回基础提示词');
  });
  assert.equal(await harness.run('继续检查。'), '已切回基础提示词');
  assert.equal(packs.list('user').find(pack => pack.name === 'voice')?.enabled, true);
  assert.equal(packs.list('user').find(pack => pack.name === 'language-guide')?.enabled, true);
  const reopened = new Extensions(paths).instructionPacks;
  assert.equal(reopened.compose(), '');
  reopened.setEnabled('project', 'language-guide', undefined);
  assert.equal(reopened.compose(), defaultPrefix);
  reopened.createPackage('user', { name: 'language-guide', description: 'Custom phrasing' }, 'Use our preferred terminology.');
  reopened.setEnabled('user', 'language-guide', true);
  assert.match(reopened.compose(), /^## language-guide \(user\)\nUse our preferred terminology\.$/);
});

test('MCP connects on demand through the model tool loop and closes changed sessions', async t => {
  const f = fixture(); t.after(() => f.close());
  const paths = scopePaths(f.root, join(f.root, 'test-user-data'));
  const extensions = new Extensions(paths);
  const key = 'fixture-mcp-header-value';
  process.env.OHMYCLI_FIXTURE_MCP_TOKEN = key;
  const requests: { path: string; method: string; auth: string | undefined; session?: string }[] = [];
  const server = createServer(async (req, res) => {
    const path = req.url ?? '';
    if (req.method === 'GET') { res.writeHead(405).end(); return; }
    if (req.method === 'DELETE') {
      requests.push({ path, method: 'DELETE', auth: req.headers.authorization, session: String(req.headers['mcp-session-id']) });
      res.writeHead(204).end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path, method: message.method, auth: req.headers.authorization });
    if (path === '/slow') { if (message.id === undefined) res.writeHead(202).end(); return; }
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : message.method === 'tools/list'
        ? { tools: [{ name: 'echo', description: 'Echo a message', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: `${message.params.arguments.text} ${key}` }] };
    if (message.method === 'initialize') res.setHeader('mcp-session-id', 'fixture-session');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await extensions.close();
    delete process.env.OHMYCLI_FIXTURE_MCP_TOKEN;
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await extensions.mcp.add('user', 'echo', { url: `${url}/user` });
  await extensions.mcp.add('project', 'echo', { url: `${url}/project`, headers: { Authorization: 'Bearer ${OHMYCLI_FIXTURE_MCP_TOKEN}' } });
  assert.equal(extensions.mcp.list()[0]?.scope, 'project');

  f.provider.script.push(request => {
    assert.equal(requests.length, 0);
    assert.ok(request.tools.some(tool => tool.name === 'mcp_tools'));
    assert.ok(!request.tools.some(tool => tool.name === 'mcp_call'));
    return reply('', [call('list', 'mcp_tools', { server: 'echo', tool: 'echo' })]);
  }, request => {
    assert.ok(request.tools.some(tool => tool.name === 'mcp_call'));
    assert.match(JSON.stringify(request.items), /inputSchema/);
    return reply('', [call('echo', 'mcp_call', { server: 'echo', tool: 'echo', arguments: JSON.stringify({ text: 'local MCP response' }) })]);
  }, request => {
    assert.match(JSON.stringify(request.items), /local MCP response \[redacted\]/);
    assert.ok(!JSON.stringify(request).includes(key));
    return reply('MCP completed');
  });
  const harness = new Harness(f.store, f.config, f.provider, f.session, undefined, extensions);
  assert.equal(await harness.run('Use the echo MCP tool'), 'MCP completed');
  assert.ok(requests.every(request => request.path === '/project' && request.auth === `Bearer ${key}`));

  await extensions.mcp.add('project', 'slow', { url: `${url}/slow`, timeoutMs: 100 });
  await assert.rejects(extensions.mcp.listTools('slow', undefined, undefined), /MCP|timed out/);
  await extensions.mcp.listTools('echo', undefined, undefined, undefined, 'project');
  assert.equal(requests.filter(request => request.path === '/project' && request.method === 'initialize').length, 1);
  assert.equal(extensions.mcp.list('project').find(entry => entry.name === 'echo')?.connected, true);
  await extensions.mcp.remove('project', 'echo');
  assert.ok(requests.some(request => request.method === 'DELETE' && request.path === '/project' && request.session === 'fixture-session'));
  await extensions.mcp.setEnabled('project', 'echo', false);
  assert.equal(extensions.mcp.list('user')[0]?.enabled, true);
  await assert.rejects(extensions.mcp.listTools('echo', undefined, undefined), /没有启用的 MCP 服务/);
});
