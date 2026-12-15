import { tr } from '../i18n.js';
import { spawn } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { packageFormats, type PackageKind } from '../packages.js';
import { blank, lines, oneLine, prefixedLines, properties, section, type DisplayLine } from './display.js';
import type { EditorState } from './editor.js';
import type { ChoiceEdit, ChoiceOption } from './settings.js';
import { scopeLabels, type StorageScope } from '../scopes.js';

export function skillMentionAt({ text, cursor }: EditorState) {
  const prefix = /(?:^|[^\w$])\$([a-z0-9_-]*)$/i.exec(text.slice(0, cursor))?.[1];
  if (prefix === undefined) return null;
  const suffix = /^[a-z0-9_-]+/i.exec(text.slice(cursor))?.[0] ?? '';
  return { prefix: prefix.toLowerCase(), start: cursor - prefix.length - 1, end: cursor + suffix.length };
}

export function browsePackageFolders(kind: PackageKind, project: string, directory: string, install: (directory: string) => void): ChoiceEdit {
  const { entry: entryFile, label } = packageFormats()[kind];
  const children = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(directory);
  const hasSkill = lstatSync(join(directory, entryFile), { throwIfNoEntry: false })?.isFile();
  const options: ChoiceOption[] = [
    ...(hasSkill ? [{ label: tr('导入此文件夹'), value: 'install', detail: entryFile }] : []),
    { label: tr('粘贴路径…'), value: 'path' },
    ...(parent === directory ? [] : [{ label: tr('上一级'), value: parent }]),
    ...children.map(entry => ({ label: `${oneLine(entry.name)}/`, value: join(directory, entry.name) })),
  ];
  return { kind: 'choice', label: tr('选择{0}文件夹', label), location: oneLine(directory), options, current: -1, index: 0, error: '', save(value) {
    if (value === 'install') { install(directory); return; }
    if (value === 'path') return { kind: 'text', label: tr('{0}文件夹路径', label), value: { text: '', cursor: 0 }, error: '', confirmLabel: tr('导入'),
      hint: tr('粘贴包含 {0} 的文件夹路径。', entryFile), save(text) {
        const path = text.trim().replace(/^"([^"]+)"$/, '$1');
        if (!path) throw new Error(tr('请填写{0}文件夹路径。', label));
        const home = /^~(?:[/\\](.*))?$/.exec(path);
        install(home ? resolve(homedir(), home[1] ?? '') : resolve(project, path));
      } };
    if (value) return browsePackageFolders(kind, project, value, install);
  } };
}

export function openPackageFolder(directory: string): Promise<void> {
  const platform = process.platform;
  const executable = platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe')
    : platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
  return new Promise((resolveOpen, reject) => {
    const child = spawn(executable, [directory], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolveOpen(); });
  });
}

export function packagePreview(kind: PackageKind, name: string, description: string, scope: StorageScope, directory: string, bundled = false) {
  const { entry: entryFile } = packageFormats()[kind];
  const files: { name: string; depth: number; folder: boolean; link: boolean }[] = [];
  const limit = 250;
  let truncated = false;
  function visit(folder: string, depth: number): void {
    const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => {
      return Number(b.name === entryFile && depth === 0) - Number(a.name === entryFile && depth === 0)
        || Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (files.length === limit) { truncated = true; return; }
      files.push({ name: entry.name, depth, folder: entry.isDirectory(), link: entry.isSymbolicLink() });
      if (entry.isDirectory()) visit(join(folder, entry.name), depth + 1);
      if (truncated) return;
    }
  }
  visit(directory, 0);
  return { kind, name, description, directory, scope, entryFile, files, truncated, bundled };
}

export type PackagePreview = ReturnType<typeof packagePreview>;

export function packageLines(preview: PackagePreview, width: number): DisplayLine[] {
  return [
    ...properties([[tr('来源'), preview.bundled ? tr('内置') : scopeLabels()[preview.scope]], [tr('目录'), preview.directory]], width, 'skill:package'),
    ...lines(preview.description, width, 'muted'), blank,
    section(tr('包内文件'), width, 'skill:files'),
    ...preview.files.flatMap((file, index) => {
      const indent = ' '.repeat(Math.min(file.depth * 2, Math.floor(width / 3)));
      const marker = file.folder ? '▸ ' : '  ';
      const name = oneLine(file.name) + (file.folder ? '/' : file.link ? ' ↗' : '');
      return prefixedLines(name, width, indent + marker, file.name === preview.entryFile && !file.depth ? 'accent' : 'normal', `skill:file:${index}`);
    }),
    ...(preview.truncated ? lines(tr('在文件管理器中可查看完整目录。'), width, 'muted') : []),
  ];
}
