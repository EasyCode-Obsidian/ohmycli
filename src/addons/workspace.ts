import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';
import { runCommand } from '../command.js';
import { existsSync } from 'node:fs';
import { createTwoFilesPatch } from 'diff';
import { pathArg, versionArg, pageNumber, taskStateSchema, executionPlanSchema, configCheckSchema } from './arguments.js';

export const workspace = builtin('workspace', (host, add) => {
  const w = host.workspace;
  if (host.enabled('filesystem')) add('workspace_apply', 'Batch files, then verify. All hashes/matches validated before writes. Set content OR edits; other=null. expected_hash=null creates missing file/parents. Returns diffs, hashes, matchesRequestedContent, verification, checksRef. Failed checks retain edits and skip later checks.', {
    files: z.array(z.object({ path: pathArg, expected_hash: versionArg.nullable(), content: z.string().nullable(),
      edits: z.array(z.union([
        z.object({ old_text: z.string().min(1), new_text: z.string(), expected_count: z.number().int().min(1).max(10000) }).strict(),
        z.object({ start_line: z.number().int().min(1), delete_count: z.number().int().min(0), new_text: z.string() }).strict(),
      ])).min(1).max(50).nullable().describe('Exact matches or whole-line replacements, applied in order to the evolving file. Lines are 1-based; delete_count=0 inserts. Include newlines in new_text. Use known line ranges to avoid repeating large old blocks.'),
    }).strict()).max(20).describe('Use [] to run checks without editing files.'),
    checks: configCheckSchema(host.commandsAllowed),
    task_state: z.union([taskStateSchema,executionPlanSchema]).nullable().prefault(null).describe('Plan and questions saved before edits; omitted phase/focus/handoff preserve existing values. Retain unfinished items/questions and pending verification. null preserves state.'),
    complete_plan_items: z.array(z.string()).max(100).nullable().prefault(null).describe('Plan IDs fully covered by these edits/checks. Completed only after all checks pass and files match; otherwise unchanged. null when inapplicable.'),
  }, async (a, signal) => {
    const taskState = a.task_state && ('phase' in a.task_state ? a.task_state : {
      ...a.task_state,phase:host.session.state.phase,focus:host.session.state.focus,handoff:host.session.state.handoff,
    });
    if (taskState) host.validateTaskState(taskState);
    const completionIds = new Set(a.complete_plan_items ?? []);
    for (const id of completionIds) {
      const item = (a.task_state?.plan ?? host.session.state.plan).find(item => item.id === id);
      if (!item || item.status === 'cancelled') throw new HarnessError('INVALID_PLAN_ITEM', `Plan item ${id} must exist and not be cancelled; no changes made`);
    }
    const normalized = a.files.map(file => w.relative(file.path));
    const keys = normalized.map(path => process.platform === 'win32' ? path.toLowerCase() : path);
    if (new Set(keys).size !== keys.length) throw new HarnessError('DUPLICATE_PATH', 'Each file can appear only once');
    const files = a.files.map(file => {
      if ((file.content === null) === (file.edits === null)) throw new HarnessError('INVALID_CHANGE', 'Specify content or edits for each file, leaving the other null');
      if (file.expected_hash === null && existsSync(w.path(file.path))) throw new HarnessError('ALREADY_EXISTS', `${file.path} already exists`);
      if (file.expected_hash === null && file.edits !== null) throw new HarnessError('INVALID_CHANGE', 'A new file requires content');
      const before = file.expected_hash === null ? null : w.checkHash(file.path, host.resolveVersion(file.path,file.expected_hash)).text;
      let after = file.content ?? before!;
      for (const edit of file.edits ?? []) {
        if ('start_line' in edit) {
          const lines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
          if (edit.start_line > lines.length + 1 || edit.start_line - 1 + edit.delete_count > lines.length) throw new HarnessError('INVALID_RANGE', 'Line range exceeds file; no changes made');
          after = lines.slice(0, edit.start_line - 1).join('') + edit.new_text + lines.slice(edit.start_line - 1 + edit.delete_count).join('');
          continue;
        }
        const parts = after.split(edit.old_text);
        if (parts.length - 1 !== edit.expected_count) throw new HarnessError('MATCH_COUNT', `Unexpected match count in ${file.path}; no changes made`);
        after = parts.join(edit.new_text);
      }
      // Validate text size before applying any file, including later files in the batch.
      if (Buffer.byteLength(after, 'utf8') > 8 * 1024 * 1024 || after.includes('\0')) throw new HarnessError('INVALID_CONTENT', 'Expected UTF-8 text up to 8 MiB without NUL');
      return { path: file.path, before, after };
    });
    const checkSpecs = typeof a.checks === 'string' ? host.checks(a.checks) : a.checks ?? [];
    if (!files.length && !checkSpecs.length) throw new HarnessError('INVALID_CHANGE', 'Provide files or verification checks');
    const commands = checkSpecs.map(check => ({ ...check, cwd: w.path(check.cwd, true) }));
    const checksRef = commands.length ? (typeof a.checks === 'string' ? a.checks : host.store.artifact(host.session.id,'verification commands',JSON.stringify(checkSpecs)).id) : null;
    if (a.task_state) {
      host.saveTaskState(taskState!);
      host.store.saveSession(host.session);
    }
    for (const file of files) if (file.before === null) {
      const parent = w.relative(file.path).split('/').slice(0, -1).join('/');
      if (parent) w.mkdir(parent, true);
    }
    host.changes.applyContents(files);
    const checks: Array<Awaited<ReturnType<typeof runCommand>>> = [];
    for (const check of commands) {
      let result: Awaited<ReturnType<typeof runCommand>>;
      try { result = await runCommand(check.executable, check.args, check.cwd, check.timeout_ms ?? 30000, signal); }
      catch (error) { result = { exitCode: null, signal: null, stdout: '', stderr: error instanceof Error ? error.message : String(error), timedOut: false, aborted: signal?.aborted === true, outputLimitReached: false }; }
      checks.push(result);
      if (result.exitCode !== 0 || result.aborted || result.timedOut || result.outputLimitReached) break;
    }
    const receipts = files.map(file => {
      const path = w.relative(file.path);
      const actual = w.read(file.path);
      const version = { hash: actual.hash, versionRef: 'v:' + actual.hash.slice(0, 12) };
      if (file.before === null && actual.text === file.after) return { path, ...version, created: true, matchesRequestedContent: true };
      const fullDiff = createTwoFilesPatch(`a/${path}`, `b/${path}`, file.before ?? '', actual.text, '', '', { context: 2 });
      return { path, ...version, matchesRequestedContent: actual.text === file.after, diff: fullDiff, diffTruncated: false, ...(actual.text !== file.after ? { changedDuringChecks: true } : {}) };
    });
    const verification = !commands.length ? 'not_run' : checks.length === commands.length && checks.every(c => c.exitCode === 0 && !c.aborted && !c.timedOut && !c.outputLimitReached) ? 'passed' : 'failed';
    const completedPlanItems = verification === 'passed' && receipts.every(file => file.matchesRequestedContent) ? [...completionIds] : [];
    if (completedPlanItems.length) {
      for (const item of host.session.state.plan) if (completionIds.has(item.id)) item.status = 'done';
      host.store.event(host.session.id, 'task_state', host.session.state);
    }
    return { files: receipts, checks, checksSkipped: commands.length - checks.length, verification,
      ...(checksRef ? {checksRef} : {}),
      ...(a.task_state ? {taskStateSaved:true} : {}),
      ...(completionIds.size ? { completedPlanItems } : {}) };
  });
  add('changes_list', 'List recorded file changes and their recovery status for this session.', { limit: pageNumber(1, 100) }, a => host.store.changes(host.session.id, a.limit ?? 30).map(change => ({ id: change.id, operation: change.operation, status: change.status, paths: change.files.map(file => file.path), createdAt: change.createdAt })));
  add('change_read', 'Read a recorded change with its unified diff and before/after evidence IDs.', { id: z.string() }, a => host.changes.diff(a.id));
  if (host.enabled('filesystem')) add('change_undo', 'Undo a recorded text-file change only if all current files still match its after versions. Never overwrites external changes.', { id: z.string() }, a => host.changes.undo(a.id));
});
