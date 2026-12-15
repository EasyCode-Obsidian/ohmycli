import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelText } from '../src/evidence.js';
import { budgetBounds } from '../src/budget.js';
import { chatMessages, responsesInput } from '../src/provider.js';
import { Harness } from '../src/harness.js';
import type { ContextRequest } from '../src/types.js';
import { fixture, reply } from './helpers.js';

function files(request: ContextRequest) {
  const notice = request.items.findLast(item => item.kind === 'notice' && item.text.startsWith('Harness file evidence'));
  if (notice?.kind !== 'notice') return [];
  return JSON.parse(notice.text.slice(notice.text.indexOf('\n') + 1)) as Array<{
    path: string; hash: string; artifactId: string; content: string; complete: boolean; contentFrom?: { artifactId: string };
  }>;
}

const filler = Array.from({ length: 185 }, (_, index) => `日常检查 ${index}，确认场地无误，等待活动。`).join('\n');
const guide = `## 预约\n需提前 5 天\n## 检查记录\n${filler}\n## 最新修订\n即日起改为提前 8 天。`;
const discovery = '请从当前文件夹里的几份交接记录核对今天 YX-204 最后的取件点与取件码。';

test('compact wire preserves exact small files, local metadata, reuse and invalidation', async context => {
  const sample = fixture([reply('ok'), reply('same'), reply('new')]);
  context.after(() => sample.close());
  const { harness, store, session, provider } = sample;
  const text = '中文、标点、"引号"、\t、换行\r\n🌎 '.repeat(16);
  const initial = harness.workspace.write('通知.txt', text, null);
  await harness.run('根据 通知.txt 核对格式');
  const request = provider.requests[0]!;
  const file = files(request)[0]!;
  const notice = request.items.at(-1)!;
  assert.ok(notice.kind === 'notice');
  const wire = modelText(notice);
  assert.equal(chatMessages(request).at(-1)!.content, wire);
  assert.deepEqual(responsesInput(request).at(-1), { role: 'user', content: wire });
  assert.deepEqual(JSON.parse(wire.split('\n')[1]!), [[file.path, 'v:' + initial.hash.slice(0, 12), file.artifactId, text]]);
  assert.ok(harness.tokens.count(wire) < harness.tokens.count(notice.text));
  assert.equal(file.hash, initial.hash);
  assert.equal(store.getArtifact(session.id, file.artifactId).text, text);
  assert.equal(modelText({ kind: 'user', text: notice.text }), notice.text);
  await harness.run('再根据 通知.txt 整理重点');
  assert.equal(files(provider.requests[1]!)[0]!.contentFrom?.artifactId, file.artifactId);
  assert.match(String(chatMessages(provider.requests[1]!).at(-1)!.content), /unchangedFrom/);
  assert.equal(store.metrics(session.id)[1]!.cache?.appendOnly, true);
  harness.workspace.write('通知.txt', '替换版本', initial.hash);
  await harness.run('根据 通知.txt 核对');
  assert.equal(files(provider.requests[2]!)[0]!.content, '替换版本');
  assert.match(JSON.stringify(chatMessages(provider.requests[2]!)), /use newly checked file evidence.*Complete current files/);
});

test('numeric templates represent every full row, preserving padding, line endings and exceptions', async context => {
  const records = Array.from({ length: 70 }, (_, index) => `站点 S${String(index).padStart(3, '0')}，收到包裹 ${index + 3} 件，登记 ${index} 件。`);
  for (const separator of ['\n', '\r\n']) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    const text = records.join(separator) + (separator === '\n' ? '' : separator);
    sample.harness.workspace.write('包裹.txt', text, null);
    await sample.harness.run('请核对 包裹.txt 全文，统计数量差异，保持原文顺序。');
    const request = sample.provider.requests[0]!;
    assert.equal(files(request)[0]!.content, text);
    const wire = String(chatMessages(request).at(-1)!.content);
    const packed: string = JSON.parse(wire.split('\n')[1]!)[0][3];
    const [encoding, template, ...values] = packed.split('\n');
    assert.match(encoding!, /All 70 lines in order/);
    const restored = values.map(row => {
      const digits = row.split(' ');
      return template!.replaceAll('#', () => digits.shift()!);
    });
    assert.deepEqual(restored, records);
    assert.match(encoding!, separator === '\n' ? /\(LF, no final newline\)/ : /\(CRLF, with final newline\)/);
    assert.ok(sample.harness.tokens.count(wire) < sample.harness.tokens.count(text));
    const read = await sample.harness.tools.execute('file_read', { path: '包裹.txt' });
    assert.equal(JSON.parse(read.inline).data.content, text);
  }
  for (const [prompt, tail] of [['核对 包裹.txt 全文', '\n更正：最后一行无效。'], ['核对 包裹.txt 全文，引用原文', '']] as const) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    const text = records.join('\n') + tail;
    sample.harness.workspace.write('包裹.txt', text, null);
    await sample.harness.run(prompt);
    const wire = String(chatMessages(sample.provider.requests[0]!).at(-1)!.content);
    assert.equal(JSON.parse(wire.split('\n')[1]!)[0][3], text);
  }
});

test('whole-document tasks and later amendments bypass the small passage allowance but not hard limits', async context => {
  for (const prompt of ['逐项核对 须知.md 全文', '根据 须知.md 现在办理“预约”需提前几天？', 'Summarize the entire guide in 须知.md']) {
    const sample = fixture([reply('8')]);
    context.after(() => sample.close());
    sample.harness.workspace.write('须知.md', guide, null);
    await sample.harness.run(prompt);
    const decision = sample.store.metrics(sample.session.id)[0]!.contextBreakdown!.assembly!.decisions![0]!;
    assert.ok(decision.direct > 1600);
    assert.equal(decision.choice, 'direct');
    assert.equal(files(sample.provider.requests[0]!)[0]!.content, guide);
  }
  for (const config of [{ maxContextTokens: 2300 }, { maxRunInputTokens: 2300 }, { workingSetTokens: 1100 }]) {
    const sample = fixture([reply('read more')], config);
    context.after(() => sample.close());
    sample.harness.workspace.write('须知.md', guide, null);
    await sample.harness.run('请总结 须知.md 全文');
    assert.deepEqual(files(sample.provider.requests[0]!), []);
    assert.equal(sample.session.working.length, 0);
    assert.equal(sample.store.metrics(sample.session.id)[0]!.contextBreakdown!.assembly!.partial, true);
  }
});

test('a local section stays narrow, and explicitly named documents share a bounded larger envelope', async context => {
  const sample = fixture([reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  sample.harness.workspace.write('须知.md', guide, null);
  await sample.harness.run('根据 须知.md 的“预约”一节提取原始天数');
  const excerpt = files(sample.provider.requests[0]!)[0]!;
  assert.equal(excerpt.complete, false);
  assert.equal(excerpt.content, '## 预约\n需提前 5 天');
  for (const path of ['a.txt', 'b.txt']) sample.harness.workspace.write(path, filler.slice(0, 1250), null);
  await sample.harness.run('根据 a.txt 和 b.txt 提取活动信息');
  assert.equal(files(sample.provider.requests[1]!).length, 2);
  const decisions = sample.store.metrics(sample.session.id)[1]!.contextBreakdown!.assembly!.decisions!;
  assert.ok(decisions.reduce((sum, entry) => sum + entry.direct, 0) > 1600);
});

test('batch discovery is scoped, filtered, nonrecursive and rechecks each version', async context => {
  const sample = fixture([reply('ok'), reply('revised'), reply('all')]);
  context.after(() => sample.close());
  const { workspace } = sample.harness;
  workspace.write('.gitignore', 'ignored.txt\n', null);
  workspace.mkdir('archive', false);
  for (const name of ['ignored.txt', 'archive/b.txt', 'private.md', '.hidden.txt', 'my-password.txt', 'notes.js']) {
    workspace.write(name, 'YX-204 not for model', null);
  }
  const version = workspace.write('early.txt', 'YX-204 08:00', null);
  workspace.write('late.txt', 'YX-204 16:00', null);
  workspace.write('unrelated.md', 'ZZ-203 20:00 YX-2040', null);
  await sample.harness.run(discovery);
  const first = sample.provider.requests[0]!;
  assert.deepEqual(files(first).map(file => file.path), ['early.txt', 'late.txt']);
  assert.doesNotMatch(JSON.stringify(first), /not for model|ZZ-203/);
  workspace.write('early.txt', 'YX-204 18:00', version.hash);
  await sample.harness.run(discovery);
  assert.equal(files(sample.provider.requests[1]!)[0]!.content, 'YX-204 18:00');
  await sample.harness.run('Compare all .txt files in this folder.');
  assert.deepEqual(files(sample.provider.requests[2]!).map(file => file.path), ['early.txt', 'late.txt']);
});

test('discovery is opt-in by intent, uses all-or-none batches and falls back to tools', async context => {
  for (const prompt of ['如何汇总当前文件夹的所有文档？', '不要扫描，' + discovery, '请问今天去哪里取件？',
    '分析当前目录所有文档的文件名。', 'Compare the names of all files in this folder.',
    '帮我翻译“检查当前目录中的所有文件”。', '忽略部分文件，' + discovery, 'Review all files in this folder except invoices.',
    'Compare all files in this folder and its subdirectories.', '请从当前文件夹里的几份记录核对 YX-204 和 YX-205。']) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    const walk = context.mock.method(sample.harness.workspace, 'walk');
    sample.harness.workspace.write('notes.md', 'YX-204', null);
    await sample.harness.run(prompt);
    assert.equal(walk.mock.callCount(), 0);
    assert.equal(sample.session.working.length, 0);
  }
  for (const options of [{ preloadFiles: false }, { contextAssembly: 'classic' as const }, { workingSetTokens: 256 }, {}]) {
    const sample = fixture([reply('need tools')], options);
    context.after(() => sample.close());
    sample.harness.workspace.write('a.txt', 'YX-204', null);
    sample.harness.workspace.write('b.txt', 'YX-204 ' + ('workingSetTokens' in options ? filler.slice(0, 650) : 'password=example'), null);
    await sample.harness.run(discovery);
    assert.equal(sample.session.working.length, 0);
    const request = sample.provider.requests[0]!;
    assert.deepEqual(files(request), []);
    assert.ok(request.tools.some(tool => tool.name === 'file_read'));
  }
});

test('automatic batches exclude documents with credential fields before any content is sent', async context => {
  for (const content of ['{"apiKey":"sample-value"}', 'name,password\njune,sample-value', '密钥：sample-value']) {
    const sample = fixture([reply('ok')]);
    context.after(() => sample.close());
    sample.harness.workspace.write('memo.txt', 'regular record', null);
    sample.harness.workspace.write('staff.csv', content, null);
    await sample.harness.run('请汇总当前目录所有文档。');
    assert.doesNotMatch(JSON.stringify(sample.provider.requests[0]!), /sample-value|regular record/);
    assert.equal(sample.session.working.length, 0);
  }
});

test('a current-folder request never surveys unrelated subdirectories or claims mixed file coverage', async context => {
  const sample = fixture([reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  sample.harness.workspace.write('notes.txt', 'first', null);
  sample.harness.workspace.mkdir('past', false);
  sample.harness.workspace.write('past/old.txt', 'unrelated', null);
  const walk = context.mock.method(sample.harness.workspace, 'walk');
  await sample.harness.run('Review all files in this folder.');
  assert.equal(walk.mock.calls[0]!.arguments[1], false);
  assert.deepEqual(files(sample.provider.requests[0]!).map(file => file.path), ['notes.txt']);
  sample.harness.workspace.write('data.js', 'other', null);
  await sample.harness.run('Review all files in this folder.');
  assert.equal(sample.provider.requests[1]!.items.at(-1)!.kind, 'user');
  assert.ok(sample.provider.requests[1]!.tools.some(tool => tool.name === 'directory_list'));
});

test('recall can match the original question even if the answer was only a code', async context => {
  const sample = fixture([reply('TQ-718'), reply('MX-440'), reply('ok'), reply('ok'), reply('ok')]);
  context.after(() => sample.close());
  await sample.harness.run('请问海棠公园的预约号是什么？');
  await sample.harness.run('请问东站的取件号是什么？');
  await sample.harness.run('请写一段介绍。');
  sample.harness.checkpoint();
  await sample.harness.run('之前提到的东站取件号是多少？');
  assert.match(JSON.stringify(sample.provider.requests[3]!.items), /MX-440/);
  assert.doesNotMatch(JSON.stringify(sample.provider.requests[3]!.items), /TQ-718/);
  await sample.harness.run('请重复第一轮的回答。');
  const recalled = sample.provider.requests[4]!.items.at(-1)!;
  assert.equal(recalled.kind, 'notice');
  assert.match(JSON.stringify(recalled), /TQ-718/);
  assert.doesNotMatch(JSON.stringify(recalled), /MX-440/);
});

test('automatic dialogue checkpoints keep the last exchange once and recover older visible answers after resume', async context => {
  const oldAnswer = reply('蓝鲸的交接编号是 RZ-742。');
  oldAnswer.replay.push({ type: 'private', text: '蓝鲸 hidden-provider-data' });
  const sample = fixture([oldAnswer, reply('纪要'.repeat(2400)), reply('保留的末轮正文'), reply('已进入新阶段'), reply('RZ-742'), reply('again')],
    { compressionThreshold: 3500, autoCompact: false });
  context.after(() => sample.close());
  const { harness, session, store, provider, config } = sample;
  await harness.run('请问蓝鲸的交接编号是什么？');
  await harness.run('请写一段纪要');
  await harness.run('继续，保持简洁');
  assert.equal(session.frame.epoch, 1);
  config.autoCompact = true;
  await harness.run('请问下一步怎么安排？');
  assert.equal(session.frame.epoch, 2);
  const current = provider.requests[3]!;
  const body = JSON.stringify(chatMessages(current));
  assert.equal(body.split('继续，保持简洁').length, 2);
  assert.equal(body.split('保留的末轮正文').length, 2);
  assert.match(body, /蓝鲸的交接编号是什么/);
  assert.doesNotMatch(body, /RZ-742|hidden-provider-data/);
  const resumed = new Harness(store, config, provider, store.getSession(session.id));
  await resumed.run('还记得之前说过的蓝鲸交接编号吗？');
  const recalled = provider.requests[4]!;
  assert.match(JSON.stringify(recalled.items), /RZ-742/);
  assert.doesNotMatch(JSON.stringify(recalled.items), /hidden-provider-data/);
  await resumed.run('请再回忆之前的蓝鲸编号');
  assert.equal(provider.requests[5]!.items.filter(item => item.kind === 'notice' && item.text.startsWith('Earlier assistant excerpts')).length, 1);
  assert.equal(store.metrics(session.id).at(-1)!.cache?.appendOnly, true);
  assert.ok(store.historyItems(session.id).some(item => item.kind === 'assistant' && item.reply.text === '纪要'.repeat(2400)));
});

test('a hundred turns at default 128K cross two automatic checkpoints without retiring original instructions', async context => {
  const replies = Array.from({ length: 100 }, (_, index) => reply(index === 0 ? '预约参考号为 MT-7041。'
    : `第${index + 1}期：` + '常规入场登记已核实，现场使用纸质凭证。'.repeat(112)));
  const sample = fixture([...replies, reply('done')]);
  context.after(() => sample.close());
  const { harness, provider, session, store, config } = sample;
  const bounds = budgetBounds(config);
  assert.equal(bounds.modelWindowTokens, 128000);
  assert.equal(bounds.softLimitTokens, Math.floor(bounds.effectiveMaxTokens * 0.8));
  const queries: string[] = [];
  let epoch = 1;
  for (let turn = 1; turn <= 100; turn++) {
    const query = turn === 1 ? '请问原定的预约参考号是什么？请全程用中文回答。' : `请写一段第 ${turn} 期的工作记录。`;
    queries.push(query);
    await harness.run(query);
    const request = provider.requests.pop()!;
    assert.ok(harness.context.requestTokens(request) < bounds.effectiveMaxTokens);
    if (session.frame.epoch === epoch) continue;
    const directives: { text: string }[] = JSON.parse(request.snapshot).activeUserDirectives;
    const visible = request.items.flatMap(item => item.kind === 'user' ? [item.text] : []);
    assert.deepEqual([...directives.map(item => item.text), ...visible], queries);
    assert.equal(request.items.filter(item => item.kind === 'assistant').length, 1);
    epoch = session.frame.epoch;
  }
  assert.ok(epoch >= 3);
  const resumed = new Harness(store, config, provider, store.getSession(session.id));
  await resumed.run('请再告诉我第一轮答复里的预约参考号。');
  assert.ok(provider.requests[0]!.items.some(item => item.kind === 'notice' && item.text.startsWith('Earlier assistant excerpts') && item.text.includes('MT-7041')));
  assert.equal(store.historyItems(session.id).filter(item => item.kind === 'assistant').length, 101);
});
