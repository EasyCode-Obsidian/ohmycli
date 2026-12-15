import { tr } from './i18n.js';
import { DirectoryPackages, type ArchivedPackage, type PackageEntry, type PackageMetadata } from './packages.js';
import type { ScopePaths, StorageScope } from './scopes.js';
import { HarnessError } from './types.js';

export type SkillMetadata = PackageMetadata;
export type SkillEntry = PackageEntry;
export type ArchivedSkill = ArchivedPackage;

export class Skills extends DirectoryPackages {
  constructor(paths: ScopePaths) { super(paths, 'skills'); this.reload(); }

  get available(): boolean { return [...this.effective.values()].some(skill => skill.enabled); }

  read(name: string, path: string = this.format.entry, scope?: StorageScope, includeDisabled = false) {
    const skill = scope ? this.list(scope).find(entry => entry.name === name) : this.effective.get(name);
    if (!skill || !includeDisabled && !skill.enabled) throw new HarnessError('SKILL_NOT_FOUND', tr('没有可用的 Skill：{0}', name));
    const directory = this.packageDirectory(skill.scope, name);
    return { name: skill.name, scope: skill.scope, ...this.readFile(directory, path) };
  }

  mentioned(text: string): SkillEntry[] {
    const names = new Set([...text.matchAll(/(?:^|[^\w$])\$([a-z0-9][a-z0-9_-]*)(?![A-Za-z0-9_-])/g)].map(match => match[1]!));
    return [...names].flatMap(name => {
      const skill = this.effective.get(name);
      return skill?.enabled ? [skill] : [];
    });
  }
}
