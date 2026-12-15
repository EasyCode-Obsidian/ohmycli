import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { create, list } from 'tar';
import { z } from 'zod';
import { ensureScopeDirectory, readScopeFile, type StorageScope } from '../scopes.js';
import { editScopeFile } from '../settings-file.js';
import { acquireWorkspaceLock } from '../lock.js';
import { type Bundle, bundle, readBundle } from './manifest.js';
import type { AddonManager } from './manager.js';

const origins = z.record(z.string(), z.string());
const limit = 12 * 1024 * 1024;
function writeBundle(folder:string, item:Bundle) {
  const target = join(folder,item.manifest.main);
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,item.code,{flag:'wx'});
  writeFileSync(join(folder,'addon.json'),JSON.stringify(item.manifest,null,2),{flag:'wx'});
}
export async function pack(directory:string) {
  const product = readBundle(directory);
  const file = join(directory,product.manifest.id + '-' + product.manifest.version + '.tgz');
  if (lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Invalid output path');
  await create({file,cwd:directory,prefix:'package',portable:true,gzip:true},['addon.json',product.manifest.main]);
  return file;
}
async function fetchBytes(url:string) {
  const address = new URL(url);
  if (address.origin !== 'https://registry.npmjs.org') throw new Error('Expected an npm registry URL');
  const response = await fetch(address,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if (!response.ok || !response.body) throw new Error('Registry returned ' + response.status);
  let size = 0;
  const chunks:Uint8Array[] = [];
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) throw new Error('Addon download too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function archive(file:string) {
  if (!lstatSync(file).isFile() || lstatSync(file).size > limit) throw new Error('Invalid addon archive');
  const contents = new Map<string,Buffer[]>();
  let size = 0;
  let invalid = false;
  await list({file,strict:true,onReadEntry(entry) {
    size += entry.size;
    if (size > limit || contents.has(entry.path)) invalid = true;
    if (invalid || entry.type !== 'File') { entry.resume(); return; }
    const chunks:Buffer[] = [];
    contents.set(entry.path,chunks);
    entry.on('data',chunk => { chunks.push(chunk); });
  }});
  if (invalid) throw new Error('Too large or duplicate files');
  const text = (path:string) => Buffer.concat(contents.get('package/' + path) ?? []).toString('utf8');
  const source = JSON.parse(text('addon.json'));
  return bundle(source, text(String(source.main).replace(/^\.\//,'')));
}
export async function loadSource(source:string) {
  if (existsSync(source)) return { origin:resolve(source), product:lstatSync(source).isDirectory() ? readBundle(source) : await archive(resolve(source)) };
  const parsed = /^(@[a-z0-9_-]+\/[a-z0-9_.-]+|[a-z0-9][a-z0-9_.-]*)(?:@(\d+\.\d+\.\d+|latest))?$/.exec(source);
  if (!parsed) throw new Error('Expected addon directory, .tgz or npm package name');
  const metadata = JSON.parse((await fetchBytes('https://registry.npmjs.org/' + encodeURIComponent(parsed[1]!) + '/' + (parsed[2] ?? 'latest'))).toString());
  const bytes = await fetchBytes(metadata.dist.tarball);
  if (metadata.dist.integrity !== 'sha512-' + createHash('sha512').update(bytes).digest('base64')) throw new Error('Package integrity mismatch');
  const stage = mkdtempSync(join(tmpdir(),'ohmycli-addon-'));
  try {
    const file = join(stage,'package.tgz');
    writeFileSync(file,bytes);
    return {origin:source, product:await archive(file)};
  } finally { rmSync(stage,{recursive:true,force:true}); }
}
export async function install(manager:AddonManager, scope:StorageScope, source:string, updateId?:string) {
  const {origin,product} = await loadSource(source);
  const id = product.manifest.id;
  const previous = manager.list().find(entry => entry.id === id);
  if (updateId ? (id !== updateId || previous?.scope !== scope) : previous) throw new Error('Existing or mismatched addon ID: ' + id);
  const directory = join(manager.paths[scope],'addons');
  ensureScopeDirectory(manager.paths[scope]); ensureScopeDirectory(directory);
  const target = join(directory,id);
  const unlock = acquireWorkspaceLock(directory,'.install.lock');
  const stage = mkdtempSync(join(directory,'.install-'));
  const backup = join(directory,'.old-' + randomUUID());
  try {
    writeBundle(stage,product);
    if (updateId) {
      if (readBundle(target).digest !== previous?.digest) throw new Error('Source changed during update');
      renameSync(target,backup);
    } else if (existsSync(target)) throw new Error('Addon directory already exists');
    try { renameSync(stage,target); }
    catch (error) { if (updateId) renameSync(backup,target); throw error; }
    editScopeFile(scope === 'user' ? manager.paths.user : manager.paths.userData,'addon-sources.json', saved => ({...origins.parse(saved ?? {}),[id]:origin}));
    manager.reload();
    return manager.get(id);
  } finally {
    rmSync(stage,{recursive:true,force:true}); unlock();
  }
}
export function remove(manager:AddonManager,id:string) {
  const entry = manager.get(id);
  if (!entry.directory || entry.scope === 'builtin') throw new Error('Cannot uninstall bundled addon');
  const folder = join(manager.paths[entry.scope],'addons');
  if (entry.directory !== join(folder,id) || readBundle(entry.directory).digest !== entry.digest) throw new Error('Unexpected addon path');
  manager.forget(entry);
  renameSync(entry.directory,join(folder,'.removed-' + randomUUID()));
  editScopeFile(entry.scope === 'user' ? manager.paths.user : manager.paths.userData,'addon-sources.json', saved => {
    const sources = origins.parse(saved ?? {}); delete sources[id]; return sources;
  });
  manager.reload();
}
export async function update(manager:AddonManager, id:string) {
  const {scope} = manager.get(id);
  if (scope === 'builtin') throw new Error('Bundled addons update with the CLI');
  const sources = origins.parse(readScopeFile(scope === 'user' ? manager.paths.user : manager.paths.userData,'addon-sources.json') ?? {});
  if (!sources[id]) throw new Error('No installation source: ' + id);
  return install(manager,scope,sources[id],id);
}
