import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import type { WorkPhase } from './types.js';
import { excludedFromDiscovery, type Workspace } from './workspace.js';

const load = createRequire(import.meta.url);
const sourceFile = /\.[cm]?[jt]sx?$/i;
const testFile = /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|[./_-])(?:spec|test|check)\./i;
type Span = { start: number; end: number };
type Link = { path: string; imported: string; local: string };
type Module = { hash: string; symbols: Map<string, Span>; imports: Link[]; dynamic: boolean };
export type CodeHint = {
  path: string; hash: string; role: 'target' | 'dependency' | 'caller' | 'test' | 'candidate'; symbol: string; span?: Span;
};
export type Lookup = { files: CodeHint[]; indexed: number; partial: boolean };

function describe(path: string, text: string, hash: string): Module {
  const { parse } = load('@babel/parser') as typeof import('@babel/parser');
  const ast = parse(text, { sourceType: 'unambiguous', attachComment: false,
    plugins: [/\.[cm]?tsx?$/i.test(path) ? 'typescript' : 'flow', 'decorators-legacy', ...(/\.(?:tsx|jsx|js)$/i.test(path) ? ['jsx' as const] : [])] });
  const symbols = new Map<string, Span>();
  const imports: Link[] = [];
  for (const statement of ast.program.body) {
    if (!statement.loc) continue;
    const span = { start: statement.loc.start.line, end: statement.loc.end.line };
    const declaration = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement;
    if (declaration?.type === 'VariableDeclaration') {
      for (const binding of declaration.declarations) {
        if (binding.id.type === 'Identifier') symbols.set(binding.id.name, span);
        const init = binding.init;
        if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.callee.name !== 'require') continue;
        const specifier = init.arguments[0];
        if (specifier?.type !== 'StringLiteral') continue;
        if (binding.id.type === 'ObjectPattern') for (const property of binding.id.properties) {
          if (property.type === 'ObjectProperty' && property.key.type === 'Identifier' && property.value.type === 'Identifier') {
            imports.push({ path: specifier.value, imported: property.key.name, local: property.value.name });
          }
        }
      }
    } else if (declaration && 'id' in declaration && declaration.id?.type === 'Identifier') {
      symbols.set(declaration.id.name, span);
    }
    if (statement.type === 'ImportDeclaration') for (const specifier of statement.specifiers) {
      const imported = specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.local.name;
      imports.push({ path: statement.source.value, imported, local: specifier.local.name });
    }
    if (statement.type === 'ExportNamedDeclaration' && statement.source) for (const specifier of statement.specifiers) {
      if (specifier.type === 'ExportSpecifier') imports.push({ path: statement.source.value, imported: specifier.local.name, local: specifier.local.name });
    }
  }
  return { hash, symbols, imports, dynamic: /\bimport\s*\(|\brequire\s*\(\s*[^'"\s]/.test(text) };
}

function resolveLink(parent: string, specifier: string, paths: Set<string>): string | undefined {
  if (!/^\.{1,2}\//.test(specifier) || /[?#%\\]/.test(specifier)) return;
  const path = posix.join(posix.dirname(parent), specifier);
  if (paths.has(path)) return path;
  const stem = path.replace(/\.([cm]?)js$/, '.$1ts');
  const matches = stem !== path ? [stem, stem + 'x'] : ['.ts', '.js', '.tsx', '.jsx', '.mjs', '.cjs'].flatMap(ext => [path + ext, path + '/index' + ext]);
  const found = matches.filter(name => paths.has(name));
  return found.length === 1 ? found[0] : undefined;
}

export function symbolsIn(query: string): string[] {
  if (query.length > 4096 || !/(?:\b(?:fix|debug|investigate|implement|update|modify|change|refactor|trace|test|verify|explain|find)\b|修复|排查|实现|更新|修改|重构|追踪|测试|验证|解释|定位|查找)/i.test(query)) return [];
  const names = [...query.matchAll(/(?<![\w$./\\])(`?)([A-Za-z_$][\w$]{2,79})\1(?![\w$/\\]|\.[a-z]+\b)/g)];
  return [...new Set(names.filter(match => match[1] || /[a-z][A-Z]|[a-z]_[a-z]/.test(match[2]!) || query[match.index + match[0].length] === '(')
    .map(match => match[2]!).filter(name => !/^(?:file_|workspace_|memory_|artifact_|history_|command_|tools_|task_|context_)/.test(name)))].slice(0, 8);
}

export class CodeIndex {
  private readonly cache = new Map<string, Module>();

  constructor(private readonly workspace: Workspace) {}

  private inspect(path: string, text: string, hash: string): Module {
    const prior = this.cache.get(path);
    if (prior?.hash === hash) return prior;
    const result = describe(path, text, hash);
    if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(path, result);
    return result;
  }

  selfContained(path: string): boolean {
    if (!sourceFile.test(path) || excludedFromDiscovery(path)) return true;
    try {
      if (statSync(this.workspace.path(path)).size > 1024) return false;
      return !/\b(?:import|require|from)\b/.test(this.workspace.read(path).text);
    } catch { return true; }
  }

  lookup(names: string[], explicit: string[], phase: WorkPhase, userNamed = false): Lookup {
    const result: Lookup = { files: [], indexed: 0, partial: false };
    if (!names.length || phase === 'report') return result;
    const anchors = explicit.filter(path => sourceFile.test(path) && !excludedFromDiscovery(path));
    if (explicit.length && !anchors.length) return result;
    let entries: Array<{ path: string; bytes: number }>;
    try { entries = this.workspace.walk('.', true, 3000, true, true).filter(entry => entry.type === 'file' && sourceFile.test(entry.path)); }
    catch {
      result.partial = true;
      if (!userNamed || anchors.length !== 1) return result;
      const path = anchors[0]!;
      try { entries = [{ path, bytes: statSync(this.workspace.path(path)).size }]; }
      catch { return result; }
    }
    const paths = new Set(entries.map(entry => entry.path));
    const files = new Map<string, { text: string; hash: string }>();
    const candidates = new Map<string, Module>();
    let remaining = 3 * 1024 * 1024;
    for (const entry of entries.sort((left, right) => Number(anchors.includes(right.path)) - Number(anchors.includes(left.path)))) {
      if (entry.bytes > 131072 || remaining < entry.bytes || files.size >= 256) { result.partial = true; continue; }
      remaining -= entry.bytes;
      try {
        const file = this.workspace.read(entry.path);
        files.set(entry.path, file);
        if (!names.some(name => file.text.includes(name))) continue;
        candidates.set(entry.path, this.inspect(entry.path, file.text, file.hash));
      } catch { result.partial = true; }
    }
    result.indexed = candidates.size;
    if (result.partial && !anchors.length || anchors.some(path => !files.has(path))) return result;
    const matches = [...candidates].filter(([path]) => !anchors.length || anchors.includes(path)).flatMap(([path, info]) =>
      names.filter(name => info.symbols.has(name)).map(symbol => ({ path, info, symbol, span: info.symbols.get(symbol)! })));
    if (matches.length !== 1) {
      const smallGroup = !anchors.length && !result.partial && names.length === 1 && matches.length >= 2 && matches.length <= 3
        && candidates.size === matches.length && matches.every(({ info }) => !info.dynamic && !info.imports.length)
        && matches.reduce((size, match) => size + Buffer.byteLength(files.get(match.path)!.text), 0) <= 768;
      if (!smallGroup) return { ...result, partial: true };
      for (const match of matches) result.files.push({ path: match.path, hash: match.info.hash, role: 'candidate', symbol: match.symbol });
      return result;
    }
    const { path, info, symbol, span } = matches[0]!;
    result.files.push({ path, hash: info.hash, role: 'target', symbol, span });
    result.partial ||= info.dynamic;
    const declaration = files.get(path)!.text.split('\n').slice(span.start - 1, span.end).join('\n');
    const identifiers = new Set(declaration.match(/[A-Za-z_$][\w$]*/g));
    const dependencies: CodeHint[] = [];
    for (const link of info.imports) {
      if (!identifiers.has(link.local) || !link.path.startsWith('.')) continue;
      const target = resolveLink(path, link.path, paths);
      const file = target && files.get(target);
      if (!target || !file) { result.partial = true; continue; }
      try {
        const dependency = this.inspect(target, file.text, file.hash);
        const range = dependency.symbols.get(link.imported);
        dependencies.push({ path: target, hash: file.hash, role: 'dependency', symbol: link.imported, ...(range ? { span: range } : {}) });
      } catch { result.partial = true; }
    }
    const tests: CodeHint[] = [], callers: CodeHint[] = [];
    for (const [other, module] of candidates) {
      if (other === path || !module.imports.some(link => link.imported === symbol && resolveLink(other, link.path, paths) === path)) continue;
      const test = testFile.test(other);
      (test ? tests : callers).push({ path: other, hash: module.hash, role: test ? 'test' : 'caller', symbol });
    }
    const ordered = phase === 'verify' ? [...tests, ...dependencies] : phase === 'edit' ? [...dependencies, ...tests, ...callers] : [...dependencies, ...callers, ...tests];
    for (const hint of ordered) {
      if (result.files.some(existing => existing.path === hint.path)) continue;
      if (result.files.length >= 5) { result.partial = true; break; }
      result.files.push(hint);
    }
    return result;
  }
}
