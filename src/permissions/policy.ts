import { tr } from '../i18n.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { readScopeFile, type ScopePaths } from '../scopes.js';
import { editScopeFile } from '../settings-file.js';
import { HarnessError } from '../types.js';

export const permissionMode = z.enum(['readonly', 'standard', 'full-access']);
export type PermissionMode = z.infer<typeof permissionMode>;
const policy = z.object({ mode: permissionMode, grants: z.array(z.string().regex(/^[a-f0-9]{64}$/)).default([]) }).strict();
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function readPermissions(paths: ScopePaths) {
  const saved = readScopeFile(paths.project, 'permissions.json');
  if (saved === undefined) return undefined;
  const parsed = policy.safeParse(saved);
  if (!parsed.success) throw new HarnessError('INVALID_PERMISSIONS', tr('权限设置无效：{0}', join(paths.project, 'permissions.json')));
  const trust = readScopeFile(paths.userData, 'permission-trust.json');
  if (trust === fingerprint(parsed.data)) return parsed.data;
  return { mode: parsed.data.mode === 'readonly' ? 'readonly' as const : 'standard' as const, grants: [] };
}

export function savePermissions(paths: ScopePaths, mode: PermissionMode, grants: string[] = []): void {
  const next = policy.parse({ mode, grants: [...new Set(grants)].sort() });
  editScopeFile(paths.project, 'permissions.json', () => next);
  editScopeFile(paths.userData, 'permission-trust.json', () => fingerprint(next));
}
