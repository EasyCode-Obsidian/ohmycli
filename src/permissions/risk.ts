import { tr } from '../i18n.js';
import { createTwoFilesPatch } from 'diff';
import type { Workspace } from '../workspace.js';
import type { Risk } from './manager.js';
import { WORKSPACE_WRITE_TOOLS } from '../prompts.js';

const automatic = new Set(['file_read', 'path_stat', 'directory_list', 'file_search', 'memory_read', 'memory_search', 'memory_retire', 'memory_save',
  'askUserQuestion', 'tools_discover', 'history_read', 'artifact_read', 'changes_list', 'change_read', 'git_status', 'git_diff', 'skill_list', 'skill_read', 'tools_enable', 'background_list',
  'background_status', 'task_update', 'context_release', 'context_checkpoint']);

export function needsPermission(name: string): boolean { return !automatic.has(name); }

type Change = Partial<Edit> & { path: string; content?: string | null; patch?: string; edits?: Edit[]; text?: string };
type Edit = { old_text?: string; new_text: string; expected_count?: number; start_line?: number; delete_count?: number };
const maxDiffSize = 200_000;
const maxPreviewSize = 16_000;

function preview(text: string): string {
  if (text.length <= maxPreviewSize) return text;
  return tr('{0}\n… 预览已截断，另有 {1} 个字符。', text.slice(0, maxPreviewSize), text.length - maxPreviewSize);
}

function diff(workspace: Workspace, name: string, change: Change): string {
  const raw = () => preview(JSON.stringify(change, null, 2));
  if (change.patch) return preview(change.patch);
  let before = '';
  if (name !== 'file_create') {
    try { before = workspace.read(change.path).text; }
    catch { if (typeof change.content !== 'string') return raw(); }
  }
  if (before.length > maxDiffSize || (change.content?.length ?? 0) > maxDiffSize) return raw();
  let after = change.content ?? before;
  const edits: Edit[] = change.edits ?? [{ ...change, new_text: change.new_text ?? change.text ?? '' }];
  for (const edit of edits) {
    if (edit.old_text) {
      const parts = after.split(edit.old_text);
      if (parts.length - 1 !== edit.expected_count || after.length + edit.expected_count * (edit.new_text.length - edit.old_text.length) > maxDiffSize) return raw();
      after = parts.join(edit.new_text);
    } else if (edit.start_line) {
      const lines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      const start = edit.start_line - 1;
      if (start + (edit.delete_count ?? 0) > lines.length || edit.new_text.length > maxDiffSize) return raw();
      after = lines.slice(0, start).join('') + edit.new_text + lines.slice(start + (edit.delete_count ?? 0)).join('');
      if (after.length > maxDiffSize) return raw();
    }
  }
  if (name === 'file_delete') after = '';
  const patch = createTwoFilesPatch(change.path, change.path, before, after, '', '', { context: 2, timeout: 60 });
  return patch ? preview(patch) : raw();
}

export function classify(workspace: Workspace, name: string, args: Record<string, unknown>, server?: { label: string; fingerprint: string }): Risk {
  const files = (Array.isArray(args.files) ? args.files : typeof args.path === 'string' ? [args] : []) as Change[];
  const paths = files.map(file => workspace.relative(file.path));
  if (typeof args.destination === 'string') paths.push(workspace.relative(args.destination));
  const changes = WORKSPACE_WRITE_TOOLS.has(name) && paths.length > 0;
  const commands = name === 'command_run' || name === 'background_start' ? [args] : Array.isArray(args.checks) ? args.checks : [];
  for (const command of commands) workspace.path(command.cwd, true);
  const scope = changes ? { paths, checks: commands, recursive: args.recursive } : { args, server: server?.fingerprint };
  return { name, scope, exact: args, preview: () => {
    const title = [name, ...paths.map(path => JSON.stringify(path)), server?.label].filter(Boolean).join(' · ');
    const details = commands.map(command => tr('命令（系统用户权限） · {0}\n{1}', JSON.stringify(command.cwd), JSON.stringify([command.executable, ...command.args])));
    if (changes && !['directory_create', 'directory_delete', 'directory_move', 'file_move', 'file_copy'].includes(name)) {
      details.push(...files.map(file => diff(workspace, name, file)));
    } else if (!commands.length) details.push(JSON.stringify(args, null, 2));
    return { title, detail: details.join('\n') };
  } };
}
