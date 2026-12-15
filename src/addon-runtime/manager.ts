import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { commandNames, type RegisteredCommand } from '../../packages/sdk/dist/index.js';
import { builtins, required } from '../addons/catalog.js';
import { readScopeFile, type ScopePaths, type StorageScope } from '../scopes.js';
import { editScopeFile } from '../settings-file.js';
import { HarnessError } from '../types.js';
import { terminalText } from '../security.js';
import { type Contribution, type Manifest, readBundle } from './manifest.js';
import { AddonProcess, type WorkerHooks } from './process.js';

export type Entry = {
  id:string; name:string; version:string; description:string; scope: StorageScope | 'builtin'; enabled:boolean; trusted:boolean; required:boolean;
  directory?:string; digest?:string; manifest?: Manifest;
};
export type ExternalTool = { owner: string; fingerprint: string; spec: Contribution };
const decisions = z.record(z.string(), z.object({enabled:z.boolean(), trust:z.string().optional()}));
const dictionary = z.record(z.string(),z.unknown());
export class AddonManager {
  private entries = new Map<string, Entry>();
  private workers = new Map<string, AddonProcess>();
  revision = 0;
  readonly issues: string[] = [];
  private readonly subscribers = new Set<(id:string, type:string, value:unknown) => void>();
  constructor(readonly paths: ScopePaths) { this.reload(); }
  private settingsPath(scope: Entry['scope']) { return scope === 'user' ? this.paths.user : this.paths.userData; }
  private states(scope: Entry['scope']) {
    return decisions.parse(readScopeFile(this.settingsPath(scope), 'addon-trust.json') ?? {});
  }
  reload() {
    this.revision++;
    this.close(); this.entries.clear(); this.issues.length = 0;
    const defaults = this.states('builtin');
    for (const [key, description] of Object.entries(builtins)) {
      const id = 'ohmycli.' + key;
      this.entries.set(id, {id, name:key, version:'1.0.0', description, scope:'builtin', trusted:true, required:required.has(key),
        enabled: required.has(key) || defaults[id]?.enabled !== false});
    }
    const used = new Set<string>();
    for (const scope of ['user','project'] as const) {
      if (!lstatSync(this.paths[scope],{throwIfNoEntry:false})?.isDirectory()) continue;
      const directory = join(this.paths[scope], 'addons');
      if (!existsSync(directory)) continue;
      if (!lstatSync(directory).isDirectory()) { this.issues.push('Not a directory: ' + directory); continue; }
      const states = this.states(scope);
      for (const folder of readdirSync(directory).sort()) {
        if (folder.startsWith('.')) continue;
        try {
          const root = join(directory,folder);
          const {manifest, digest} = readBundle(root);
          const {id, name, description, version, contributes} = manifest;
          if (id !== folder || this.entries.has(id)) throw new Error('Conflicting addon ID or directory name: ' + id);
          const state = states[id];
          const trusted = state?.trust === digest;
          let enabled = trusted && state.enabled;
          const names = [...contributes.tools.filter(tool => tool.activation !== 'disabled').map(tool => tool.name),
            ...contributes.commands.flatMap(commandNames).map(name => '/' + name.toLowerCase()), ...Object.keys(contributes.keybindings),
            ...(contributes.views.includes('layout') ? ['ui.layout'] : [])];
          if (enabled && names.some(key => used.has(key))) { this.issues.push('Conflicting contribution: ' + id); enabled = false; }
          if (enabled) for (const key of names) used.add(key);
          this.entries.set(id, {id, name, version, description, scope, enabled, trusted, required:false, directory:root, digest, manifest});
        } catch (error) { this.issues.push(terminalText(folder + ': ' + String(error)).slice(0, 1500)); }
      }
    }
  }
  list() { return [...this.entries.values()]; }
  get(id:string) {
    const entry = this.entries.get(id) ?? this.entries.get('ohmycli.' + id);
    if (!entry) throw new HarnessError('UNKNOWN_ADDON','Unknown addon: ' + id);
    return entry;
  }
  enabled(id: string) { return this.get(id).enabled; }
  setEnabled(id:string, enabled:boolean, trustDigest?:string) {
    const entry = this.get(id);
    if (entry.required && !enabled) throw new HarnessError('REQUIRED_ADDON', 'Required system addon');
    if (enabled && entry.directory && (!entry.trusted && trustDigest !== entry.digest || readBundle(entry.directory).digest !== entry.digest)) {
      throw new HarnessError('ADDON_UNTRUSTED', 'Review addon code, then use addon trust ' + id + ' ' + entry.digest);
    }
    editScopeFile(this.settingsPath(entry.scope), 'addon-trust.json', current => ({...decisions.parse(current ?? {}),
      [entry.id]: { enabled, ...(entry.digest && (enabled || entry.trusted) ? {trust:entry.digest} : {}) }}));
    this.reload();
  }
  forget(entry:Entry) {
    editScopeFile(this.settingsPath(entry.scope), 'addon-trust.json', current => {
      const records = decisions.parse(current ?? {}); delete records[entry.id]; return records;
    });
  }
  settings(id:string) {
    const entry = this.get(id);
    const values = dictionary.parse(readScopeFile(this.paths.userData, id + '.settings.json') ?? {});
    return Object.fromEntries(Object.entries(entry.manifest?.contributes.settings ?? {}).map(([key,item]) =>
      [key, typeof values[key] === typeof item.default ? values[key] : item.default]));
  }
  configure(id:string, key:string, value:unknown) {
    const current = this.settings(id);
    if (!Object.hasOwn(current,key) || typeof current[key] !== typeof value) throw new Error('Unknown setting or incorrect type');
    editScopeFile(this.paths.userData, id + '.settings.json', saved => ({...dictionary.parse(saved ?? {}), [key]:value}));
    this.reload();
  }
  commands(): RegisteredCommand[] {
    const commands: RegisteredCommand[] = [];
    for (const entry of this.entries.values()) if (entry.enabled && entry.manifest) {
      for (const command of entry.manifest.contributes.commands) commands.push({ ...command, owner: entry.id });
    }
    return commands;
  }
  tools() {
    const result = new Map<string, ExternalTool>();
    for (const entry of this.list()) if (entry.enabled && entry.manifest && entry.digest) {
      for (const spec of entry.manifest.contributes.tools) if (spec.activation !== 'disabled') result.set(spec.name, {owner:entry.id, fingerprint:entry.digest, spec});
    }
    return result;
  }
  subscribe(callback:(id:string, type:string, value:unknown) => void) {
    this.subscribers.add(callback);
    return () => { this.subscribers.delete(callback); };
  }
  notify(id:string, type:string, value:unknown) {
    for (const callback of this.subscribers) callback(id,type,value);
  }
  emit(name:string, input:unknown) {
    for (const [id, worker] of this.workers) if (this.get(id).manifest?.permissions.includes('events')) worker.event(name,input);
  }
  async invoke(id:string, operation:'tool'|'command'|'action'|'views', name:string, input: Record<string,unknown>, hooks: WorkerHooks) {
    const entry = this.get(id);
    if (!entry.enabled || !entry.directory || !entry.trusted) throw new HarnessError('ADDON_DISABLED','Disabled or untrusted addon');
    const current = readBundle(entry.directory);
    if (entry.digest !== current.digest) {
      this.reload(); throw new HarnessError('ADDON_CHANGED','Addon changed: review before enabling again');
    }
    const child = this.workers.get(id) ?? new AddonProcess(current.code);
    this.workers.set(id, child);
    return child.invoke({operation, name, input:{...input, addonId:id}}, this.settings(id), hooks);
  }
  close() {
    for (const worker of this.workers.values()) worker.dispose();
    this.workers.clear();
  }
}
