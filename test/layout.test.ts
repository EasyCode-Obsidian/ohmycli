import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { finishLayout, layoutEditor, moveVisualCursor, normalizeSize, resolveViewport, screenGeometry, truncateCells, type ViewportState } from '../src/ui/layout.js';
import { prefixedLines } from '../src/ui/view.js';
import { editInput } from '../src/ui/editor.js';

test('incremental editor layout matches cold layout for edits, cursor jumps and resize', () => {
  const cache = {};
  let state = {text:'',cursor:0};
  for (const addition of ['段落🙂\n'.repeat(100), '123456', 'e', '\u0301', '👨', '\u200d', '👩', '🇨','🇳','\n', 'abc']) {
    state = editInput(state,addition,{});
    assert.deepEqual(layoutEditor(state.text,state.cursor,7,6,cache),layoutEditor(state.text,state.cursor,7,6));
  }
  for (const columns of [7, 15, 4, 88]) {
    for (const key of [{leftArrow:true},{backspace:true},{home:true},{delete:true},{end:true},{rightArrow:true}]) {
      state = editInput(state,'',key);
      assert.deepEqual(layoutEditor(state.text,state.cursor,columns,5,cache),layoutEditor(state.text,state.cursor,columns,5));
      assert.equal(moveVisualCursor(state.text,state.cursor,columns,-1,cache),moveVisualCursor(state.text,state.cursor,columns,-1));
    }
  }
  const shortened = state.text.slice(0,50);
  assert.deepEqual(layoutEditor(shortened,3,88,5,cache),layoutEditor(shortened,3,88,5));
});

test('editor wrapping preserves graphemes and positions at soft wraps and empty lines', () => {
  const family = '👨‍👩‍👧';
  const text = `中文${family}🙂`.repeat(15) + '\n\n末行';
  const cursor = `中文${family}🙂`.repeat(8).length;
  const layout = layoutEditor(text, cursor, 15, 4);
  assert.ok(layout.cursorRow >= 0 && layout.cursorRow < layout.rows.length);
  for (const row of layout.rows) {
    assert.equal(text.slice(row.start, row.end), row.text);
    assert.ok(stringWidth(row.text) < 15);
    if (row.text.includes('\u200d')) assert.ok(row.text.includes(family));
  }
  const selected = layout.rows[layout.cursorRow]!;
  assert.equal(selected.start + layout.cursorOffset, cursor);
  assert.equal(layout.cursorColumn, stringWidth(selected.text.slice(0, layout.cursorOffset)));
  const boundary = layoutEditor('1234567890', 5, 6, 4);
  assert.deepEqual([boundary.cursorRow, boundary.cursorColumn], [1, 0]);
  const empty = layoutEditor('\n\nx', 1, 10, 3);
  assert.deepEqual([empty.cursorRow, empty.cursorColumn], [1, 0]);
});

test('layout reserves fixed bottom input coordinates and never exceeds representative window sizes', () => {
  for (const columns of [12, 24, 32, 48, 80, 110, 160, 240]) for (const rows of [4, 8, 10, 14, 24, 32, 50]) {
    const geometry = screenGeometry({ columns, rows }, true, true);
    const editor = layoutEditor('中文🙂'.repeat(40), '中文🙂'.repeat(40).length, geometry.editorColumns, geometry.maxEditorRows);
    const closed = finishLayout(geometry, editor.rows.length, 0);
    const opened = finishLayout(geometry, editor.rows.length, 26, true);
    assert.equal(closed.composerY, opened.composerY, `${columns}x${rows}: menu shifted input`);
    assert.equal(opened.headerRows + opened.viewportRows + opened.statusRows + opened.statusDividerRows + opened.noticeRows + opened.menuCount + opened.menuHintRows + opened.menuBorder + opened.composerRows + opened.footerRows, opened.height);
    assert.ok(opened.x >= 0 && opened.x + opened.width <= columns);
    assert.ok(opened.composerY >= 0 && opened.composerY + opened.composerRows <= rows);
    assert.ok(opened.viewportRows >= 0 && opened.contentRows >= 0);
    assert.ok(opened.editorLeft + editor.cursorColumn < columns);
    assert.ok(opened.editorTop + editor.cursorRow < rows);
  }
  const short = screenGeometry({ columns: 24, rows: 4 });
  assert.equal(finishLayout(short, 1, 5, true).menuCount, 1);
});

test('resize preserves the original message position while a reader is scrolled into history', () => {
  const text = Array.from({ length: 90 }, (_, i) => `token_${i} 中文`).join(' ');
  const wide = prefixedLines(text, 86, '● ', 'normal', 'message:1');
  const original = resolveViewport(wide, 6, 7, true, 'chat', 86);
  const previous: ViewportState = { key: 'chat', width: 86, rows: 6, offset: original.offset, count: wide.length, anchor: wide[original.start]!.anchor };
  const narrow = prefixedLines(text, 38, '● ', 'normal', 'message:1');
  const next = resolveViewport(narrow, 9, original.offset, true, 'chat', 38, previous);
  assert.ok(narrow[next.start]!.anchor!.offset <= previous.anchor!.offset);
  assert.ok(narrow[next.start + 1]!.anchor!.offset > previous.anchor!.offset);
  const latest = resolveViewport(narrow, 9, 0, true, 'chat', 38, { ...previous, offset: 0 });
  assert.equal(latest.end, narrow.length);
  const maximized = resolveViewport(wide, wide.length, next.scrollOffset, true, 'chat', 86, {
    key: 'chat', width: 38, rows: 9, count: narrow.length, offset: next.scrollOffset, anchor: next.anchor, anchorInset: next.anchorInset,
  });
  assert.equal(maximized.offset, 0);
  const restored = resolveViewport(wide, 6, maximized.scrollOffset, true, 'chat', 86, {
    key: 'chat', width: 86, rows: wide.length, count: wide.length, offset: maximized.scrollOffset, anchor: maximized.anchor, anchorInset: maximized.anchorInset,
  });
  assert.equal(restored.start, original.start, 'rewrapping retains the original reading position across resize bursts');
});

test('zero-size resize events retain geometry and truncation respects wide Unicode characters', () => {
  assert.deepEqual(normalizeSize({ columns: 0, rows: 0 }, { columns: 82, rows: 28 }), { columns: 82, rows: 28 });
  assert.ok(stringWidth(truncateCells('中文👨‍👩‍👧ABCDE', 7)) <= 7);
  assert.equal(truncateCells('abc', 0), '');
});

test('vertical editing follows displayed soft wraps and never lands inside a wide grapheme', () => {
  const text = '0123456789ABCDEFGHIJ';
  assert.equal(moveVisualCursor(text, 17, 11, -1), 7);
  assert.equal(moveVisualCursor(text, 7, 11, 1), 17);
  const unicode = 'abc\n中👨‍👩‍👧文';
  const cursor = moveVisualCursor(unicode, 3, 20, 1);
  assert.equal(cursor, 'abc\n中'.length);
});

test('wide terminals reserve a sidebar, narrow terminals use the full width, and explicit widths are honored', () => {
  const full = screenGeometry({ columns: 210, rows: 52 });
  assert.equal(full.width, 198); assert.equal(full.x, 6);
  assert.equal(full.sidebarWidth, 34); assert.equal(full.mainWidth, 162);
  assert.equal(full.composerWidth, 144);
  assert.equal(full.maxEditorRows, 12);
  const expanded = screenGeometry({ columns: 210, rows: 52 }, false, false, null, 0);
  assert.equal(expanded.mainWidth, full.width);
  assert.equal(expanded.composerWidth, 168);
  assert.equal(expanded.headerRows, full.headerRows - 2);
  const custom = screenGeometry({ columns: 210, rows: 52 }, false, false, null, 0, { uiExpandedWidth: 175, uiEditorRows: 4 });
  assert.equal(custom.composerWidth, 175);
  assert.equal(custom.maxEditorRows, 4);
  const limited = screenGeometry({ columns: 210, rows: 52 }, false, false, 140);
  assert.equal(limited.width, 140); assert.equal(limited.x, 35);
  const compact = screenGeometry({ columns: 48, rows: 14 }, false, false, 140);
  assert.equal(compact.sidebarWidth, 0); assert.equal(compact.mainWidth, 45);
  const shallow = screenGeometry({ columns: 210, rows: 12 });
  assert.equal(shallow.sidebarWidth, 0); assert.equal(shallow.headerRows, 1);
});
