import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialRegion } from '../src/material.js';
import { taskProfile } from '../src/task-profile.js';
import type { ContextRequest } from '../src/types.js';
import { call, fixture, reply } from './helpers.js';

function evidence(request: ContextRequest) {
  const item = request.items.findLast(entry => entry.kind === 'notice' && entry.text.startsWith('Harness file evidence'));
  if (!item || item.kind !== 'notice') return [];
  return JSON.parse(item.text.slice(item.text.indexOf('\n') + 1)) as { path: string; hash: string; content: string;
    selection?: { kind: string; matches: { line: number; content: string }[]; dataRows: number };
    complete: boolean; artifactId: string; startLine: number; endLine: number; offset: number }[];
}

test('dialogue loads only the capability selector; follow-ups keep its prefix and workspace tasks restore core tools', async context => {
  const sample = fixture([reply('ok'), reply('ok'), reply('ok'), reply('ok')], { allowCommands: true });
  context.after(() => sample.close());
  const { harness, session, provider } = sample;
  await harness.run('请为同事起草一段简短的感谢词');
  await harness.run('再简短点');
  const first = provider.requests[0]!;
  assert.match(first.system, /general-purpose assistant/);
  assert.deepEqual(first.tools.map(tool => tool.name), ['tools_enable']);
  assert.deepEqual(first.tools, provider.requests[1]!.tools);
  assert.ok(sample.store.metrics(session.id).at(-1)?.cache?.appendOnly);
  harness.checkpoint('new phase');
  await harness.run('根据 notes.txt 整理重点');
  const readTools = provider.requests[2]!.tools.map(tool => tool.name);
  assert.deepEqual(readTools, ['tools_enable', 'file_read', 'file_search', 'artifact_read']);
  await harness.run('修复 main.ts，运行测试');
  const expanded = provider.requests[3]!.tools.map(tool => tool.name);
  assert.deepEqual(expanded.slice(0, readTools.length), readTools);
  assert.ok(expanded.includes('command_run') && expanded.includes('workspace_apply'));
  assert.equal(new Set(expanded).size, expanded.length);
});

test('a deliverable immediately after a greeting gets workspace tools on its first request', async context => {
  const sample = fixture([reply('你好'), request => {
    assert.ok(request.tools.some(tool => tool.name === 'workspace_apply'));
    assert.ok(request.tools.some(tool => tool.name === 'file_create'));
    assert.ok(request.tools.some(tool => tool.name === 'file_read'));
    assert.match(request.system, /create and verify the file/);
    return reply('', [call('draw', 'workspace_apply', { files: [{ path: 'ride.html', content: '<svg></svg>', expected_hash: null, edits: null }], checks: null })]);
  }, reply('已创建 ride.html')]);
  context.after(() => sample.close());
  await sample.harness.run('你好');
  assert.deepEqual(sample.provider.requests[0]!.tools.map(tool => tool.name), ['tools_enable']);
  await sample.harness.run('使用svg绘制鹅鹅骑行内嵌到html中');
  assert.ok(sample.harness.workspace.fileHash('ride.html'));
  assert.equal(sample.provider.requests.length, 3);
});

test('artifact requests override a lightweight profile without turning explanations into file edits', () => {
  for (const request of ['写一个HTML页面', '根据 notes.txt 制作演示文稿', '帮我生成一份 Excel 工作簿', 'Build a landing page', 'Write an SVG', '看一下当前项目']) {
    assert.equal(taskProfile(request, 'dialogue'), 'workspace', request);
    assert.equal(taskProfile(request, 'reading'), 'workspace', request);
  }
  for (const request of ['如何使用 SVG 绘制网页？', '写一个HTML页面，只贴代码', '用 SVG 画一只鹅，不要创建文件', 'How do I create an SVG?', 'Write an HTML page, code only', '写一份网站文案', 'Write a bio for my website']) {
    assert.equal(taskProfile(request, 'dialogue'), 'dialogue', request);
  }
});

test('a lightweight request can enable a hidden core read but never a disabled command', async context => {
  const sample = fixture([reply('', [call('enable', 'tools_enable', { names: ['file_read'] })]), reply('ready')]);
  context.after(() => sample.close());
  await sample.harness.run('你好');
  const [before, after] = sample.provider.requests;
  const names = (request: ContextRequest) => (request.tools.find(tool => tool.name === 'tools_enable')!.parameters.properties as
    { names: { items: { enum: string[] } } }).names.items.enum;
  assert.ok(names(before!).includes('file_read'));
  assert.ok(!names(before!).includes('command_run'));
  assert.ok(!names(after!).includes('file_read'));
  assert.ok(after!.tools.some(tool => tool.name === 'file_read'));
  assert.equal((await sample.harness.tools.execute('tools_enable', { names: ['command_run'] })).ok, false);
});

test('an inline question does not read a file named like a decimal, then a code task can discover symbols', async context => {
  const sample = fixture([reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  sample.harness.workspace.write('3.14', 'not part of the question', null);
  sample.harness.workspace.write('rates.ts', 'export const dailyRate = 20;', null);
  await sample.harness.run('请问 3.14 和 3.15 哪个数大？');
  assert.deepEqual(evidence(sample.provider.requests[0]!), []);
  await sample.harness.run('Update dailyRate');
  assert.equal(evidence(sample.provider.requests[1]!)[0]?.path, 'rates.ts');
  assert.ok(sample.provider.requests[1]!.tools.some(tool => tool.name === 'workspace_apply'));
});

test('document selection keeps an entire named section, nested exceptions, exact offsets and a full archive', async context => {
  const sample = fixture([reply('ok'), reply('updated')]);
  context.after(() => sample.close());
  const { workspace } = sample.harness;
  const noise = Array.from({ length: 700 }, (_, index) => `库存编号 ${index}，已审核 🪴`).join('\r\n');
  const section = '## 春季折扣\r\n常规九折\r\n### 例外\r\n周末八折\r';
  const text = `${noise}\r\n${section}\n## 其它\r\n不适用`;
  const file = workspace.write('销售 条款.md', text, null);
  workspace.write('other.ts', 'export const memberRate = 120;', null);
  const task = '根据《销售 条款.md》解释春季折扣及其例外，用 `memberRate` 作字段名。';
  await sample.harness.run(task);
  const first = sample.provider.requests[0]!;
  const [page] = evidence(first);
  assert.ok(page);
  assert.equal(page.selection?.kind, 'passage');
  assert.deepEqual([page.content, page.startLine, page.endLine, page.complete], [section, 701, 704, false]);
  assert.equal(text.slice(page.offset, page.offset + page.content.length), section);
  assert.equal(page.hash, file.hash);
  assert.equal(sample.store.getArtifact(sample.session.id, page.artifactId).text, text);
  assert.doesNotMatch(JSON.stringify(first.items), /库存编号|other.ts|static symbol/);
  assert.equal(sample.session.working[0]?.excerptComplete, false);
  sample.harness.checkpoint();
  workspace.write('销售 条款.md', text.replace('周末八折', '周末七折'), file.hash);
  await sample.harness.run(task);
  const second = sample.provider.requests[1]!;
  assert.match(JSON.stringify(second.items), /Older evidence is stale/);
  assert.match(evidence(second)[0]!.content, /周末七折/);
  assert.notEqual(evidence(second)[0]?.hash, page.hash);
});

test('plain text passages are bounded and distant equal matches are ambiguous', () => {
  const text = ['start', 'noise', 'red', 'orange', '生效批次 QH-827', '第一条：无需登记', 'blue', 'green', 'end'].join('\n');
  const selected = materialRegion('rules.txt', text, '根据 rules.txt 查找 QH-827');
  assert.equal(selected?.startLine, 3);
  assert.equal(selected?.endLine, 8);
  assert.match(selected!.content, /第一条/);
  assert.equal(materialRegion('rules.txt', text + '\n' + text, '查找 QH-827'), undefined);
  assert.equal(materialRegion('note.md', '# 总结\nA\n# 总结\nB', '根据 note.md 查找总结'), undefined);
});

test('CSV and TSV keep the original header and all exact rows, never a whole-file reference', async context => {
  for (const delimiter of [',', '\t']) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    const path = delimiter === ',' ? '收款.csv' : '收款.tsv';
    const rows = Array.from({ length: 1300 }, (_, index) => [index, [3, 912, 1299].includes(index) ? '东南' : '东南区', index % 17].join(delimiter));
    const header = ['编号', '地区', '收入'].join(delimiter);
    const text = [header, ...rows].join('\n');
    sample.harness.workspace.write(path, text, null);
    await sample.harness.run(`根据 ${path}，合计 地区=东南 的收入。`);
    const [page] = evidence(sample.provider.requests[0]!);
    assert.ok(page);
    assert.equal(page.content, header);
    assert.equal(page.complete, false);
    assert.equal(page.selection?.kind, 'exact-rows');
    assert.equal(page.selection?.dataRows, rows.length);
    assert.deepEqual(page.selection?.matches, [3, 912, 1299].map(index => ({ line: index + 2, content: rows[index] })));
    const trace = sample.store.metrics(sample.session.id)[0]!.contextBreakdown!.assembly!;
    assert.equal(trace.strategy, 'table');
    assert.equal(trace.partial, true);
    assert.equal(sample.store.getArtifact(sample.session.id, page.artifactId).text, text);
  }
});

test('unsupported field syntax, ragged rows, ambiguous headers and excessive matches never claim a complete filter', () => {
  for (const content of ['role,role\nadmin,other', 'role,id\nadmin', 'role,id\nadmin,1\n"staff\nadmin",2',
    'role,id\nadmin,1\nadmin ,2', 'role,id\n' + 'admin,1\n'.repeat(33)]) {
    assert.equal(materialRegion('list.csv', content, '筛选 role=admin'), undefined);
  }
  assert.equal(materialRegion('list.csv', 'role,id\nadmin,1', 'role=admin id=1'), undefined);
});

test('oversized matches and scoped restrictions leave the data for tools rather than manufacturing coverage', async context => {
  const sample = fixture([reply('ok'), reply('ok')], { workingSetTokens: 256 });
  context.after(() => sample.close());
  sample.harness.workspace.write('records.csv', 'id,region,label\n1,E,' + 'customer '.repeat(1300), null);
  sample.harness.workspace.write('notes.md', 'private note', null);
  await sample.harness.run('统计 records.csv 中 region=E 的行');
  assert.equal(sample.store.metrics(sample.session.id)[0]!.contextBreakdown?.assembly?.partial, true);
  await sample.harness.run('不要预读，根据 notes.md 提取日期');
  for (const request of sample.provider.requests) {
    assert.deepEqual(evidence(request), []);
    assert.ok(request.tools.some(tool => tool.name === 'file_read'));
  }
  assert.equal(sample.session.working.length, 0);
});

test('tool projection honors explicit workspace intent and lazy-tool opt-out', async context => {
  assert.equal(taskProfile('起草通知并保存到 通知.md'), 'workspace');
  assert.equal(taskProfile('Explain the totals from sales.tsv'), 'reading');
  assert.equal(taskProfile('Write a short greeting'), 'dialogue');
  const sample = fixture([reply('ok')], { lazyTools: false });
  context.after(() => sample.close());
  await sample.harness.run('请润色以下通知');
  assert.deepEqual(sample.provider.requests[0]!.tools, sample.harness.tools.definitions());
});
