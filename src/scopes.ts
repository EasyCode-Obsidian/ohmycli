import { tr, localized } from './i18n.js';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HarnessError } from './types.js';

export const storageScopes = ['project', 'user'] as const;
export type StorageScope = typeof storageScopes[number];
export const scopeLabels = localized((): Record<StorageScope, string> => ({ project: tr('项目级'), user: tr('用户级') }));

export function parseScope(value: string): StorageScope {
  if (value === 'project' || value === 'user') return value;
  throw new HarnessError('INVALID_SCOPE', tr('请选择 project（项目级）或 user（用户级）。'));
}

export function userScopeDirectory(): string {
  return resolve(process.env.OHMYCLI_HOME || join(homedir(), '.ohmycli', 'user'));
}

export function insideDirectory(directory: string, path: string): boolean {
  const rel = relative(directory, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

export function scopePaths(root: string, user = userScopeDirectory()) {
  const workspace = realpathSync(root);
  const project = join(workspace, '.ohmycli');
  user = resolve(user);
  if (!relative(project, user)) throw new HarnessError('INVALID_SCOPE_PATH', tr('OHMYCLI_HOME 需要与项目的 .ohmycli 目录分开。'));
  if (insideDirectory(user, workspace)) throw new HarnessError('INVALID_SCOPE_PATH', tr('OHMYCLI_HOME 指向专用存储目录，不能包含工作区。'));
  const identity = createHash('sha256').update(workspace).digest('hex');
  return { workspace, project, user, userData: join(user, 'workspaces', identity) };
}

export type ScopePaths = ReturnType<typeof scopePaths>;

export function ensureScopeDirectory(directory: string): void {
  const existing = lstatSync(directory, { throwIfNoEntry: false });
  if (!existing) mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!(existing ?? lstatSync(directory)).isDirectory()) throw new HarnessError('UNSAFE_STATE_PATH', tr('存储目录必须是普通目录：{0}', directory));
}

export function stateDirectory(paths: ScopePaths, scope: StorageScope): string {
  return scope === 'project' ? paths.project : paths.userData;
}

export function readScopeFile(directory: string, name: string): unknown {
  const root = lstatSync(directory, { throwIfNoEntry: false });
  if (!root) return undefined;
  const path = join(directory, name);
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return undefined;
  if (!root.isDirectory() || !file.isFile()) throw new HarnessError('UNSAFE_STATE_PATH', tr('配置需要保存在普通文件中：{0}', path));
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new HarnessError('INVALID_CONFIG', tr('无法读取配置：{0}', path)); }
}
