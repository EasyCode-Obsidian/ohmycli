import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, call, reply } from './helpers.js';
import { configSchema, loadConfig } from '../src/config.js';
import { AgentController } from '../src/controller.js';
import { Harness } from '../src/harness.js';
import { Approvals, textApprover } from '../src/permissions/approvals.js';
import { readPermissions, savePermissions } from '../src/permissions/policy.js';
import type { Approval, Approver } from '../src/permissions/manager.js';
import { Extensions } from '../src/extensions.js';

const command = { executable: process.execPath, args: ['--version'], cwd: '.', timeout_ms: 5000 };
const create = { path: '稿件.md', content: '第一稿' };
const withPrompt = (workspace: ReturnType<typeof fixture>, ask: Approver) => new Harness(workspace.store, workspace.config,
  workspace.provider, workspace.session, undefined, undefined, ask);

test('standard denies unattended writes and commands, readonly never prompts, full access does not override path guards', async context => {
  assert.equal(configSchema.parse({}).permissionMode, 'standard');
  const workspace = fixture([], { permissionMode: 'standard', allowCommands: true });
  context.after(() => workspace.close());
  const { config, root, harness } = workspace;
  assert.match((await harness.tools.execute('file_create', create)).full, /PERMISSION_DENIED/);
  assert.match((await harness.tools.execute('command_run', command)).full, /PERMISSION_DENIED/);
  config.permissionMode = 'readonly';
  let prompts = 0;
  const registry = withPrompt(workspace, async () => { prompts++; return 'once'; }).tools;
  assert.match((await registry.execute('file_create', create)).full, /PERMISSION_DENIED/);
  assert.equal(existsSync(join(root, create.path)), false);
  config.permissionMode = 'full-access';
  assert.equal((await registry.execute('file_create', create)).ok, true);
  assert.equal((await registry.execute('file_create', { ...create, path: '../outside.txt' })).ok, false);
  config.permissionMode = 'readonly';
  assert.equal((await registry.execute('file_read', { path: create.path, start_line: null, end_line: null, offset: null, limit: null })).ok, true);
  assert.equal(prompts, 0);
});

test('the harness requests one decision before an entire batch; once never applies to a later round', async context => {
  const workspace = fixture([reply('', [call('first', 'file_create', create), call('second', 'file_create', { ...create, path: 'second.txt' })]),
    reply('', [call('third', 'file_create', { ...create, path: 'third.txt' })]), reply('完成')], { permissionMode: 'standard' });
  context.after(() => workspace.close());
  const requests: Approval[] = [];
  const harness = withPrompt(workspace, async request => {
    requests.push(request);
    if (requests.length === 1) {
      assert.equal(existsSync(join(workspace.root, create.path)), false);
      assert.equal(request.sessionId, workspace.session.id);
      assert.match(request.operations[0]!.detail, /\+第一稿/);
      return 'once';
    }
    return 'deny';
  });
  await harness.run('保存三份草稿');
  assert.deepEqual(requests.map(request => request.operations.length), [2, 1]);
  assert.equal(readFileSync(join(workspace.root, 'second.txt'), 'utf8'), create.content);
  assert.equal(existsSync(join(workspace.root, 'third.txt')), false);
  assert.match(JSON.stringify(workspace.provider.requests[2]?.items), /PERMISSION_DENIED/);
});

test('session approvals bind file operations to a path and commands to the complete arguments', async context => {
  const workspace = fixture([], { permissionMode: 'standard', allowCommands: true });
  context.after(() => workspace.close());
  const requests: Approval[] = [];
  const harness = withPrompt(workspace, async request => { requests.push(request); return 'session'; });
  harness.workspace.write('one.txt', 'before', null);
  harness.workspace.write('two.txt', 'before', null);
  for (const [path, content] of [['one.txt', 'second'], ['one.txt', 'third'], ['two.txt', 'fourth']] as const) {
    const expected_hash = harness.workspace.read(path).hash;
    assert.ok((await harness.tools.execute('file_write', { path, content, expected_hash })).ok);
  }
  assert.equal(requests.length, 2);
  assert.match(requests[0]!.operations[0]!.detail, /-before[\s\S]*\+second/);
  for (const args of [['--version'], ['--version'], ['-v']]) assert.ok((await harness.tools.execute('command_run', { ...command, args })).ok);
  assert.equal(requests.length, 4);
  assert.equal(readPermissions(workspace.store.locations), undefined);
  assert.equal((await workspace.harness.tools.execute('command_run', command)).ok, false);
});

test('clearing approvals revokes session and workspace grants without resetting the conversation', async context => {
  const workspace = fixture([], { permissionMode: 'standard' });
  const controller = new AgentController(workspace.store, workspace.config, () => workspace.provider, workspace.session.id);
  const detach = controller.approvals.attach();
  context.after(async () => { detach(); await controller.close(); workspace.close(); });
  const harness = controller.harness();
  const write = (path: string, content: string) => harness.tools.execute('file_write', {
    path, content, expected_hash: harness.workspace.read(path).hash,
  });
  const paths = ['session', 'workspace'] as const;
  for (const choice of paths) {
    harness.workspace.write(choice, 'initial', null);
    const result = write(choice, 'approved');
    const request = controller.approvals.pending;
    assert.ok(request);
    assert.throws(() => controller.clearRememberedApprovals(), { code: 'SESSION_BUSY' });
    assert.throws(() => controller.updateSettings({ permissionMode: 'full-access' }), { code: 'SESSION_BUSY' });
    controller.approvals.decide(request, choice);
    assert.ok((await result).ok);
  }
  detach();
  for (const path of paths) assert.ok((await write(path, 'remembered')).ok);
  assert.equal(readPermissions(workspace.store.locations)?.grants.length, 1);
  controller.clearRememberedApprovals();
  assert.equal(controller.harness(), harness);
  assert.deepEqual(readPermissions(workspace.store.locations), { mode: 'standard', grants: [] });
  for (const path of paths) assert.match((await write(path, 'not approved')).full, /PERMISSION_DENIED/);
  controller.updateSettings({ permissionMode: 'full-access' });
  assert.ok((await write('session', 'allowed')).ok);
  controller.updateSettings({ permissionMode: 'readonly' });
  assert.match((await write('session', 'blocked')).full, /PERMISSION_DENIED/);
});

test('clearing approvals does not persist a temporary permission mode override', async context => {
  const workspace = fixture([], { permissionMode: 'standard' });
  savePermissions(workspace.store.locations, 'readonly');
  const controller = new AgentController(workspace.store, workspace.config, () => workspace.provider, workspace.session.id);
  context.after(async () => { await controller.close(); workspace.close(); });
  controller.clearRememberedApprovals();
  assert.equal(controller.config.permissionMode, 'standard');
  assert.equal(readPermissions(workspace.store.locations)?.mode, 'readonly');
});

test('a workspace grant survives restart but a changed policy or copied full-access setting is not trusted', async context => {
  const workspace = fixture([], { permissionMode: 'standard', allowCommands: true });
  context.after(() => workspace.close());
  const paths = workspace.store.locations;
  const config = () => loadConfig(workspace.root, {}, paths.user);
  const harness = withPrompt(workspace, async () => 'workspace');
  assert.ok((await harness.tools.execute('command_run', command)).ok);
  assert.equal(readPermissions(paths)?.grants.length, 1);
  const restarted = new Harness(workspace.store, config(), workspace.provider, workspace.store.createSession(workspace.provider.identity));
  assert.ok((await restarted.tools.execute('command_run', command)).ok);
  writeFileSync(join(paths.project, 'permissions.json'), JSON.stringify({ mode: 'full-access', grants: [] }));
  writeFileSync(join(paths.project, 'config.json'), JSON.stringify({ permissionMode: 'full-access' }));
  assert.equal(config().permissionMode, 'standard');
  assert.equal((await restarted.tools.execute('command_run', command)).ok, false);
  savePermissions(paths, 'full-access');
  assert.equal(config().permissionMode, 'full-access');
  savePermissions(paths, 'readonly');
  assert.equal(config().permissionMode, 'readonly');
  assert.equal(loadConfig(workspace.root, { permissionMode: 'standard' }, paths.user).permissionMode, 'standard');
});

test('workspace_apply expands checksRef before approval and refusal leaves the entire batch untouched', async context => {
  const workspace = fixture([], { permissionMode: 'standard', allowCommands: true });
  context.after(() => workspace.close());
  const reference = workspace.store.artifact(workspace.session.id, 'verification commands', JSON.stringify([command]));
  const requests: Approval[] = [];
  const harness = withPrompt(workspace, async request => { requests.push(request); return 'deny'; });
  const result = await harness.tools.execute('workspace_apply', { files: [{ ...create, expected_hash: null, edits: null }], checks: reference.id });
  assert.match(result.full, /PERMISSION_DENIED/);
  assert.match(requests[0]!.operations[0]!.detail, /--version[\s\S]*\+第一稿/);
  assert.equal(existsSync(join(workspace.root, create.path)), false);
});

test('MCP discovery requires approval before connecting to a configured process', async context => {
  const workspace = fixture([], { permissionMode: 'standard', allowCommands: true });
  const paths = workspace.store.locations;
  writeFileSync(join(paths.project, 'mcp.json'), JSON.stringify({ mcpServers: { docs: { command: process.execPath, args: ['--version'] } } }));
  const extensions = new Extensions(paths);
  context.after(async () => { await extensions.close(); workspace.close(); });
  const requests: Approval[] = [];
  const harness = new Harness(workspace.store, workspace.config, workspace.provider, workspace.session, undefined, extensions,
    async request => { requests.push(request); return 'deny'; });
  const result = await harness.tools.execute('mcp_tools', { server: 'docs' });
  assert.match(result.full, /PERMISSION_DENIED/);
  assert.match(requests[0]!.operations[0]!.title, /本地进程.*--version/);
});

test('interrupting approval and resuming a run never replays an unconfirmed operation', async context => {
  const workspace = fixture([reply('', [call('first', 'file_create', create)]), reply('取消')], { permissionMode: 'standard' });
  context.after(() => workspace.close());
  const aborter = new AbortController();
  const approvals = new Approvals(() => { if (approvals.pending) aborter.abort(new Error('interrupted')); });
  const detach = approvals.attach();
  const harness = withPrompt(workspace, approvals.request);
  await assert.rejects(harness.run('保存草稿', { signal: aborter.signal }), /interrupted/);
  assert.equal(approvals.pending, undefined);
  detach();
  await harness.run(null);
  assert.match(JSON.stringify(workspace.provider.requests[1]?.items), /CANCELLED_TOOL/);
  assert.equal(existsSync(join(workspace.root, create.path)), false);
});

test('non-mounted UI, closing an approval, and invalid text decisions all fail closed', async () => {
  const approvals = new Approvals(() => {});
  const request = { workspace: '.', sessionId: 's1', operations: [{ title: '操作', detail: '细节' }] };
  assert.equal(await approvals.request(request), 'deny');
  const detach = approvals.attach();
  const pending = approvals.request(request);
  detach();
  assert.equal(await pending, 'deny');
  for (const input of ['', '01', '1e0', '4']) assert.equal(await textApprover(async () => input)(request), 'deny');
  assert.equal(await textApprover(async () => '1')(request), 'once');
});
