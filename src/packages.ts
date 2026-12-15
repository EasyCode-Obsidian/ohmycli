import { tr, localized } from './i18n.js';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { cp, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { editScopeFile } from './config.js';
import { acquireWorkspaceLock } from './lock.js';
import { ensureScopeDirectory, insideDirectory, readScopeFile, type ScopePaths, type StorageScope } from './scopes.js';
import { HarnessError } from './types.js';

export const packageMetadataSchema = z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, { error: () => tr('名称使用小写字母、数字、连字符或下划线。') }),
  description: z.string().trim().min(1, { error: () => tr('请填写用途说明。') }) });
const settingsSchema = z.record(z.string(), z.unknown());
const enablement = z.record(z.string(), z.boolean()).default({});
const requireHere = createRequire(import.meta.url);
export const maxPackageTextBytes = 8 * 1024 * 1024;
const stageName = '.staging';
const trashName = '.trash';

export const packageFormats = localized(() => ({
  skills: { label: tr('技能包'), library: 'skills', entry: 'SKILL.md', settingsKey: 'skills', code: 'SKILL', prefix: 'skill-',
    defaultEnabled: true, folders: ['references', 'scripts', 'assets'] },
  instructionPacks: { label: tr('指令包'), library: 'instruction-packs', entry: 'INSTRUCTIONS.md', settingsKey: 'packs', code: 'INSTRUCTION_PACK', prefix: 'pack-',
    defaultEnabled: false, folders: ['rules'] },
} as const));
export type PackageKind = keyof ReturnType<typeof packageFormats>;
export type PackageMetadata = z.infer<typeof packageMetadataSchema>;
interface InstalledPackage extends PackageMetadata { directory: string; scope: StorageScope; bundled?: true }
export interface PackageEntry extends InstalledPackage { enabled: boolean }
export interface ArchivedPackage { id: string; label: string; removedAt: Date }

function cleanupStage(stageRoot: string, stage: string): void {
  const actual = realpathSync(stage);
  if (relative(stage, actual) || relative(stageRoot, dirname(actual))) {
    throw new HarnessError('INVALID_PACKAGE_PATH', tr('包的暂存目录已变化。'));
  }
  rmSync(actual, { recursive: true, force: true });
}

export abstract class DirectoryPackages {
  private packages: Record<StorageScope, Map<string, InstalledPackage>> = { user: new Map(), project: new Map() };
  private settings: Record<StorageScope, Record<string, boolean>> = { user: {}, project: {} };
  protected effective = new Map<string, PackageEntry>();
  readonly issues: string[] = [];

  protected constructor(readonly paths: ScopePaths, readonly kind: PackageKind, private readonly bundledLibrary?: string) {}
  protected get format() { return packageFormats()[this.kind]; }
  private get settingsFile(): string { return `${this.format.library}.json`; }

  private readSettings(value: unknown): Record<string, boolean> {
    return enablement.parse(settingsSchema.parse(value ?? {})[this.format.settingsKey]);
  }

  protected manifest(directory: string) {
    const text = this.readText(join(directory, this.format.entry));
    const match = /^\uFEFF?---[\t ]*\r?\n([\s\S]*?)\r?\n---[\t ]*(?:\r?\n|$)/.exec(text);
    if (!match) throw new HarnessError(`INVALID_${this.format.code}_FILE`, tr('{0} 需要包含 name 和 description 的 YAML 头部。', this.format.entry));
    const yaml = requireHere('yaml') as typeof import('yaml');
    return { attributes: yaml.parse(match[1]!, { maxAliasCount: 20 }) as unknown, header: match[0], body: text.slice(match[0].length) };
  }

  private metadata(directory: string): PackageMetadata {
    return packageMetadataSchema.parse(this.manifest(directory).attributes);
  }

  protected validatePackage(directory: string): PackageMetadata { return this.metadata(directory); }

  reload(): void {
    this.issues.length = 0;
    for (const scope of ['user', 'project'] as const) {
      const directory = this.paths[scope];
      try { this.settings[scope] = this.readSettings(readScopeFile(directory, this.settingsFile)); }
      catch (error) { this.settings[scope] = {}; this.issues.push(`${join(directory, this.settingsFile)}  ${error instanceof Error ? error.message : String(error)}`); }
      const local = this.readLibrary(this.library(scope), scope);
      this.packages[scope] = scope === 'user' && this.bundledLibrary
        ? new Map([...this.readLibrary(this.bundledLibrary, scope, true), ...local]) : local;
    }
    this.resolve();
  }

  private readLibrary(library: string, scope: StorageScope, bundled = false): Map<string, InstalledPackage> {
    const packages = new Map<string, InstalledPackage>();
    const folder = lstatSync(library, { throwIfNoEntry: false });
    if (!folder?.isDirectory()) {
      if (folder) this.issues.push(tr('{0}  {1}目录必须是普通目录。', library, this.format.label));
      return packages;
    }
    for (const entry of readdirSync(library, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === stageName || entry.name === trashName) continue;
      const root = join(library, entry.name);
      const path = join(root, this.format.entry);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
      try {
        const info = this.metadata(root);
        if (packages.has(info.name)) throw new Error(tr('同一目录内有重复{0}「{1}」。', this.format.label, info.name));
        packages.set(info.name, { ...info, directory: root, scope, ...(bundled ? { bundled: true } : {}) });
      } catch (error) { this.issues.push(`${path}  ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); }
    }
    return packages;
  }

  list(scope?: StorageScope): PackageEntry[] {
    if (scope === 'user') return [...this.packages.user.values()].map(pack => ({ ...pack, enabled: this.setting('user', pack.name) ?? pack.bundled ?? this.format.defaultEnabled }));
    return [...this.effective.values()]
      .filter(pack => !scope || pack.scope === scope || this.setting(scope, pack.name) !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  hasOverride(scope: StorageScope, name: string): boolean { return this.setting(scope, name) !== undefined; }

  setEnabled(scope: StorageScope, name: string, enabled: boolean | undefined): void {
    const pack = scope === 'user' ? this.packages.user.get(name) : this.effective.get(name);
    if (!pack) throw new HarnessError(`${this.format.code}_NOT_FOUND`, tr('此范围没有{0}「{1}」。', this.format.label, name));
    const directory = this.paths[scope];
    editScopeFile(directory, this.settingsFile, current => {
      const entries = new Map(Object.entries(this.readSettings(current)));
      if (enabled === undefined) entries.delete(name);
      else entries.set(name, enabled);
      return { [this.format.settingsKey]: Object.fromEntries(entries) };
    });
    this.reload();
  }

  library(scope: StorageScope): string { return join(this.paths[scope], this.format.library); }

  createPackage(scope: StorageScope, input: PackageMetadata, body = `# ${input.name}\n`): string {
    const info = packageMetadataSchema.parse(input);
    const stage = this.stage(scope);
    const folder = join(stage.directory, 'package');
    try {
      const yaml = requireHere('yaml') as typeof import('yaml');
      mkdirSync(folder);
      writeFileSync(join(folder, this.format.entry), `---\n${yaml.stringify(info)}---\n\n${body}`, { flag: 'wx', mode: 0o600 });
      for (const resource of this.format.folders) mkdirSync(join(folder, resource));
      this.validatePackage(folder);
      this.install(scope, folder, info.name, info.name);
      return info.name;
    } finally { cleanupStage(stage.root, stage.directory); }
  }

  async importPackage(scope: StorageScope, source: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) {
      throw new HarnessError(`INVALID_${this.format.code}_PATH`, tr('请选择包含 {0} 的{1}文件夹。', this.format.entry, this.format.label));
    }
    const directory = realpathSync(source);
    const { name } = this.metadata(directory);
    this.requireVacant(scope, name, name);
    const stage = this.stage(scope);
    const copy = join(stage.directory, 'package');
    try {
      if (insideDirectory(directory, stage.directory)) throw new HarnessError(`INVALID_${this.format.code}_PATH`, tr('请选择单个{0}文件夹。', this.format.label));
      await cp(directory, copy, { recursive: true, errorOnExist: true, force: false, filter: async (file) => {
        signal?.throwIfAborted();
        const entry = await lstat(file);
        if (!entry.isDirectory() && !entry.isFile()) {
          throw new HarnessError(`INVALID_${this.format.code}_PATH`, tr('{0}中的 {1} 需要是普通文件或文件夹。', this.format.label, relative(directory, file)));
        }
        return true;
      } });
      signal?.throwIfAborted();
      if (this.validatePackage(copy).name !== name) throw new HarnessError(`${this.format.code}_CHANGED`, tr('{0}在导入时发生了变化，请重新导入。', this.format.label));
      this.install(scope, copy, name, name);
      return name;
    } finally { cleanupStage(stage.root, stage.directory); }
  }

  packageDirectory(scope: StorageScope, name: string): string {
    const local = this.packages[scope].get(name);
    if (!local) throw new HarnessError(`${this.format.code}_NOT_FOUND`, tr('此范围没有{0}「{1}」。', this.format.label, name));
    const folders = local.bundled ? [dirname(local.directory), local.directory] : [this.paths[scope], this.library(scope), local.directory];
    for (const folder of folders) {
      if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new HarnessError(`${this.format.code}_CHANGED`, tr('{0}目录已变化，请刷新后重新操作。', this.format.label));
    }
    return local.directory;
  }

  protected writablePackageDirectory(scope: StorageScope, name: string): string {
    if (this.packages[scope].get(name)?.bundled) {
      throw new HarnessError('BUILTIN_PACKAGE', tr('内置{0}可在设置中停用，或导入同名包覆盖。', this.format.label));
    }
    return this.packageDirectory(scope, name);
  }

  archivePackage(scope: StorageScope, name: string): void {
    const source = this.writablePackageDirectory(scope, name);
    const library = this.library(scope);
    const unlock = acquireWorkspaceLock(library, 'packages.lock');
    try {
      if (this.metadata(source).name !== name) throw new HarnessError(`${this.format.code}_CHANGED`, tr('{0}已变化，请刷新后重新操作。', this.format.label));
      const trash = join(library, trashName);
      ensureScopeDirectory(trash);
      const record = mkdtempSync(join(trash, this.format.prefix));
      try { renameSync(source, join(record, basename(source))); }
      catch (error) { rmdirSync(record); throw error; }
      this.reload();
    } finally { unlock(); }
  }

  archived(scope: StorageScope): ArchivedPackage[] {
    const trash = join(this.library(scope), trashName);
    if (!lstatSync(trash, { throwIfNoEntry: false })?.isDirectory()) return [];
    return readdirSync(trash, { withFileTypes: true }).flatMap(record => {
      if (!record.isDirectory() || !record.name.startsWith(this.format.prefix)) return [];
      const folder = join(trash, record.name);
      const child = readdirSync(folder, { withFileTypes: true }).find(entry => entry.isDirectory());
      return child ? [{ id: record.name, label: child.name, removedAt: lstatSync(folder).mtime }] : [];
    }).sort((a, b) => b.removedAt.getTime() - a.removedAt.getTime());
  }

  restorePackage(scope: StorageScope, id: string): string {
    const record = this.archived(scope).find(entry => entry.id === id);
    if (!record) throw new HarnessError(`${this.format.code}_NOT_FOUND`, tr('此{0}已恢复或移走。', this.format.label));
    const folder = join(this.library(scope), trashName, record.id);
    const source = join(folder, record.label);
    const { name } = this.metadata(source);
    this.install(scope, source, name, record.label);
    rmdirSync(folder);
    return name;
  }

  private ensureLibrary(scope: StorageScope): string {
    const library = this.library(scope);
    ensureScopeDirectory(this.paths[scope]);
    ensureScopeDirectory(library);
    return library;
  }

  private stage(scope: StorageScope) {
    const root = join(realpathSync(this.ensureLibrary(scope)), stageName);
    ensureScopeDirectory(root);
    return { root, directory: mkdtempSync(join(root, this.format.prefix)) };
  }

  private requireVacant(scope: StorageScope, name: string, folder: string): string {
    const target = join(this.library(scope), folder);
    const existing = this.packages[scope].get(name);
    if (existing && !existing.bundled || lstatSync(target, { throwIfNoEntry: false })) {
      throw new HarnessError(`${this.format.code}_EXISTS`, tr('此范围已有「{0}」{1}或同名文件夹。', name, this.format.label));
    }
    return target;
  }

  private install(scope: StorageScope, source: string, name: string, folder: string): void {
    const library = this.ensureLibrary(scope);
    const unlock = acquireWorkspaceLock(library, 'packages.lock');
    try {
      this.reload();
      const target = this.requireVacant(scope, name, folder);
      const actualRoot = realpathSync(library);
      const actual = realpathSync(source);
      const holdingArea = relative(actualRoot, dirname(dirname(actual)));
      if (holdingArea !== stageName && holdingArea !== trashName) {
        throw new HarnessError(`INVALID_${this.format.code}_PATH`, tr('{0}需要位于所选范围的包库中。', this.format.label));
      }
      // Keep the staging directory for cleanup and publish the package with a single rename.
      renameSync(actual, target);
      this.reload();
    } finally { unlock(); }
  }

  protected readFile(directory: string, path: string) {
    const requested = resolve(directory, path);
    if (isAbsolute(path) || path.includes('\0') || (process.platform === 'win32' && path.includes(':')) || !insideDirectory(directory, requested)) {
      throw new HarnessError('INVALID_PATH', tr('请使用{0}目录内的相对路径。', this.format.label));
    }
    const actual = realpathSync(requested);
    if (!insideDirectory(realpathSync(directory), actual)) throw new HarnessError('INVALID_PATH', tr('{0}引用路径需要留在其目录内。', this.format.label));
    return { path: relative(directory, requested).replaceAll('\\', '/'), content: this.readText(actual) };
  }

  private readText(path: string): string {
    const info = lstatSync(path, { throwIfNoEntry: false });
    const code = `INVALID_${this.format.code}_FILE`;
    if (!info?.isFile() || info.size > maxPackageTextBytes) throw new HarnessError(code, tr('{0} 需要是 8 MiB 以内的普通文本文件。', basename(path)));
    const bytes = readFileSync(path);
    try {
      if (bytes.includes(0)) throw new Error();
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { throw new HarnessError(code, tr('{0} 需要使用 UTF-8 文本。', basename(path))); }
  }

  private resolve(): void {
    const packages = new Map([...this.packages.user, ...this.packages.project]);
    this.effective = new Map([...packages].map(([name, pack]) => [name, {
      ...pack, enabled: this.setting('project', name) ?? (pack.scope === 'user' ? this.setting('user', name) : undefined) ?? pack.bundled ?? this.format.defaultEnabled,
    }]));
  }

  private setting(scope: StorageScope, name: string): boolean | undefined {
    return Object.hasOwn(this.settings[scope], name) ? this.settings[scope][name] : undefined;
  }

}
