import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { acquireWorkspaceLock } from './lock.js';
import { ensureScopeDirectory, readScopeFile } from './scopes.js';

export function editScopeFile(directory: string, name: string, update: (current: unknown) => unknown): void {
  ensureScopeDirectory(directory);
  const unlock = acquireWorkspaceLock(directory, name + '.lock');
  try {
    const next = update(readScopeFile(directory, name));
    writeLocalConfig(resolve(directory, name), JSON.stringify(next, null, 2) + '\n', 0o600);
  } finally { unlock(); }
}

export function writeLocalConfig(path: string, text: string, mode = 0o666): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: 'wx', mode });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
