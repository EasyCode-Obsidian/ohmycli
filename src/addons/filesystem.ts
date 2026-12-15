import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';
import { toolPreviewTokens } from '../budget.js';
import type { Workspace } from '../workspace.js';
import { statSync } from 'node:fs';
import { applyPatch, parsePatch } from 'diff';
import { toolOutput } from '../tool-output.js';
import { pathArg, hashArg, pageNumber, textPage } from './arguments.js';

export const filesystem = builtin('filesystem', (host, add) => {
  const w = host.workspace;
  add('path_stat', 'Inspect a file or directory. Returns its hash for guarded mutations.', { path: pathArg }, a => w.stat(a.path));
  add('file_read', 'Read UTF-8 text with line/character pagination. Full text is archived; returns a file hash.', {
    path: pathArg, start_line: pageNumber(1, 10000000), end_line: pageNumber(1, 10000000), offset: pageNumber(0, 10000000), limit: pageNumber(1, 20000),
  }, a => {
    const file = w.read(a.path);
    const lines = file.text.split('\n');
    const start = a.start_line ?? 1;
    const end = a.end_line ?? lines.length;
    if (end < start) throw new HarnessError('INVALID_RANGE', 'end_line must be >= start_line');
    const selected = lines.slice(start - 1, end).join('\n');
    const {offset,text:content} = textPage(selected,a.offset ?? 0,a.limit ?? 6000);
    // Sparse verbatim landmarks, not parsed symbol boundaries. The hash still
    // guards the entire file; these numbers only help locate observed lines.
    const landmarks: Array<{line:number;text:string}> = [];
    if (/\.[cm]?[jt]sx?$/.test(a.path) && lines.length >= 16) {
      const allowance = Math.min(200, Math.floor(toolPreviewTokens(host.config) / 5));
      for (let index = start - 1; index < Math.min(end, lines.length); index++) {
        const text = lines[index]!;
        if (text.length > 160 || !/^(?:export\b|(?:async )?function\b|class\b|\})/.test(text)) continue;
        const next = {line:index+1,text};
        if (host.tokens.count([...landmarks,next]) > allowance || landmarks.length >= 12) break;
        landmarks.push(next);
      }
    }
    const artifactId = host.rememberWorking(`${w.relative(a.path)}:${start}-${end}`, selected, [{ path: w.relative(a.path), hash: file.hash }]);
    const receipt = { path: w.relative(a.path), hash: file.hash, versionRef:'v:'+file.hash.slice(0,12), startLine: start, endLine: Math.min(end, lines.length), totalLines: lines.length, content,
      offset, nextOffset: offset + content.length < selected.length ? offset + content.length : null, artifactId,
      ...(landmarks.length ? {lineLandmarks:landmarks,landmarkScope:'Partial verbatim line index within the requested line range, independent of character pagination; not parsed function boundaries. Other lines remain in content/archive.'} : {}) };
    if (a.limit === null && a.offset === null && a.start_line === null && a.end_line === null
      && /[.](?:log|txt)$/i.test(a.path) && selected.length > 6000 && selected.length <= 20000) {
      const complete = {...receipt,content:selected,nextOffset:null};
      // Reuse the actual encoding policy with headroom for the result archive ID.
      const preview = JSON.parse(toolOutput('file_read',{ok:true,data:complete},artifactId,host.tokens,toolPreviewTokens(host.config)-64,a,[]));
      if (!preview.truncated && preview.data?.encoding === 'consecutive-line-runs') return complete;
    }
    return receipt;
  });
  add('file_create', 'Create a UTF-8 file, creating missing parent directories. Fails if it exists.', { path: pathArg, content: z.string() }, a => {
    const parent = w.relative(a.path).split('/').slice(0, -1).join('/');
    if (parent) w.mkdir(parent, true);
    return w.write(a.path, a.content, null);
  });
  add('file_write', 'Replace an existing UTF-8 file after verifying its current hash.', { path: pathArg, content: z.string(), expected_hash: hashArg }, a => w.write(a.path, a.content, a.expected_hash));
  add('file_edit', 'Replace exact literal text. Rejects ambiguous matches unless expected_count matches exactly.', {
    path: pathArg, old_text: z.string().min(1), new_text: z.string(), expected_count: z.number().int().min(1).max(10000), expected_hash: hashArg,
  }, a => {
    const file = w.checkHash(a.path, a.expected_hash);
    const parts = file.text.split(a.old_text);
    if (parts.length - 1 !== a.expected_count) throw new HarnessError('MATCH_COUNT', `Expected ${a.expected_count} matches, found ${parts.length - 1}; no changes made`);
    return w.write(a.path, parts.join(a.new_text), a.expected_hash);
  });
  add('file_splice', 'Replace/delete whole lines, or insert before a line with delete_count=0. Supply line separators in text; existing bytes outside the range are preserved.', {
    path: pathArg, start_line: z.number().int().min(1), delete_count: z.number().int().min(0), text: z.string(), expected_hash: hashArg,
  }, a => {
    const file = w.checkHash(a.path, a.expected_hash);
    const lines = file.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    if (a.start_line > lines.length + 1 || a.start_line - 1 + a.delete_count > lines.length) throw new HarnessError('INVALID_RANGE', 'Line range exceeds file');
    const before = lines.slice(0, a.start_line - 1).join('');
    const after = lines.slice(a.start_line - 1 + a.delete_count).join('');
    return w.write(a.path, before + a.text + after, a.expected_hash);
  });
  add('file_apply_patch', 'Apply one strict unified diff to an existing file. No fuzz matching; all hunks must apply to the expected version.', {
    path: pathArg, expected_hash: hashArg, patch: z.string().min(1),
  }, a => {
    const file = w.checkHash(a.path, a.expected_hash);
    const parsed = parsePatch(a.patch);
    if (parsed.length !== 1) throw new HarnessError('PATCH_SCOPE', 'Provide exactly one file diff');
    const patch = parsed[0]!;
    const normalized = w.relative(a.path);
    for (const header of [patch.oldFileName, patch.newFileName]) if (header?.replace(/^[ab]\//, '') !== normalized) throw new HarnessError('PATCH_PATH', 'Patch file headers must match the requested path');
    const updated = applyPatch(file.text, patch, { fuzzFactor: 0 });
    if (updated === false) throw new HarnessError('PATCH_CONFLICT', 'Patch does not match current content; no changes made');
    return w.write(a.path, updated, a.expected_hash);
  });
  add('file_batch_edit', 'Validate exact edits and hashes for every file before applying a multi-file change. On a failure, roll back only versions written by this batch.', {
    files: z.array(z.object({ path: pathArg, expected_hash: hashArg, edits: z.array(z.object({ old_text: z.string().min(1), new_text: z.string(), expected_count: z.number().int().min(1) }).strict()).min(1).max(50) }).strict()).min(1).max(20),
  }, a => {
    if (new Set(a.files.map(file => w.relative(file.path))).size !== a.files.length) throw new HarnessError('DUPLICATE_PATH', 'Each file can appear only once in a batch');
    const files = a.files.map(file => {
      const before = w.checkHash(file.path, file.expected_hash).text;
      let after = before;
      for (const edit of file.edits) {
        const parts = after.split(edit.old_text);
        if (parts.length - 1 !== edit.expected_count) throw new HarnessError('MATCH_COUNT', `Unexpected match count in ${file.path}; no batch changes made`);
        after = parts.join(edit.new_text);
      }
      return { path: file.path, before, after };
    });
    host.changes.applyContents(files);
    return { files: files.map(file => ({ path: w.relative(file.path), hash: w.read(file.path).hash })) };
  });
  add('file_move', 'Move/rename a file; destination must not exist.', { path: pathArg, destination: pathArg, expected_hash: hashArg }, a => w.move(a.path, a.destination, a.expected_hash, false));
  add('file_copy', 'Copy a UTF-8 file; destination must not exist.', { path: pathArg, destination: pathArg, expected_hash: hashArg }, a => w.write(a.destination, w.checkHash(a.path, a.expected_hash).text, null));
  add('file_delete', 'Move a file to the local trash. Returns a trash ID for restoration.', { path: pathArg, expected_hash: hashArg }, a => w.remove(a.path, a.expected_hash, false, false));
  add('directory_create', 'Create a directory; recursive=true also creates missing parents.', { path: pathArg, recursive: z.boolean() }, a => w.mkdir(a.path, a.recursive));
  add('directory_list', 'List a directory with stable pagination. Protected state and symlinks are omitted.', {
    path: pathArg, recursive: z.boolean().prefault(false), offset: pageNumber(0, 10000), limit: pageNumber(1, 500),
  }, a => {
    const entries = w.walk(a.path, a.recursive);
    const offset = a.offset ?? 0;
    const page = entries.slice(offset, offset + (a.limit ?? 100));
    return { entries: page, total: entries.length, nextOffset: offset + page.length < entries.length ? offset + page.length : null };
  });
  add('directory_move', 'Move/rename a directory. Requires its tree hash from path_stat; destination must not exist.', { path: pathArg, destination: pathArg, expected_hash: hashArg }, a => w.move(a.path, a.destination, a.expected_hash, true));
  add('directory_delete', 'Move a directory to trash. Nonempty directories require recursive=true and an unchanged tree hash.', { path: pathArg, expected_hash: hashArg, recursive: z.boolean() }, a => w.remove(a.path, a.expected_hash, true, a.recursive));
  add('trash_restore', 'Restore a deleted file/directory to its original path without overwriting.', { trash_id: z.string() }, a => w.restore(a.trash_id));
  add('file_search', 'Search literal text in UTF-8 files. Skips dependencies/build output; bounded, paginated matches.', {
    path: pathArg, query: z.string().min(1), case_sensitive: z.boolean().prefault(true), offset: pageNumber(0, 100000), limit: pageNumber(1, 200),
  }, a => {
    const info = statSync(w.path(a.path, true));
    const files = info.isFile() ? [{ path: a.path, type: 'file' as const, bytes: info.size }] : w.walk(a.path, true, 10000, true).filter(e => e.type === 'file');
    const matches: Array<{ path: string; line: number; text: string; column?: number; excerptStartColumn?: number; lineCharacters?: number }> = [];
    const offset = a.offset ?? 0, limit = a.limit ?? 50;
    let total = 0;
    const literal = Array.from(a.query, char => '^$.*+?()[]{}|'.includes(char) || char.charCodeAt(0) === 92 ? String.fromCharCode(92) + char : char).join('');
    const query = new RegExp(literal, a.case_sensitive ? '' : 'i');
    let skipped = 0;
    let scannedBytes = 0;
    let sourceFile: ReturnType<Workspace['read']> | undefined;
    let goSource: { path: string; file: ReturnType<Workspace['read']> } | undefined;
    let goImplementations = 0;
    for (const entry of files) {
      scannedBytes += entry.bytes;
      if (scannedBytes > 64 * 1024 * 1024) throw new HarnessError('SCAN_LIMIT', 'Search exceeds 64 MiB; narrow the path');
      let file: ReturnType<Workspace['read']>;
      try { file = w.read(entry.path); } catch { skipped++; continue; }
      // No line can match if this same non-global literal regex misses the
      // complete text. Keep read/coverage accounting, avoid allocating lines.
      if (!query.test(file.text)) continue;
      const matchesBefore = total;
      file.text.split('\n').forEach((line, index) => {
        const hit = query.exec(line);
        if (!hit) return;
        const position = total++;
        if (position < offset || matches.length >= limit) return;
        // Retain the first bounded source snapshot, from the same read as
        // its matches. A second read could combine two external versions.
        if (!matches.length && file.bytes <= 8000) sourceFile = file;
        let start = Math.max(0, hit.index - 100);
        if (start > 0 && line.charCodeAt(start) >= 0xDC00 && line.charCodeAt(start) <= 0xDFFF) start--;
        let end = Math.min(line.length, start + 600);
        if (end < line.length && line.charCodeAt(end - 1) >= 0xD800 && line.charCodeAt(end - 1) <= 0xDBFF) end--;
        matches.push({ path: entry.path, line: index + 1, text: line.slice(start, end),
          ...(start > 0 || end < line.length ? { column: hit.index + 1, excerptStartColumn: start + 1, lineCharacters: line.length } : {}) });
      });
      if (total > matchesBefore && entry.path.endsWith('.go') && !entry.path.endsWith('_test.go')) {
        goImplementations++;
        goSource = goImplementations === 1 && file.bytes <= 8000 ? { path: entry.path, file } : undefined;
      }
      if (total > 100000) throw new HarnessError('SCAN_LIMIT', 'Too many matches; narrow the search');
    }
    const result = { matches, total, scope: a.path, query: a.query, scannedFiles: files.length - skipped, skippedFiles: skipped,
      coverage: 'Eligible UTF-8 files in scope; directory searches exclude ignored paths, dependencies, build output and symlinks.',
      nextOffset: offset + matches.length < total ? offset + matches.length : null };
    // One complete small source can remove a read round. Go test matches
    // may accompany a single implementation; preserve every match and the
    // complete-page/output-budget requirements.
    const goCandidate = goSource && matches.every(match => match.path === goSource.path || match.path.endsWith('_test.go')) ? goSource : undefined;
    const path = goCandidate?.path ?? matches[0]?.path;
    if (goCandidate) sourceFile = goCandidate.file;
    if (path && offset === 0 && total === matches.length && (goCandidate || matches.every(match => match.path === path))
      && /\.(?:[cm]?[jt]sx?|json|py|go)$/.test(path) && !/(?:^|[\/\\])(?:credentials|secrets?)(?:\.|$)/i.test(path)
      && sourceFile) {
      const file = sourceFile;
      const source = { path: w.relative(path), hash: file.hash, versionRef: 'v:' + file.hash.slice(0, 12), content: file.text, complete: true };
      if (host.tokens.count({...result, source}) <= toolPreviewTokens(host.config) - 150) {
        // The next model request can edit this source directly. Discover its
        // scoped rules now, but only the harness may acknowledge delivery.
        for (const guidance of w.guidanceFor(source.path)) {
          const known = host.session.guidance.find(item => item.path === guidance.path);
          if (known) Object.assign(known, guidance);
          else host.session.guidance.push({...guidance, acknowledgedHash:null});
        }
        const artifactId = host.rememberWorking(source.path + ':search', file.text, [{path:source.path,hash:file.hash}]);
        return {...result, source:{...source,artifactId}};
      }
    }
    return result;
  });
});
