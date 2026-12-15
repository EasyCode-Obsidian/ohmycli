import { capabilities, questionInput, slots, z, type Capability } from '../../packages/sdk/dist/index.js';
import type { ToolRegistry } from '../tools.js';
import type { PermissionManager } from '../permissions/manager.js';
import { HarnessError } from '../types.js';
import { readScopeFile } from '../scopes.js';
import { editScopeFile } from '../settings-file.js';
import { redactToolData, terminalText } from '../security.js';
import { readSource } from '../web/reader.js';
import { publicUrl } from '../web/policy.js';
import { SLASH_COMMANDS } from '../ui/commands.js';
import { isDraft } from './commands.js';

const label = z.string().trim().min(1).max(180);
const value = z.string().max(1_048_576);
const record = z.record(z.string(), z.unknown());
const access = new Map<string, Capability>([
  ...['file_read','path_stat','file_search','directory_list','git_diff','git_status'].map(name => [name,'workspace.read'] as const),
  ...['file_create','file_write','file_edit','file_splice','file_apply_patch','file_batch_edit','file_copy','file_move','file_delete','directory_create','directory_delete','directory_move','trash_restore'].map(name => [name,'workspace.write'] as const),
  ['command_run','command.execute'], ['memory_read','memory.read'], ['memory_search','memory.read'], ['memory_save','memory.write'], ['artifact_read','artifacts'],
]);
export async function invokeAddon(host:ToolRegistry, permissions:PermissionManager, id:string, operation:'tool'|'command'|'views'|'action', name:string,
  input:Record<string,unknown>, caller?:AbortSignal):Promise<unknown> {
  const lifetime = new AbortController();
  const signal = caller ? AbortSignal.any([caller,lifetime.signal]) : lifetime.signal;
  const extensions = host.extensions;
  const manager = extensions?.addons;
  const entry = manager?.get(id);
  if (!entry?.manifest || !manager || !extensions || host.config.permissionMode === 'readonly') throw new HarnessError('ADDON_DISABLED','Addon unavailable');
  const granted = entry.manifest.permissions;
  if (operation === 'command' && !entry.manifest.contributes.commands.some(command => command.name === name)) {
    throw new HarnessError('UNKNOWN_COMMAND', 'Command not declared: ' + name);
  }
  if (operation === 'tool' && host.external.get(name)?.fingerprint !== entry.digest) throw new HarnessError('ADDON_CHANGED','Refresh tools');
  const requireCapability = (permission:Capability) => {
    if (!granted.includes(permission)) throw new HarnessError('ADDON_PERMISSION', 'Missing capability: ' + permission);
  };
  const authorize = (permission:Capability, detail:string) => permissions.require({name:id + ':' + permission,
    scope:{digest:entry.digest,detail}, exact:detail, preview:() => ({title:id + ' · ' + permission, detail})}, signal);
  const call = async (tool:string, args:unknown): Promise<unknown> => {
    const permission = access.get(tool);
    if (!permission) throw new Error('Not available via addon RPC');
    requireCapability(permission);
    const output = await host.execute(tool, args, signal, operation !== 'tool');
    const parsed = JSON.parse(output.full);
    if (!output.ok) throw new Error(parsed.error?.message ?? 'Tool failed');
    return parsed.data;
  };
  const rpc = async (method:string, raw:unknown) => {
    signal?.throwIfAborted();
    const args = record.parse(raw);
    switch (method) {
      case 'interaction': requireCapability('interaction'); return host.question(questionInput.parse(args),signal,id);
      case 'workspace.read': {
        requireCapability('workspace.read');
        if (!host.enabled('filesystem')) throw new Error('Filesystem disabled');
        const {text, hash} = host.workspace.read(value.parse(args.path));
        return {text,hash};
      }
      case 'workspace.write': return call(args.expectedHash === null ? 'file_create' : 'file_write', {path:args.path,content:args.content,
        ...(args.expectedHash === null ? {} : {expected_hash:args.expectedHash})});
      case 'memory.read': return call('memory_search', {query:args.query,limit:null});
      case 'memory.write': return call('memory_save',{kind:'decision',text:args.text,evidence:[],files:[],replaces:null,pinned:false});
      case 'tools.call': return call(label.parse(args.name),record.parse(args.input));
      case 'session.read': requireCapability('session.read'); return {id:host.session.id,title:host.session.title};
      case 'commands.list':
        requireCapability('commands.read');
        return [...SLASH_COMMANDS().map(item => ({ owner: 'ohmycli', name: item.name.slice(1), title: item.description, usage: item.arguments })), ...manager.commands()];
      case 'instructions.active':
        requireCapability('instructions.read');
        return host.session.instructions.filter(item => item.active).map(({id, text, replaces}) => ({id, text, replaces}));
      case 'instructions.packs':
        requireCapability('instructions.read');
        return extensions.instructionPacks.enabledPacks().map(({name, description, scope, bundled}) => ({name, description, scope: bundled ? 'builtin' : scope}));
      case 'instructions.readPack':
        requireCapability('instructions.read');
        return extensions.instructionPacks.readEnabled(label.parse(args.name));
      case 'context.write': {
        requireCapability('context.write');
        const artifact = host.rememberWorking(id + ': ' + label.parse(args.label),value.parse(args.text),[]);
        if (operation !== 'tool') host.store.saveSession(host.session);
        return artifact;
      }
      case 'artifacts.save': requireCapability('artifacts'); return host.store.artifact(host.session.id,id + ': ' + label.parse(args.name),JSON.stringify(redactToolData(args.data) ?? null)).id;
      case 'artifacts.read': requireCapability('artifacts'); return host.store.getArtifact(host.session.id,label.parse(args.id)).text;
      case 'storage.set': case 'storage.get': {
        requireCapability('storage');
        const key = label.parse(args.key);
        const directory = manager.paths.userData;
        const file = id + '.storage.json';
        if (method === 'storage.get') {
          const values = record.parse(readScopeFile(directory,file) ?? {});
          return Object.hasOwn(values,key) ? values[key] : null;
        }
        editScopeFile(directory,file,current => ({...record.parse(current ?? {}),[key]:args.value}));
        return null;
      }
      case 'permissions': {
        const permission = z.enum(capabilities).parse(args.capability);
        if (!granted.includes(permission)) return false;
        try { await authorize(permission,label.parse(args.reason)); return true; }
        catch { return false; }
      }
      case 'network': {
        requireCapability('network');
        const url = publicUrl(value.parse(args.url));
        if (!url || !host.config.webSearch || host.webMode === 'off') throw new Error('Public network access disabled or URL invalid');
        await authorize('network',url);
        const timeout = AbortSignal.timeout(20_000);
        return (await readSource(url,signal ? AbortSignal.any([signal,timeout]) : timeout)).text;
      }
      case 'ui.toast': requireCapability('ui'); manager.notify(id,'toast',terminalText(label.parse(args.text))); return null;
      case 'ui.show': {
        requireCapability('ui');
        const slot = z.enum(slots).parse(args.slot);
        if (slot === 'layout') requireCapability('ui.layout');
        manager.notify(id,slot,redactToolData(args.node)); return null;
      }
      default: throw new Error('Unknown host method');
    }
  };
  const result = await manager.invoke(id,operation,name,input,{signal,rpc:async (method, args) => redactToolData(await rpc(method,args)),
    notify:(type,text) => {
      if (type === 'progress') manager.notify(id,'progress',text);
      else host.store.event(host.session.id,'addon_log',{id,type,text});
    }}).finally(() => lifetime.abort());
  if (Buffer.byteLength(JSON.stringify(result ?? null)) > 8_388_608) throw new HarnessError('ADDON_RESULT_LIMIT','Result exceeds 8 MiB');
  if (isDraft(result) && (operation === 'command' || operation === 'action')) {
    if (operation !== 'command') throw new HarnessError('INVALID_DRAFT', 'Only commands can return message drafts');
    const text = terminalText(value.parse(result.text)).trim();
    if (!text || text.startsWith('/')) throw new HarnessError('INVALID_DRAFT', 'Expected a non-empty message, not a command');
    return {kind:'draft', text};
  }
  if (result != null && (operation === 'action' || operation === 'command' && typeof result !== 'string')) requireCapability('ui');
  return redactToolData(result);
}
export function splitResult(host:ToolRegistry, name:string, output:unknown) {
  const plain = {result:{ok:true,data:output},display:undefined};
  if (!output || typeof output !== 'object' || !('model' in output)) return plain;
  const payload = record.parse(output);
  const artifacts = z.array(z.object({name:label,data:z.unknown()})).max(64).parse(payload.artifacts ?? []);
  const owner = host.external.get(name)!.owner;
  const permissions = host.extensions?.addons.get(owner).manifest?.permissions;
  if (artifacts.length && !permissions?.includes('artifacts')) throw new HarnessError('ADDON_PERMISSION','Missing capability: artifacts');
  const references = artifacts.map(item => ({name:item.name, id:host.store.artifact(host.session.id,owner + ': ' + item.name,JSON.stringify(item.data ?? null)).id}));
  const display = permissions?.includes('ui') && payload.display != null
    ? {owner, node:payload.display} : undefined;
  return {result:{ok:true,data:payload.model, ...(references.length ? {artifacts:references} : {})}, display};
}
