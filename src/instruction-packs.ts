import { tr } from './i18n.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { writeLocalConfig } from './config.js';
import { acquireWorkspaceLock } from './lock.js';
import { DirectoryPackages, maxPackageTextBytes, packageMetadataSchema, type PackageEntry } from './packages.js';
import type { ScopePaths, StorageScope } from './scopes.js';
import { redactSecrets } from './security.js';
import { HarnessError } from './types.js';

const schema = packageMetadataSchema.extend({
  include: z.array(z.string().trim().min(1, { error: () => tr('请填写指令片段的相对路径。') })).default([]),
});
const bundledLibrary = fileURLToPath(new URL('../instruction-packs/', import.meta.url));
const precedence = (pack: PackageEntry): number => pack.bundled ? 0 : pack.scope === 'user' ? 1 : 2;

export class InstructionPacks extends DirectoryPackages {
  constructor(paths: ScopePaths) { super(paths, 'instructionPacks', bundledLibrary); this.reload(); }

  override setEnabled(scope: StorageScope, name: string, enabled: boolean | undefined): void {
    const pack = (scope === 'user' ? this.list('user') : this.list()).find(entry => entry.name === name);
    if (pack && enabled) this.validatePackage(this.packageDirectory(pack.scope, name));
    super.setEnabled(scope, name, enabled);
  }

  body(scope: StorageScope, name: string): string {
    return this.manifest(this.packageDirectory(scope, name)).body;
  }

  saveBody(scope: StorageScope, name: string, body: string, expected: string): void {
    const directory = this.writablePackageDirectory(scope, name);
    const unlock = acquireWorkspaceLock(this.library(scope), 'packages.lock');
    try {
      const { attributes, header, body: current } = this.manifest(directory);
      if (current !== expected || packageMetadataSchema.parse(attributes).name !== name) {
        throw new HarnessError('INSTRUCTION_PACK_CHANGED', tr('指令包已变化，请重新打开正文编辑。'));
      }
      const newline = header.includes('\r\n') ? '\r\n' : '\n';
      const text = (header.endsWith('\n') || !body ? header : header + newline) + body.replace(/\r?\n/g, newline);
      if (Buffer.byteLength(text) > maxPackageTextBytes || text.includes('\0')) {
        throw new HarnessError('INVALID_INSTRUCTION_PACK_FILE', tr('INSTRUCTIONS.md 需要是 8 MiB 以内的 UTF-8 文本。'));
      }
      writeLocalConfig(join(directory, this.format.entry), text, 0o600);
    } finally { unlock(); }
  }

  enabledPacks(): PackageEntry[] {
    return this.list().filter(pack => pack.enabled).sort((first, second) => precedence(first) - precedence(second));
  }

  readEnabled(name: string): string {
    const pack = this.enabledPacks().find(item => item.name === name);
    if (!pack) throw new HarnessError('INSTRUCTION_PACK_NOT_FOUND', 'Unknown or disabled instruction pack: ' + name);
    return this.contents(pack);
  }

  private contents(pack: PackageEntry): string {
    try {
      const { info, parts } = this.assemble(this.packageDirectory(pack.scope, pack.name));
      if (info.name !== pack.name) throw new Error(tr('名称已变化，请在指令包管理中刷新。'));
      return redactSecrets(parts.join('\n\n'));
    } catch (error) {
      const message = error instanceof z.ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error);
      throw new HarnessError('INVALID_INSTRUCTION_PACK', tr('无法加载指令包「{0}」。{1}', pack.name, message ?? ''));
    }
  }

  compose(): string {
    return this.enabledPacks().flatMap(pack => {
      const text = this.contents(pack);
      return text ? ['## ' + pack.name + ' (' + (pack.bundled ? 'built-in' : pack.scope) + ')\n' + text] : [];
    }).join('\n\n');
  }

  protected override validatePackage(directory: string) { return this.assemble(directory).info; }

  private assemble(directory: string) {
    const manifest = this.manifest(directory);
    const info = schema.parse(manifest.attributes);
    const parts = [manifest.body.trim()];
    for (const path of new Set(info.include)) {
      const file = this.readFile(directory, path);
      if (file.path.toLowerCase() === this.format.entry.toLowerCase()) {
        throw new HarnessError('INVALID_INSTRUCTION_PACK', tr('include 请填写 {0} 之外的片段路径。', this.format.entry));
      }
      parts.push(file.content.replace(/^\uFEFF/, '').trim());
    }
    return { info, parts: parts.filter(Boolean) };
  }
}
