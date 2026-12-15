import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './helpers.js';

test('atomic edits reject stale hashes and preserve concurrent user changes', t => {
  const f = fixture(); t.after(() => f.close());
  const file = f.harness.workspace.write('file.txt', 'original\r\n', null);
  writeFileSync(join(f.root, 'file.txt'), 'external change\r\n');
  assert.throws(() => f.harness.workspace.write('file.txt', 'lost update', file.hash), /changed since/);
  assert.equal(readFileSync(join(f.root, 'file.txt'), 'utf8'), 'external change\r\n');
  assert.throws(() => f.harness.workspace.write('file.txt', 'overwrite', null), /already exists/);
});

test('exact edits preserve BOM/CRLF and refuse ambiguous matches', async t => {
  const f = fixture(); t.after(() => f.close());
  const file = f.harness.workspace.write('file.txt', '\uFEFFsame\r\nsame\r\n', null);
  let result = await f.harness.tools.execute('file_edit', { path: 'file.txt', old_text: 'same', new_text: 'new', expected_count: 1, expected_hash: file.hash });
  assert.equal(result.ok, false);
  assert.equal(f.harness.workspace.read('file.txt').hash, file.hash);
  result = await f.harness.tools.execute('file_edit', { path: 'file.txt', old_text: 'same', new_text: 'new', expected_count: 2, expected_hash: file.hash });
  assert.equal(result.ok, true);
  assert.equal(readFileSync(join(f.root, 'file.txt'), 'utf8'), '\uFEFFnew\r\nnew\r\n');
});

test('line splices support insert, replace and delete without reformatting untouched bytes', async t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.workspace.write('file.txt', 'first\r\nlast', null);
  let file = f.harness.workspace.read('file.txt');
  let output = await f.harness.tools.execute('file_splice', { path: 'file.txt', start_line: 2, delete_count: 0, text: 'middle\r\n', expected_hash: file.hash });
  assert.equal(output.ok, true);
  file = f.harness.workspace.read('file.txt');
  assert.equal(file.text, 'first\r\nmiddle\r\nlast');
  output = await f.harness.tools.execute('file_splice', { path: 'file.txt', start_line: 1, delete_count: 2, text: '', expected_hash: file.hash });
  assert.equal(output.ok, true);
  assert.equal(f.harness.workspace.read('file.txt').text, 'last');
});

test('relative traversal, absolute paths, reserved paths and alternate data streams are blocked', t => {
  const f = fixture(); t.after(() => f.close());
  for (const path of ['../escape', '/absolute', 'C:\\outside', '.ohmycli/state.db', '.git/config', 'file.txt:secret', 'dir/NUL', 'dir/file.']) {
    assert.throws(() => f.harness.workspace.path(path), Error, path);
  }
  assert.throws(() => f.harness.workspace.path('.'), /inside the workspace/);
});

test('junction/symlink traversal is refused, including non-existing descendants', t => {
  const f = fixture(); t.after(() => f.close());
  mkdirSync(join(f.root, 'target'));
  try { symlinkSync(join(f.root, 'target'), join(f.root, 'link'), 'junction'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Symlink privilege unavailable'); return; } throw error; }
  assert.throws(() => f.harness.workspace.write('link/created.txt', 'x', null), /Symlinks/);
  assert.equal(existsSync(join(f.root, 'target', 'created.txt')), false);
});

test('file move/copy/delete/restore never overwrite an existing destination', async t => {
  const f = fixture(); t.after(() => f.close());
  const file = f.harness.workspace.write('source.txt', 'keep', null);
  const copied = await f.harness.tools.execute('file_copy', { path: 'source.txt', destination: 'copy.txt', expected_hash: file.hash });
  assert.equal(copied.ok, true);
  assert.throws(() => f.harness.workspace.move('source.txt', 'copy.txt', file.hash, false), /already exists/);
  f.harness.workspace.move('source.txt', 'moved.txt', file.hash, false);
  const removed = f.harness.workspace.remove('moved.txt', file.hash, false, false);
  assert.equal(existsSync(join(f.root, 'moved.txt')), false);
  f.harness.workspace.restore(removed.trashId);
  assert.equal(f.harness.workspace.read('moved.txt').text, 'keep');
});

test('directory operations verify the whole tree and remain reversible', t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.workspace.mkdir('a/sub', true);
  f.harness.workspace.write('a/sub/file.txt', 'keep', null);
  const old = f.harness.workspace.directoryHash('a');
  f.harness.workspace.write('a/new.txt', 'new', null);
  assert.throws(() => f.harness.workspace.remove('a', old, true, true), /changed since/);
  const hash = f.harness.workspace.directoryHash('a');
  assert.throws(() => f.harness.workspace.remove('a', hash, true, false), /recursive=true/);
  f.harness.workspace.move('a', 'b', hash, true);
  const removed = f.harness.workspace.remove('b', f.harness.workspace.directoryHash('b'), true, true);
  assert.equal(existsSync(join(f.root, 'b')), false);
  f.harness.workspace.restore(removed.trashId);
  assert.equal(f.harness.workspace.read('b/sub/file.txt').text, 'keep');
});

test('file reads and archive reads can recover long single-line content without losing data', async t => {
  const f = fixture([], { inlineToolTokens: 512 }); t.after(() => f.close());
  const text = '中文🙂'.repeat(1200);
  f.harness.workspace.write('long.txt', text, null);
  const output = await f.harness.tools.execute('file_read', { path: 'long.txt', start_line: null, end_line: null, offset: 0, limit: 10 });
  const data = JSON.parse(output.full).data as { artifactId: string; nextOffset: number };
  assert.equal(data.nextOffset, 10);
  let offset: number | null = 0;
  let recovered = '';
  while (offset !== null) {
    const result = await f.harness.tools.execute('artifact_read', { id: data.artifactId, offset, limit: 16000 });
    const page = JSON.parse(result.inline).data as { text: string; nextOffset: number | null };
    assert.ok(page, 'archive page must fit inline instead of externalizing itself');
    recovered += page.text;
    offset = page.nextOffset;
  }
  assert.equal(recovered, text);
});

test('literal search supports Chinese and stable pagination', async t => {
  const f = fixture(); t.after(() => f.close());
  f.harness.workspace.write('a.txt', '错误\nOK\n错误\n', null);
  const output = await f.harness.tools.execute('file_search', { path: '.', query: '错误', case_sensitive: false, offset: 0, limit: 1 });
  const result = JSON.parse(output.full).data;
  assert.equal(result.total, 2);
  assert.equal(result.matches[0].line, 1);
  assert.equal(result.nextOffset, 1);
});

test('malformed tool arguments cannot mutate files', async t => {
  const f = fixture(); t.after(() => f.close());
  const result = await f.harness.tools.execute('file_create', { path: 'bad.txt', content: 'x', unexpected: true });
  assert.equal(result.ok, false);
  assert.equal(existsSync(join(f.root, 'bad.txt')), false);
});
