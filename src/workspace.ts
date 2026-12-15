import { existsSync, lstatSync, realpathSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync, unlinkSync, linkSync, mkdirSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { resolve, relative, isAbsolute, join, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, type Store } from './store.js';
import { HarnessError } from './types.js';
import { ensureScopeDirectory, insideDirectory } from './scopes.js';
import ignore from 'ignore';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const BLOCKED = new Set(['.ohmycli', '.git']);
const SKIP_SEARCH = new Set(['node_modules', 'dist', 'build', 'coverage', '.venv', 'vendor']);

export function excludedFromDiscovery(path: string): boolean {
  return path.split('/').some(part => SKIP_SEARCH.has(part) || /^(?:\.|(?:credentials?|secrets?|private|tokens?|passwords?|api[_-]?keys?)(?:[._-]|$))|\.(?:pem|key)$/i.test(part));
}

export class Workspace {
  readonly root: string;
  private readonly userDirectory: string | undefined;
  private readonly trashRoot: string;
  private hashCache = new Map<string, { signature: string; hash: string }>();
  private guidanceCache = new Map<string, { text: string; hash: string; bytes: number }>();
  constructor(root: string, store?: Pick<Store, 'locations' | 'scope'>) {
    this.root = realpathSync(root);
    this.userDirectory = store?.locations.user;
    // Trash stays on the working tree's volume so removal and restore are atomic renames.
    const trash = join(this.root, '.ohmycli', 'trash');
    this.trashRoot = store?.scope === 'user' ? join(trash, 'user') : trash;
  }
  path(input: string, allowRoot = false): string {
    if (!input || input.includes('\0') || isAbsolute(input) || /^[a-z]:/i.test(input) || input.startsWith('\\')) {
      throw new HarnessError('INVALID_PATH', 'Use a workspace-relative path');
    }
    const parts = input.replaceAll('\\', '/').split('/').filter(part => part !== '' && part !== '.');
    for (const part of parts) {
      if (part === '..' || BLOCKED.has(part.toLowerCase()) || /[:<>"|?*]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
        throw new HarnessError('INVALID_PATH', `Forbidden path component: ${part}`);
      }
    }
    const target = resolve(this.root, ...parts);
    if (this.userDirectory && insideDirectory(this.userDirectory, target)) throw new HarnessError('INVALID_PATH', '用户级存储由 CLI 管理。');
    const rel = relative(this.root, target);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || (!allowRoot && !rel)) {
      throw new HarnessError('OUTSIDE_WORKSPACE', 'Operation must target a path inside the workspace');
    }
    let current = this.root;
    for (const part of parts) {
      current = join(current, part);
      try {
        if (lstatSync(current).isSymbolicLink()) throw new HarnessError('SYMLINK_BLOCKED', 'Symlinks and junctions are not followed');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return target;
  }
  /** True when the workspace root or one of its ancestors contains a Git directory or worktree file. */
  isGitRepository(): boolean {
    for (let directory = this.root; ; directory = dirname(directory)) {
      if (existsSync(join(directory, '.git'))) return true;
      if (dirname(directory) === directory) return false;
    }
  }
  relative(input: string): string { return relative(this.root, this.path(input, true)).replaceAll('\\', '/') || '.'; }
  guidanceFor(path: string): Array<{ path: string; hash: string; text: string }> {
    const target = this.path(path, true);
    let directory = existsSync(target) && statSync(target).isDirectory() ? target : dirname(target);
    const folders: string[] = [];
    while (directory === this.root || !relative(this.root, directory).startsWith('..')) {
      folders.unshift(directory);
      if (directory === this.root) break;
      directory = dirname(directory);
    }
    const result: Array<{ path: string; hash: string; text: string }> = [];
    for (const folder of folders) {
      const filename = join(folder, 'AGENTS.md');
      if (!existsSync(filename)) continue;
      const rel = relative(this.root, filename).replaceAll('\\', '/');
      const file = this.readGuidance(rel);
      result.push({ path: rel, hash: file.hash, text: file.text });
    }
    return result;
  }
  readGuidance(path: string): { text: string; hash: string; bytes: number } {
    const cached = this.guidanceCache.get(path);
    // fileHash still validates the path, symlinks and nanosecond filesystem version.
    if (cached && this.fileHash(path) === cached.hash) return cached;
    const file = this.read(path);
    if (this.guidanceCache.size >= 32) this.guidanceCache.delete(this.guidanceCache.keys().next().value!);
    if (file.bytes <= 65536) this.guidanceCache.set(path, file);
    return file;
  }
  read(path: string): { text: string; hash: string; bytes: number } {
    const target = this.path(path);
    const info = statSync(target);
    if (!info.isFile()) throw new HarnessError('NOT_FILE', `${path} is not a file`);
    if (info.size > MAX_FILE_BYTES) throw new HarnessError('FILE_TOO_LARGE', `Text tools support files up to ${MAX_FILE_BYTES} bytes`);
    const bytes = readFileSync(target);
    if (bytes.includes(0)) throw new HarnessError('BINARY_FILE', 'Text tools do not modify binary files');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new HarnessError('INVALID_ENCODING', 'Only UTF-8 text is supported; the original file was preserved'); }
    return { text, hash: digest(bytes), bytes: bytes.length };
  }
  fileHash(path: string): string | null {
    try {
      const target = this.path(path);
      const stat = statSync(target, { bigint: true });
      const signature = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
      const cached = this.hashCache.get(target);
      if (cached?.signature === signature) return cached.hash;
      const hash = this.read(path).hash;
      this.hashCache.set(target, { signature, hash });
      return hash;
    } catch { return null; }
  }
  checkHash(path: string, expected: string): { text: string; hash: string; bytes: number } {
    const current = this.read(path);
    if (current.hash !== expected) throw new HarnessError('VERSION_CONFLICT', 'File changed since it was read; read it again before modifying');
    return current;
  }
  write(path: string, content: string, expected: string | null): { path: string; hash: string; bytes: number } {
    const target = this.path(path);
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.length > MAX_FILE_BYTES || bytes.includes(0)) throw new HarnessError('INVALID_CONTENT', 'Expected UTF-8 text up to 8 MiB without NUL');
    if (expected === null && existsSync(target)) throw new HarnessError('ALREADY_EXISTS', `${path} already exists`);
    if (expected !== null) this.checkHash(path, expected);
    const temporary = join(dirname(target), `.ohmycli-write-${randomUUID()}.tmp`);
    const mode = expected === null ? 0o666 : statSync(target).mode;
    const fd = openSync(temporary, 'wx', mode);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    try {
      this.path(path);
      if (expected === null) {
        // Link publishes a fully written file and fails if a competing writer created the destination.
        linkSync(temporary, target);
      } else {
        this.checkHash(path, expected);
        renameSync(temporary, target);
      }
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return { path: this.relative(path), hash: digest(bytes), bytes: bytes.length };
  }
  searchIgnore() {
    const ignored = ignore().add(['.env', '.env.*', '*.pem', '*.key']);
    if (existsSync(join(this.root, '.gitignore'))) ignored.add(this.read('.gitignore').text);
    return ignored;
  }
  walk(path = '.', recursive = true, limit = 10000, searchMode = false, indexMode = false): Array<{ path: string; type: 'file' | 'directory'; bytes: number }> {
    const root = this.path(path, true);
    const result: Array<{ path: string; type: 'file' | 'directory'; bytes: number }> = [];
    const ignored = searchMode ? this.searchIgnore() : null;
    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (indexMode && excludedFromDiscovery(entry.name)) continue;
        if (BLOCKED.has(entry.name.toLowerCase()) || (searchMode && SKIP_SEARCH.has(entry.name))) continue;
        const absolute = join(directory, entry.name);
        if (this.userDirectory && insideDirectory(this.userDirectory, absolute)) continue;
        const rel = relative(this.root, absolute).replaceAll('\\', '/');
        if (ignored?.ignores(rel + (entry.isDirectory() ? '/' : ''))) continue;
        if (entry.isSymbolicLink()) continue;
        this.path(rel);
        if (!entry.isDirectory() && !entry.isFile()) continue;
        if (result.length >= limit) throw new HarnessError('SCAN_LIMIT', `Directory scan exceeds ${limit} entries; narrow the path`);
        result.push({ path: rel, type: entry.isDirectory() ? 'directory' : 'file', bytes: entry.isFile() ? statSync(absolute).size : 0 });
        if (entry.isDirectory() && recursive) visit(absolute);
      }
    };
    visit(root);
    return result;
  }
  directoryHash(path: string): string {
    const target = this.path(path);
    if (!statSync(target).isDirectory()) throw new HarnessError('NOT_DIRECTORY', `${path} is not a directory`);
    const records: string[] = [];
    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const absolute = join(directory, entry.name);
        const rel = relative(this.root, absolute).replaceAll('\\', '/');
        this.path(rel); // Refuse links, protected nested state, and ambiguous Windows names before moving a tree.
        if (records.length >= 10000) throw new HarnessError('SCAN_LIMIT', 'Directory is too large for an atomic directory operation');
        if (entry.isDirectory()) { records.push(`d:${relative(target, absolute)}`); visit(absolute); }
        else if (entry.isFile()) {
          const stats = statSync(absolute);
          if (stats.size > MAX_FILE_BYTES) throw new HarnessError('FILE_TOO_LARGE', 'Directory contains a file larger than 8 MiB');
          records.push(`f:${relative(target, absolute)}:${digest(readFileSync(absolute))}`);
        } else throw new HarnessError('UNSUPPORTED_ENTRY', 'Directory contains a special filesystem entry');
      }
    };
    visit(target);
    return digest(JSON.stringify(records));
  }
  mkdir(path: string, recursive: boolean): { path: string } {
    mkdirSync(this.path(path), { recursive });
    return { path: this.relative(path) };
  }
  move(source: string, destination: string, expected: string, directory: boolean): { path: string; hash: string } {
    const src = this.path(source);
    const dst = this.path(destination);
    const hash = directory ? this.directoryHash(source) : this.checkHash(source, expected).hash;
    if (hash !== expected) throw new HarnessError('VERSION_CONFLICT', 'Directory changed since it was inspected');
    if (existsSync(dst)) throw new HarnessError('ALREADY_EXISTS', 'Destination already exists');
    if (directory && (dst === src || relative(src, dst).split(/[\\/]/)[0] !== '..' && !isAbsolute(relative(src, dst)))) {
      throw new HarnessError('INVALID_DESTINATION', 'Cannot move a directory inside itself');
    }
    renameSync(src, dst);
    return { path: this.relative(destination), hash };
  }
  remove(path: string, expected: string, directory: boolean, recursive: boolean): { originalPath: string; trashId: string; hash: string } {
    const target = this.path(path);
    const hash = directory ? this.directoryHash(path) : this.checkHash(path, expected).hash;
    if (hash !== expected) throw new HarnessError('VERSION_CONFLICT', 'Directory changed since it was inspected');
    if (directory && !recursive && readdirSync(target).length) throw new HarnessError('DIRECTORY_NOT_EMPTY', 'Set recursive=true to remove a non-empty directory');
    const base = join(this.root, '.ohmycli', 'trash');
    ensureScopeDirectory(join(this.root, '.ohmycli'));
    ensureScopeDirectory(base);
    if (this.trashRoot !== base) ensureScopeDirectory(this.trashRoot);
    const id = randomUUID();
    const metadata = join(this.trashRoot, `${id}.json`);
    writeFileSync(metadata, JSON.stringify({ path: this.relative(path), directory, hash }), { flag: 'wx' });
    try { renameSync(target, join(this.trashRoot, id)); }
    catch (error) { unlinkSync(metadata); throw error; }
    return { originalPath: this.relative(path), trashId: id, hash };
  }
  restore(id: string): { path: string } {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new HarnessError('INVALID_TRASH_ID', 'Invalid trash ID');
    const trashRoot = this.trashRoot;
    for (const target of [join(this.root, '.ohmycli'), join(this.root, '.ohmycli', 'trash'), trashRoot, join(trashRoot, id), join(trashRoot, `${id}.json`)]) {
      if (lstatSync(target).isSymbolicLink()) throw new HarnessError('SYMLINK_BLOCKED', 'Trash entry must not be a symlink');
    }
    const record = JSON.parse(readFileSync(join(trashRoot, `${id}.json`), 'utf8')) as { path: string };
    const target = this.path(record.path);
    if (existsSync(target)) throw new HarnessError('ALREADY_EXISTS', 'Restore destination already exists');
    renameSync(join(trashRoot, id), target);
    unlinkSync(join(trashRoot, `${id}.json`));
    return { path: record.path };
  }
  stat(path: string): Record<string, unknown> {
    const target = this.path(path, true);
    const info = statSync(target);
    const directory = info.isDirectory();
    return { path: this.relative(path), type: directory ? 'directory' : 'file', bytes: info.size, modifiedAt: info.mtime.toISOString(),
      hash: directory ? (target === this.root ? null : this.directoryHash(path)) : this.read(path).hash,
      name: basename(target) };
  }
}
