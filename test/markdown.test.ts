import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { markdownLines } from '../src/ui/markdown.js';
import { messageLines } from '../src/ui/view.js';

test('Markdown renders headings, emphasis, inline code, lists, links and quotes as styled text', () => {
  const source = '# 标题\n\n**加粗**、*强调*、~~删除~~ 与 `code()`。\n第二行\n\n- [x] 已完成\n- [ ] 待处理\n\n> 引用文字\n\n[文档](https://example.com/docs)';
  const rows = markdownLines(source, 64, 'example');
  const text = rows.map(row => row.text).join('\n');
  assert.ok(!text.includes('# 标题')); assert.ok(!text.includes('**加粗**')); assert.ok(!text.includes('`code()`'));
  assert.match(text, /☑ 已完成/); assert.match(text, /☐ 待处理/); assert.match(text, /│ 引用文字/);
  assert.match(text, /https:\/\/example.com\/docs/);
  const spans = rows.flatMap(row => row.spans ?? []);
  assert.ok(rows.some(row => row.text === '第二行'));
  assert.ok(spans.some(span => span.text === '标题' && span.underline && span.tone === 'markdownHeading'));
  assert.ok(spans.some(span => span.bold && span.text.includes('加粗') && span.tone === 'markdownStrong'));
  assert.ok(spans.some(span => span.italic && span.text.includes('强调')));
  assert.ok(spans.some(span => span.strike && span.text.includes('删除')));
  assert.ok(spans.some(span => span.code && span.text === 'code()' && span.tone === 'markdownCode'));
  assert.ok(spans.some(span => span.text === '文档' && span.underline && span.tone === 'markdownLink'));
  rows.forEach(row => { assert.ok(stringWidth(row.text) <= 64); if (row.spans) assert.equal(row.spans.map(span => span.text).join(''), row.text); });
});

test('fenced code is highlighted, preserves source characters, and handles an unfinished stream', () => {
  const rows = markdownLines('```ts\nconst value = "中文🙂";\nif (value) console.log(value);', 42);
  const text = rows.map(row => row.text).join('\n');
  assert.ok(!text.includes('```')); assert.match(text, /const value/); assert.match(text, /中文🙂/);
  assert.ok(rows.flatMap(row => row.spans ?? []).some(span => span.tone === 'accent' && span.text.includes('const')));
  assert.ok(rows.flatMap(row => row.spans ?? []).some(span => span.tone === 'success' && span.text.includes('中文')));
  assert.ok(rows.some(row => row.text.startsWith('╭') && row.text.endsWith('╮')));
  assert.ok(rows.some(row => row.text.startsWith('│ ') && row.text.includes('const value')));
  assert.match(markdownLines('`&lt;div&gt;`', 80).map(row => row.text).join(''), /&lt;div&gt;/);
});

test('wide and narrow tables retain all values without overflowing the terminal', () => {
  const source = '| 名称 | 状态 | 描述 |\n|:---|---:|:---:|\n| 项目甲 | 42 | 长文本与中文🙂需要换行 |\n| 项目乙 | 7 | second value |';
  for (const width of [20, 42, 80]) {
    const rows = markdownLines(source, width, 'table');
    rows.forEach(row => assert.ok(stringWidth(row.text) <= width, `${width}: ${row.text}`));
    const compact = rows.map(row => row.text).join('').replace(/\s/g, '');
    for (const value of ['项目甲', '42', '项目乙', 'secondvalue']) assert.ok(compact.includes(value));
  }
});

test('Markdown and entity decoding cannot inject terminal controls or reconstruct exposed secrets', () => {
  const source = '**safe** &#27;[2J <script>literal</script>\n\nsk-**' + 'a'.repeat(30) + '**';
  const rows = markdownLines(source, 80);
  const output = rows.map(row => row.text).join('\n');
  assert.ok(!output.includes('\u001b')); assert.ok(!output.includes('a'.repeat(30))); assert.match(output, /\[redacted\]/);
  assert.match(output, /literal/);
});

test('Markdown message prefixes preserve styled spans and stable anchors across reflow', () => {
  const source = '**Important** ' + '中文 content '.repeat(30) + '\n\n' + '> '.repeat(12) + '**引文**🙂\n\n123456789. 有序项';
  const details = { timestamp: undefined };
  for (const role of ['assistant', 'user'] as const) {
    const wide = messageLines(source, 86, role, 'event:1', details);
    const narrow = messageLines(source, 19, role, 'event:1', details);
    const main = (rows: typeof wide) => rows.find(row => row.spans?.some(span => span.text === 'Important' && span.bold));
    assert.ok(main(wide)?.anchor);
    assert.deepEqual(main(wide)?.anchor, main(narrow)?.anchor);
    assert.ok(narrow.some(row => row.text.includes('🙂')));
    for (const [width, rows] of [[19, narrow], [86, wide]] as const) {
      for (const row of rows) {
        assert.ok(stringWidth(row.text) <= width, row.text);
        if (row.spans) assert.equal(row.spans.map(span => span.text).join(''), row.text);
      }
    }
  }
});

test('assistant labels beside Chinese punctuation render without exposing malformed strong markers', () => {
  for (const source of ['**验证限制：**当前没有启用命令执行能力。', '**验证限制： **当前没有启用命令执行能力。']) {
    const rows = messageLines(source, 136, 'assistant', 'screenshot');
    assert.ok(!rows.map(row => row.text).join('\n').includes('**'));
    assert.ok(rows.flatMap(row => row.spans ?? []).some(span => span.text === '验证限制：' && span.bold));
  }
  const user = messageLines('**验证限制：**当前', 80, 'user', 'user');
  assert.match(user.map(row => row.text).join(''), /\*\*验证限制/);
});

test('assistant emphasis tolerance preserves code, escaped markers and exponent expressions', () => {
  for (const source of ['`**验证限制：**当前`', '```text\n**验证限制：**当前\n```', '\\*\\*验证限制：\\*\\*当前', 'a**b **c']) {
    const rows = messageLines(source, 100, 'assistant', 'literal');
    assert.match(rows.map(row => row.text).join('\n'), /\*\*/);
    assert.ok(!rows.flatMap(row => row.spans ?? []).some(span => span.bold && span.text.includes('验证限制')));
  }
});

test('a table frames every cell but never separates continuation lines within a row', () => {
  const source = '| ID | Value |\n|---:|---|\n| 1 | **alpha**<br>beta |\n| 20 | abcdefghijk |';
  const rows = markdownLines(source, 15);
  assert.deepEqual(rows.map(row => row.text), [
    '╭─────┬───────╮',
    '│  ID │ Value │',
    '├─────┼───────┤',
    '│   1 │ alpha │',
    '│     │ beta  │',
    '├─────┼───────┤',
    '│  20 │ abcde │',
    '│     │ fghij │',
    '│     │ k     │',
    '╰─────┴───────╯',
  ]);
  assert.ok(rows[3]?.spans?.some(span => span.bold && span.text === 'alpha'));
  for (const row of rows) if (row.spans) assert.equal(row.spans.map(span => span.text).join(''), row.text);
});

test('screenshot table headers, dividers and code-path columns share terminal cell boundaries', () => {
  const source = '| 文件 | 主要职责 |\n|---|---|\n| `src/controller.ts` | 连接界面与 agent，协调会话和运行状态 |\n| `src/harness.ts` | 核心执行循环：请求模型、执行工具、处理中断和错误、保存状态 |\n| `src/ui/app.tsx` | 终端界面、输入编辑、面板及交互状态 |';
  for (const width of [36, 136, 200]) {
    const rows = markdownLines(source, width);
    assert.match(rows[0]!.text, /^╭─+┬─+╮$/);
    assert.match(rows.at(-1)!.text, /^╰─+┴─+╯$/);
    assert.equal(rows.filter(row => /^├─+┼─+┤$/.test(row.text)).length, 3);
    const positions = rows.map(row => stringWidth(row.text.slice(1).split(/[│┬┼┴]/u)[0]!));
    assert.equal(new Set(positions).size, 1);
    assert.equal(new Set(rows.map(row => stringWidth(row.text))).size, 1);
    assert.ok(stringWidth(rows[0]!.text) <= width);
  }
});
