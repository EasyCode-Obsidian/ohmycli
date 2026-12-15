import { tr } from './i18n.js';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { writeLocalConfig } from './settings-file.js';
import { HarnessError } from './types.js';

type Credential = { id: string; baseURL: string; provider: string; apiKey: string | null };
const prefix = 'OHMYCLI_B64_';

function variable(entry: Omit<Credential, 'apiKey'>): string {
  const protocol = entry.provider === 'responses' ? 'chat' : entry.provider;
  return prefix + createHash('sha256').update(JSON.stringify([entry.id, protocol, entry.baseURL])).digest('hex');
}

function source(directory: string): string {
  const path = join(directory, 'credentials.env');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return '';
  if (!file.isFile() || file.nlink > 1) throw new HarnessError('UNSAFE_STATE_PATH', tr('凭据必须保存在工作区内的独立普通文件中。'));
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}

export function loadKeys(directory: string, entries: Credential[]): void {
  const env = parseEnv(source(directory));
  for (const entry of entries) {
    const saved = env[variable(entry)];
    if (saved && !entry.apiKey) entry.apiKey = Buffer.from(saved, 'base64url').toString('utf8');
  }
}

export function storeKeys(directory: string, entries: Credential[], saveMetadata: () => void): void {
  const path = join(directory, 'credentials.env');
  const original = source(directory);
  const lines = original.split(/\r?\n/).filter(line => !/^OHMYCLI_B64_[0-9a-f]{64}=/.test(line));
  if (lines.at(-1) === '') lines.pop();
  for (const entry of entries) {
    if (entry.apiKey) lines.push(`${variable(entry)}=${Buffer.from(entry.apiKey).toString('base64url')}`);
  }
  const next = lines.length ? lines.join('\n') + '\n' : '';
  if (next === original) return saveMetadata();
  writeLocalConfig(path, next, 0o600);
  try { saveMetadata(); }
  catch (error) { writeLocalConfig(path, original, 0o600); throw error; }
}
