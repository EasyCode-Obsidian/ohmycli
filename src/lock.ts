import { tr } from './i18n.js';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HarnessError } from './types.js';

export function acquireWorkspaceLock(directory: string, filename = 'run.lock'): () => void {
  const path = join(directory, filename);
  const owner = randomUUID();
  if (existsSync(path)) {
    let pid: number;
    try { pid = (JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid; }
    catch { throw new HarnessError('WORKSPACE_LOCKED', tr('无法读取锁文件：{0}', path)); }
    if (!Number.isSafeInteger(pid) || pid < 1) throw new HarnessError('WORKSPACE_LOCKED', tr('锁文件无效：{0}', path));
    let alive = true;
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
    if (alive) throw new HarnessError('WORKSPACE_LOCKED', `Another ohmycli process holds ${path} (PID ${pid})`);
    unlinkSync(path);
  }
  writeFileSync(path, JSON.stringify({ pid: process.pid, owner }), { flag: 'wx' });
  return () => {
    if (!existsSync(path)) return;
    try { if ((JSON.parse(readFileSync(path, 'utf8')) as { owner: string }).owner === owner) unlinkSync(path); } catch { /* Never remove a lock we cannot identify. */ }
  };
}
