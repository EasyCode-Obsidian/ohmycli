import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ContextRequest } from '../src/types.js';
import { call, fixture, reply } from './helpers.js';

function evidence(request: ContextRequest) {
  return request.items.flatMap(item => item.kind === 'notice' && item.text.startsWith('Harness file evidence')
    ? JSON.parse(item.text.slice(item.text.indexOf('\n') + 1)) as Array<{ path: string; relation?: string; content?: string;
      hash: string; complete: boolean; startLine: number; endLine: number; artifactId: string }> : []);
}

function project(sample: ReturnType<typeof fixture>) {
  const { workspace } = sample.harness;
  for (const folder of ['src', 'test', 'private']) workspace.mkdir(folder, true);
  workspace.write('src/AGENTS.md', 'Preserve rounding semantics.', null);
  workspace.write('src/policy.ts', 'export function basePrice() { return 82; }', null);
  workspace.write('src/cost.ts', 'import { basePrice as getPrice } from "./policy.js";\nexport function computeTotal() { return getPrice(); }', null);
  workspace.write('src/client.ts', 'import { computeTotal } from "./cost";\nexport const result = computeTotal();', null);
  workspace.write('test/cost.test.ts', 'import { computeTotal as sum } from "../src/cost.js";\nassert.equal(sum(), 82);', null);
  workspace.write('.gitignore', 'ignore.ts\n', null);
  for (const path of ['ignore.ts', 'secrets.ts', 'private/other.ts', '.hidden.ts']) workspace.write(path, 'export function computeTotal(){return "not for preload"}', null);
}

test('hybrid uses exact declarations, resolves aliased imports, callers and tests with scoped rules', async context => {
  const sample = fixture([reply('first'), reply('again'), reply('changed')]);
  context.after(() => sample.close());
  project(sample);
  await sample.harness.run('修复 computeTotal 的计算错误。');
  const first = sample.provider.requests[0]!;
  assert.deepEqual(evidence(first).map(entry => entry.relation), ['target', 'dependency', 'test', 'caller']);
  assert.ok(first.items.some(item => item.kind === 'guidance' && item.text.includes('Preserve rounding')));
  assert.ok(!JSON.stringify(first).includes('not for preload'));
  assert.ok(evidence(first).every(entry => entry.complete && entry.hash === sample.harness.workspace.fileHash(entry.path)));
  await sample.harness.run('验证 computeTotal');
  assert.equal(evidence(sample.provider.requests[1]!).length, 4);
  assert.equal(sample.store.metrics(sample.session.id).at(-1)?.cache?.appendOnly, true);
  const prior = sample.harness.workspace.read('src/policy.ts');
  sample.harness.workspace.write('src/policy.ts', prior.text.replace('82', '93'), prior.hash);
  await sample.harness.run('验证 computeTotal');
  const updated = evidence(sample.provider.requests[2]!).at(-1)!;
  assert.equal(updated.path, 'src/policy.ts');
  assert.match(updated.content!, /93/);
  assert.equal(sample.store.metrics(sample.session.id).at(-1)?.contextBreakdown?.assembly?.phase, 'verify');
});

test('ambiguous symbols defer to tools, explicit model selection then brings in its direct dependency', async context => {
  const sample = fixture([reply('', [call('pick', 'file_read', { path: 'src/cost.ts' })]), reply('done')]);
  context.after(() => sample.close());
  project(sample);
  sample.harness.workspace.write('alternate.ts', 'export function computeTotal() { return 0; }', null);
  await sample.harness.run('Fix computeTotal');
  assert.deepEqual(evidence(sample.provider.requests[0]!), []);
  const paths = evidence(sample.provider.requests[1]!).map(entry => entry.path);
  assert.ok(paths.includes('src/policy.ts'));
  assert.ok(!paths.includes('alternate.ts'));
  assert.ok(!paths.includes('src/cost.ts'));
});

test('large source includes a complete named declaration rather than a misleading prefix', async context => {
  const sample = fixture([reply('ready')]);
  context.after(() => sample.close());
  const declaration = 'export function computeTotal() {\r\n  return 18;\r\n}';
  const text = Array.from({ length: 800 }, (_, index) => `const noise${index} = ${index};`).join('\r\n') + '\r\n' + declaration;
  sample.harness.workspace.write('large.ts', text, null);
  await sample.harness.run('Fix computeTotal in large.ts');
  const page = evidence(sample.provider.requests[0]!)[0]!;
  assert.equal(page.complete, false);
  assert.equal(page.content, declaration);
  assert.deepEqual([page.startLine, page.endLine], [801, 803]);
  assert.equal(sample.store.getArtifact(sample.session.id, page.artifactId).text, text);
  assert.ok(sample.provider.requests[0]!.tools.some(tool => tool.name === 'file_read'));
});

test('classic mode, disabled preloads, restricted prompts and plain conversation avoid automatic discovery', async context => {
  for (const options of [{ contextAssembly: 'classic' as const }, { preloadFiles: false }, {}]) {
    const sample = fixture([reply('ok'), reply('done')], options);
    context.after(() => sample.close());
    project(sample);
    await sample.harness.run(Object.keys(options).length ? 'Fix computeTotal' : 'Do not scan anything. Explain computeTotal');
    await sample.harness.run('Hello again');
    assert.ok(sample.provider.requests.every(request => !evidence(request).length));
  }
});

test('repository reviews account for unread partitions and only confirm actual visible reads', async context => {
  const sample = fixture([reply('', [call('source', 'file_read', { path: 'src/cost.ts' })]), reply('partial')]);
  context.after(() => sample.close());
  project(sample);
  await sample.harness.run('审查整个项目');
  const progress = sample.provider.requests.map(request => {
    const notice = request.items.findLast(item => item.kind === 'notice' && item.text.startsWith('Harness review inventory'));
    assert.ok(notice?.kind === 'notice');
    return JSON.parse(notice.text.split('\n')[1]!);
  });
  assert.equal(progress[0].notConfirmed, progress[0].files);
  assert.equal(progress[1].notConfirmed, progress[0].files - 1);
  assert.ok(!JSON.stringify(progress).includes('private/'));
});

test('a self-contained inspection delivers exact bytes and scoped rules without walking the repository', async context => {
  const sample = fixture([reply('intro'), reply('ready')]);
  context.after(() => sample.close());
  const { workspace } = sample.harness;
  workspace.mkdir('src', true);
  workspace.write('src/AGENTS.md', 'Keep the public interface.', null);
  const text = 'export function computeTotal() { return 42; }';
  const file = workspace.write('src/small.ts', text, null);
  const walk = context.mock.method(workspace, 'walk');
  await sample.harness.run('你好');
  await sample.harness.run('解释 src/small.ts 中的 computeTotal');
  assert.equal(walk.mock.callCount(), 0);
  const request = sample.provider.requests[1]!;
  const [page] = evidence(request);
  assert.ok(page?.complete && page.hash === file.hash && page.content === text);
  assert.ok(request.items.some(item => item.kind === 'guidance' && item.text.includes('public interface')));
  assert.equal(sample.store.metrics(sample.session.id).at(-1)?.contextBreakdown?.assembly?.strategy, 'direct');
});

test('an active restriction prevents implicit discovery and literal preloads until superseded', async context => {
  const sample = fixture([reply('ok'), reply('done'), reply('ok')]);
  context.after(() => sample.close());
  project(sample);
  const walk = context.mock.method(sample.harness.workspace, 'walk');
  await sample.harness.run('不要预读 src/cost.ts');
  await sample.harness.run('Fix computeTotal. Search src/ for computeTotal');
  assert.equal(walk.mock.callCount(), 0);
  assert.ok(sample.provider.requests.every(request => !evidence(request).length));
  sample.harness.replaceInstruction(sample.session.instructions[0]!.id, '可以预读项目代码');
  await sample.harness.run('Fix computeTotal');
  assert.ok(evidence(sample.provider.requests[2]!).some(page => page.path === 'src/cost.ts'));
});

test('automatic material and its rules yield to both hard context and remaining run limits', async context => {
  for (const options of [{ maxContextTokens: 4100 }, { maxRunInputTokens: 4100 }]) {
    const sample = fixture([reply('ready')], options);
    context.after(() => sample.close());
    const { workspace } = sample.harness;
    workspace.mkdir('src', true);
    workspace.write('src/AGENTS.md', 'Required scope rules. '.repeat(2200), null);
    workspace.write('src/cost.ts', 'export function computeTotal() { return 99; }', null);
    await sample.harness.run('Fix computeTotal');
    assert.deepEqual(evidence(sample.provider.requests[0]!), []);
    assert.deepEqual(sample.session.guidance, []);
    const metric = sample.store.metrics(sample.session.id)[0]!;
    assert.ok(metric.estimatedInputTokens < 4100);
    assert.ok(metric.contextBreakdown?.assembly?.partial);
    assert.equal(metric.contextBreakdown.assembly.strategy, 'on-demand');
    assert.ok(sample.provider.requests[0]!.tools.some(tool => tool.name === 'file_read'));
  }
});

test('a failed directory walk cannot imply uniqueness but an explicit source can still supply its definition', async context => {
  const sample = fixture([reply('ask'), reply('ready')]);
  context.after(() => sample.close());
  const declaration = 'export function computeTotal() { return 15; }';
  sample.harness.workspace.write('entry.ts', Array.from({ length: 750 }, (_, index) => `const number${index} = ${index};\n`).join('') + declaration, null);
  context.mock.method(sample.harness.workspace, 'walk', () => { throw new Error('scan limit'); });
  await sample.harness.run('Fix computeTotal');
  assert.deepEqual(evidence(sample.provider.requests[0]!), []);
  await sample.harness.run('Fix computeTotal in entry.ts');
  const [page] = evidence(sample.provider.requests[1]!);
  assert.equal(page?.content, declaration);
  assert.equal(page?.complete, false);
  assert.equal(sample.store.metrics(sample.session.id).at(-1)?.contextBreakdown?.assembly?.partial, true);
});

test('an explicit importer cannot automatically preload a private dependency in hybrid mode', async context => {
  const sample = fixture([reply('ready')]);
  context.after(() => sample.close());
  const { workspace } = sample.harness;
  workspace.mkdir('private', true);
  workspace.write('.gitignore', 'ignored.js\n', null);
  workspace.write('ignored.js', 'export const other = "do not discover";', null);
  workspace.write('private/module.js', 'export const value = "do not discover";', null);
  workspace.write('cost.js', 'import { value } from "./private/module.js";\nimport { other } from "./ignored.js";\nexport const computeTotal = () => value + other;', null);
  await sample.harness.run('Fix computeTotal in cost.js');
  assert.deepEqual(evidence(sample.provider.requests[0]!).map(page => page.path), ['cost.js']);
  assert.ok(!JSON.stringify(sample.provider.requests[0]).includes('do not discover'));
});

test('small independent alternatives are offered together or not at all, never as a single guessed target', async context => {
  for (const constrained of [false, true]) {
    const sample = fixture([reply('ready')], { maxContextTokens: 5000 });
    context.after(() => sample.close());
    const { workspace } = sample.harness;
    workspace.mkdir('region', true);
    workspace.write('first.ts', 'export const sampleRate = 12;', null);
    workspace.write('region/other.ts', 'export const sampleRate = 14;', null);
    if (constrained) workspace.write('region/AGENTS.md', 'Required policy. '.repeat(2000), null);
    await sample.harness.run('Explain sampleRate');
    const request = sample.provider.requests[0]!;
    const pages = evidence(request);
    if (constrained) {
      assert.deepEqual(pages, []);
      assert.deepEqual(sample.session.working, []);
      assert.deepEqual(sample.session.guidance, []);
      assert.equal(sample.store.artifactIndex(sample.session.id, 10).length, 0);
    } else {
      assert.deepEqual(pages.map(page => page.relation), ['candidate', 'candidate']);
      assert.ok(pages.every(page => page.complete && page.content === workspace.read(page.path).text));
      assert.ok(request.items.some(item => item.kind === 'notice' && item.text.includes('do not assume a unique target')));
    }
  }
});
