import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { locale } from '../i18n.js';
import { terminalText } from '../security.js';
import type { ScopePaths, StorageScope } from '../scopes.js';
import { AddonManager, type Entry } from './manager.js';
import { readBundle } from './manifest.js';
import { buildAddon, createAddon, develop, estimate } from './developer.js';
import { install, pack, remove, update } from './distribution.js';

function status({manifest, ...entry}:Entry) {
  return {...entry, permissions:manifest?.permissions, commands:manifest?.contributes.commands, tools:manifest?.contributes.tools.map(tool => tool.name),
    ...(entry.trusted ? {} : {trust:'ohmycli addon trust ' + entry.id + ' ' + entry.digest, warning:locale() === 'zh' ? '插件拥有本机权限，请仅信任已审核的代码。' : 'Only trust reviewed code. Node addons can access this computer.'})};
}
export async function addonCLI(paths:ScopePaths,scope:StorageScope,args:string[]) {
  const [action = 'list', name = '', extra, parameter] = args;
  const directory = resolve(paths.workspace,name || '.');
  const print = (data:unknown) => console.log(terminalText(JSON.stringify(data,null,2)));
  if (action === 'create') return print({created:await createAddon(paths.workspace,args.slice(1))});
  if (action === 'dev') return develop(directory,extra,parameter);
  if (action === 'pack') return print({archive:await pack(directory)});
  if (action === 'validate' || action === 'build') {
    const {manifest,digest} = action === 'build' ? await buildAddon(directory) : readBundle(directory);
    return print({id:manifest.id,version:manifest.version,digest,tools:estimate(manifest),commands:manifest.contributes.commands,permissions:manifest.permissions});
  }
  const manager = new AddonManager(paths);
  if (action === 'list') return print(manager.list().map(status));
  if (action === 'commands') return print(manager.commands());
  if (action === 'doctor') {
    print({issues:manager.issues,pendingTrust:manager.list().filter(entry => !entry.trusted).map(entry => entry.id)});
    if (manager.issues.length) process.exitCode = 1;
    return;
  }
  if (action === 'install' && name) return print(status(await install(manager,scope,existsSync(directory) || /^(?:\.|[/\\]|[A-Za-z]:)/.test(name) ? directory : name)));
  if (action === 'update') {
    const ids = name ? [name] : manager.list().filter(item => item.scope !== 'builtin').map(item => item.id);
    const updated = [];
    for (const id of ids) updated.push(status(await update(manager,id)));
    return print(updated);
  }
  const entry = manager.get(name);
  switch (action) {
    case 'info': return print({...entry,settings:manager.settings(entry.id)});
    case 'remove': remove(manager,entry.id); return print({removed:entry.id});
    case 'trust':
      if (!extra || extra !== entry.digest) throw new Error('Pass the full reviewed digest shown by addon info');
      manager.setEnabled(entry.id,true,extra); break;
    case 'enable': case 'disable': manager.setEnabled(entry.id,action === 'enable'); break;
    case 'set':
      if (!extra || parameter === undefined) throw new Error('addon set <id> <key> <value>');
      manager.configure(entry.id,extra,typeof manager.settings(entry.id)[extra] === 'string' ? parameter : JSON.parse(parameter)); break;
    default: throw new Error('Unknown addon command');
  }
  print(status(manager.get(entry.id)));
}
