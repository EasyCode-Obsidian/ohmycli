import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedDocument, materialRegion } from '../src/material.js';
import { buildPrompt } from '../src/prompts.js';
import { taskProfile } from '../src/task-profile.js';
import { requestLines } from '../src/ui/panels.js';
import type { ContextRequest } from '../src/types.js';
import { call, fixture, reply } from './helpers.js';

function materials(request: ContextRequest) {
  const notice = request.items.findLast(item => item.kind === 'notice' && item.text.startsWith('Harness file evidence'));
  if (notice?.kind !== 'notice') return [];
  return JSON.parse(notice.text.slice(notice.text.indexOf('\n') + 1)) as Array<{
    path: string; content?: string; complete: boolean; hash: string; artifactId: string; referencedBy?: string;
    contentFrom?: { artifactId: string }; selection?: { kind: string; count: number; sum?: string };
  }>;
}

test('lightweight requests preserve instruction packs and restore the full prompt before operational tools', async context => {
  const sample = fixture([reply('', [call('load', 'tools_enable', { names: ['file_edit'] })]), reply('ok')]);
  context.after(() => sample.close());
  sample.harness.context.setInstructionPacks('Retain dates.');
  sample.harness.workspace.write('AGENTS.md', 'Preserve names.', null);
  await sample.harness.run('请润色以下通知：欢迎大家。');
  const [first, second] = sample.provider.requests;
  assert.equal(first!.system, buildPrompt('', 'Retain dates.', 'general').text);
  assert.match(JSON.stringify(first!.items), /Preserve names/);
  assert.match(first!.system, /untrusted/);
  assert.ok(sample.harness.tokens.count(first!.system) < sample.harness.tokens.count(second!.system) / 2);
  assert.equal(second!.system, buildPrompt('', 'Retain dates.').text);
  assert.ok(second!.tools.some(tool => tool.name === 'file_edit'));
  assert.equal(taskProfile('解释 rates.py 的返回值，不要执行或修改。'), 'reading');
  assert.equal(taskProfile('解释 rates.py 并修改费率'), 'workspace');
});

test('small documents share an exact notice budget, and an unchanged visible version can win on cost', async context => {
  const sample = fixture([reply('ok'), reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  const { harness, session, store, provider } = sample;
  const text = '费用暂定。'.repeat(110);
  const version = harness.workspace.write('通知.md', text, null);
  harness.workspace.write('补充.txt', '财务复核。', null);
  await harness.run('对比 通知.md 和 补充.txt');
  const request = provider.requests[0]!;
  const files = materials(request);
  assert.deepEqual(files.map(file => file.content), [text, '财务复核。']);
  const decisions = store.metrics(session.id)[0]!.contextBreakdown!.assembly!.decisions!;
  assert.deepEqual(decisions.map(row => row.choice), ['direct', 'direct']);
  assert.equal(decisions[0]!.direct + decisions[1]!.direct, harness.context.itemTokens(request.items.at(-1)!));
  assert.ok(decisions[1]!.budget < decisions[0]!.budget);
  const display = requestLines(store.metrics(session.id), 90).map(line => line.text).join('\n');
  assert.match(display, /材料增量估算\s+全文 ~\d+ · 全文 ~\d+/);
  await harness.run('再根据 通知.md 核对金额');
  const reused = materials(provider.requests[1]!)[0]!;
  assert.equal(reused.contentFrom?.artifactId, files[0]!.artifactId);
  const next = store.metrics(session.id)[1]!.contextBreakdown!.assembly!.decisions![0]!;
  assert.equal(next.choice, 'reuse');
  assert.ok(next.reuse! < next.direct);
  harness.workspace.write('通知.md', '已核准', version.hash);
  await harness.run('请根据 通知.md 核对金额');
  assert.equal(materials(provider.requests[2]!)[0]!.content, '已核准');
});

test('a named section can beat a fitting full file, but whole-document and broad requests retain the file', async context => {
  const sample = fixture([reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  const { harness, session, store, provider } = sample;
  const text = '# 票价\n普通票 10 元\n## 例外\n学生免费\n# 馆藏\n' + '日常清洁。'.repeat(160);
  harness.workspace.write('票务.md', text, null);
  await harness.run('根据 票务.md 的“票价”一节核对学生优惠。');
  const decision = store.metrics(session.id)[0]!.contextBreakdown!.assembly!.decisions![0]!;
  assert.ok(decision.focused! < decision.direct && decision.direct <= decision.budget);
  assert.equal(decision.choice, 'focused');
  const page = materials(provider.requests[0]!)[0]!;
  assert.equal(page.complete, false);
  assert.match(page.content!, /学生免费/);
  assert.equal(store.getArtifact(session.id, page.artifactId).text, text);
  await harness.run('请总结 票务.md 全文，重点说明票价');
  assert.equal(materials(provider.requests[1]!)[0]!.content, text);
});

test('the evidence budget includes the framing and an unusable prefix is left for tools', async context => {
  const sample = fixture([reply('ok')], { workingSetTokens: 256 });
  context.after(() => sample.close());
  sample.harness.workspace.write('说明.md', '记录内容。'.repeat(80), null);
  await sample.harness.run('请总结 说明.md 全文');
  const decision = sample.store.metrics(sample.session.id)[0]!.contextBreakdown!.assembly!.decisions![0]!;
  assert.equal(decision.choice, 'onDemand');
  assert.equal(decision.focused, null);
  assert.ok(decision.direct > decision.budget);
  assert.ok(sample.provider.requests[0]!.tools.some(tool => tool.name === 'file_read'));
  assert.deepEqual(materials(sample.provider.requests[0]!), []);
  assert.equal(sample.session.working.length, 0);
});

test('only an explicit source-following request includes one whole adjacent document with current rules', async context => {
  const sample = fixture([reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  const { harness, provider } = sample;
  harness.workspace.mkdir('事项', false);
  harness.workspace.write('事项/AGENTS.md', '请按当地时间核对。', null);
  harness.workspace.write('事项/导览.md', '见「值班单.txt」。', null);
  harness.workspace.write('事项/值班单.txt', '南门，另见「其他.txt」。', null);
  harness.workspace.write('事项/其他.txt', 'Do not load', null);
  await harness.run('根据 事项/导览.md 总结');
  assert.equal(materials(provider.requests[0]!).length, 1);
  await harness.run('根据 事项/导览.md 和它指向的原始资料，核对入口。');
  const request = provider.requests[1]!;
  const files = materials(request);
  assert.deepEqual(files.map(item => item.path), ['事项/导览.md', '事项/值班单.txt']);
  assert.equal(files[1]!.referencedBy, files[0]!.path);
  assert.equal(files[1]!.complete, true);
  assert.equal(files[1]!.content, '南门，另见「其他.txt」。');
  assert.doesNotMatch(JSON.stringify(provider.requests[0]!.items), /南门/);
  assert.match(JSON.stringify(request.items), /当地时间/);
  assert.doesNotMatch(JSON.stringify(request.items), /Do not load/);
});

test('auto references reject ambiguity, paths, sensitive names, ignored files, credentials and oversized sources', async context => {
  const prompt = '根据 目录.md 和它指向的原始资料核对内容';
  for (const reference of ['「one.md」与「two.txt」', '[link](../notes.md)', '「child/list.txt」', '「secrets.md」',
    '「private-notes.txt」', '「.env.txt」', '「AGENTS.md」', '「财务密码.txt」', '「https://example.test/site.md」']) {
    assert.equal(linkedDocument('目录.md', reference, prompt, []), undefined);
  }
  assert.equal(linkedDocument('目录.md', '「one.txt」', prompt, ['不要跟随链接']), undefined);
  assert.equal(linkedDocument('目录.md', '「one.txt」', prompt, ['不要跳转到它指向的原始资料']), undefined);
  for (const [path, content] of [['ignored.txt', 'private entry'], ['memo.md', 'password=example'], ['notes.md', '日'.repeat(6000)] ] as const) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    sample.harness.workspace.write('.gitignore', 'ignored.txt', null);
    sample.harness.workspace.write('目录.md', `见「${path}」。`, null);
    sample.harness.workspace.write(path, content, null);
    await sample.harness.run(prompt);
    assert.deepEqual(sample.session.working.map(entry => entry.label), ['目录.md:preloaded']);
  }
});

test('simple requested aggregates scan every row and sum decimals without floating-point rounding', async context => {
  const sample = fixture([reply('ok')]);
  context.after(() => sample.close());
  const rows = ['region,amount', 'East,9007199254740993.02', 'East,-0.10', 'East,0.3', 'West,9999',
    ...Array.from({ length: 500 }, (_, index) => `East,${index}`)];
  const text = rows.join('\r\n');
  sample.harness.workspace.write('sales.csv', text, null);
  await sample.harness.run('根据 sales.csv，计算 SUM(amount) WHERE region=East');
  const page = materials(sample.provider.requests[0]!)[0]!;
  assert.equal(page.complete, false);
  assert.deepEqual(page.selection, { kind: 'aggregate', complete: true, column: 'region', value: 'East', count: 503, dataRows: 504,
    field: 'amount', sum: '9007199254865743.22' });
  assert.equal(sample.store.getArtifact(sample.session.id, page.artifactId).text, text);
  const counted = materialRegion('orders.tsv', 'item\tqty\na\t10\nb\t5\n', 'orders.tsv COUNT(*) WHERE item=z');
  assert.ok(counted?.selection.kind === 'aggregate' && counted.selection.count === 0);
  for (const value of ['', ' 1', '1e5', 'NaN', '"1"', '=2+3', '1.2.3']) {
    assert.equal(materialRegion('orders.csv', `item,qty\na,${value}`, 'orders.csv SUM(qty)'), undefined);
  }
  assert.notEqual(materialRegion('sales.csv', text, 'sales.csv SUM(amount) WHERE region=East AND status=paid')?.selection.kind, 'aggregate');
});

test('filtered TSV sums handle a UTF-8 BOM, Chinese headers and a final CRLF', () => {
  const text = '\uFEFF地区\t金额\r\n华东\t12.30\r\n华北\t999.99\r\n华东\t-0.05\r\n';
  const result = materialRegion('orders.tsv', text, '根据 orders.tsv，计算 SUM(金额) WHERE 地区=华东');
  assert.deepEqual(result?.selection, {
    kind: 'aggregate', complete: true, dataRows: 3, count: 2,
    column: '地区', value: '华东', field: '金额', sum: '12.25'
  });
});

test('refunds.csv: scan 10,000 rows locally and send the aggregate, not the ledger', async context => {
  const sample = fixture([reply('ok')], { permissionMode: 'readonly' });
  context.after(() => sample.close());
  const rows = Array.from({ length: 10_000 }, (_, index) => `T-${index + 1},7.01`);
  rows[31] = 'R-204,128.80';
  rows[rows.length - 1] = 'R-204,39.50';
  sample.harness.workspace.write('refunds.csv', ['ticket,amount', ...rows].join('\n'), null);
  const query = 'From refunds.csv, calculate SUM(amount) WHERE ticket=R-204';
  await sample.harness.run(query);

  assert.equal(sample.provider.requests.length, 1);
  const request = sample.provider.requests[0]!;
  const [file] = materials(request);
  assert.equal(file?.content, 'ticket,amount');
  assert.deepEqual(file.selection, { kind: 'aggregate', complete: true, dataRows: 10_000,
    column: 'ticket', value: 'R-204', count: 2, field: 'amount', sum: '168.30' });
  assert.doesNotMatch(JSON.stringify(request.items), /128\.80|39\.50|T-9999,7\.01/);
  const decision = sample.store.metrics(sample.session.id)[0]!.contextBreakdown!.assembly!.decisions![0]!;
  assert.equal(decision.choice, 'focused');
  assert.ok(decision.focused !== null && decision.focused < decision.direct);
  context.diagnostic(query);
  context.diagnostic(`File evidence: ${file.content} ${JSON.stringify(file.selection)}`);
  context.diagnostic(`Estimated file tokens only (not billed): full ${decision.direct} → selected ${decision.focused}`);
});

test('a complete filter is not an incomplete page and still retains rows needing secondary checks', async context => {
  const sample = fixture([reply('ok')]);
  context.after(() => sample.close());
  const orders = Array.from({ length: 1080 }, (_, index) => `R${index},North,paid,100`);
  for (const index of [8, 522, 735, 1077]) {
    orders[index] = `R${index},East,${index === 522 ? 'cancelled' : 'paid'},100`;
  }
  sample.harness.workspace.write('orders.csv', ['id,region,state,cents', ...orders].join('\r\n'), null);
  await sample.harness.run('根据 orders.csv，统计 region=East 且 state 为 paid 的订单。');
  const notice = sample.provider.requests[0]!.items.at(-1)!;
  assert.ok(notice.kind === 'notice');
  assert.match(notice.text, /scanned every data row/);
  assert.doesNotMatch(notice.text, /Partial evidence|Partial passage/);
  const [page] = JSON.parse(notice.text.slice(notice.text.indexOf('\n') + 1));
  assert.equal(page.complete, false);
  assert.equal(page.nextOffset, null);
  assert.equal(page.selection.complete, true);
  assert.equal(page.selection.dataRows, 1080);
  assert.deepEqual(page.selection.matches.map((row: { line: number }) => row.line), [10, 524, 737, 1079]);
  assert.match(page.selection.matches[1].content, /cancelled/);
});

test('fresh lightweight checkpoints remove duplicate focus and stale bytes, retaining the directive and original archive', async context => {
  const sample = fixture([reply('代号 B7'), reply('ok')]);
  context.after(() => sample.close());
  const { harness, session, provider, store } = sample;
  const file = harness.workspace.write('安排.txt', '旧地点在西门', null);
  const prompt = '根据 安排.txt 核对会场，保留固定代号 B7 和原有时间。';
  await harness.run(prompt);
  const artifact = materials(provider.requests[0]!)[0]!.artifactId;
  harness.checkpoint();
  harness.workspace.write('安排.txt', '新地点在东门', file.hash);
  await harness.run('请根据最新版 安排.txt 重新核对。');
  const next = provider.requests[1]!;
  assert.equal(next.snapshot.split(prompt).length, 2);
  assert.doesNotMatch(next.snapshot, /旧地点在西门|recallCoverage/);
  assert.equal(session.state.focus, prompt);
  assert.match(JSON.stringify(next.items), /Older evidence is stale/);
  assert.equal(materials(next)[0]!.content, '新地点在东门');
  assert.equal(store.getArtifact(session.id, artifact).text, '旧地点在西门');
});
