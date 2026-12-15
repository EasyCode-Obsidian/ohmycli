import { tr } from './i18n.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { apiEndpoint, endpointVariable, expandSetting, providerDefaults, providerSchema, switchedProviderDefaults, writeLocalConfig, type Config } from './config.js';
import { ensureScopeDirectory, readScopeFile, type ScopePaths } from './scopes.js';
import { loadKeys, storeKeys } from './credentials.js';
import { HarnessError } from './types.js';

export type ModelSettings = Pick<Config, 'provider' | 'model' | 'baseURL'>;
export type ModelInterfaceInput = ModelSettings & { name: string; apiKey?: string | null };
export type ModelInterface = ModelSettings & { id: string; name: string; hasKey: boolean };
export type CheckModelInterface = (active: ModelInterface | null) => void;

const interfaceSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1),
  provider: providerSchema,
  model: z.string().trim().min(1),
  baseURL: z.string().transform(modelAddress),
  apiKey: z.string().regex(/^[!-~]+$/).nullable().default(null),
});
const fileSchema = z.object({ active: z.uuid().nullable(), interfaces: z.array(interfaceSchema) });
const interfaceFileName = 'model-interfaces.json';
type SavedInterface = z.infer<typeof interfaceSchema>;
type InterfaceFile = z.infer<typeof fileSchema>;

function summary({ apiKey, ...entry }: SavedInterface): ModelInterface {
  return { ...entry, hasKey: Boolean(apiKey) };
}

export function modelSettings({ provider, model, baseURL, apiKeyEnv }: Config) {
  return { provider, model, baseURL, apiKeyEnv };
}

export function withModelInterface(config: Config, entry: ModelInterface | null, overrides: Partial<ModelSettings> = {}): Config {
  if (!entry) return config;
  const provider = overrides.provider ?? entry.provider;
  if (switchedProviderDefaults(entry.provider, provider).baseURL) return config;
  const changedAddress = overrides.baseURL && modelAddress(overrides.baseURL) !== entry.baseURL;
  return { ...config, ...switchedProviderDefaults(config.provider, provider), baseURL: overrides.baseURL ?? entry.baseURL,
    model: overrides.model ?? (changedAddress ? config.model : entry.model), provider };
}

export function modelAddress(value: string): string {
  return apiEndpoint(value).href.replace(/\/+$/, '');
}

export function configuredApiKey(config: Config, paths: ScopePaths, managed?: { apiKey: string | null }): string | null {
  const endpoint = modelAddress(config.baseURL);
  const defaults = providerDefaults[config.provider];
  const address = endpointVariable(config.provider);
  if (endpoint === modelAddress(address || defaults.baseURL)) {
    const inherited = process.env.OHMYCLI_API_KEY || process.env[config.apiKeyEnv];
    if (inherited) return inherited;
  }
  if (managed) return managed.apiKey;
  for (const directory of [paths.project, paths.user]) {
    const path = join(directory, 'credentials.env');
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const credentials = parseEnv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    const settings = readScopeFile(directory, 'config.json') as Partial<ModelSettings> | undefined;
    const defaults = providerDefaults[providerSchema.safeParse(settings?.provider).data ?? config.provider];
    const openAIAddress = defaults.apiKeyEnv === 'OPENAI_API_KEY' ? credentials.OPENAI_BASE_URL : undefined;
    const address = URL.parse(expandSetting(openAIAddress ?? settings?.baseURL ?? defaults.baseURL));
    const key = credentials[config.apiKeyEnv]?.trim();
    if (key && address?.href.replace(/\/+$/, '') === endpoint) return key;
  }
  return null;
}

export function parseApiKey(input: string): string | null {
  const key = input.trim();
  if (key && !/^[!-~]+$/.test(key)) throw new HarnessError('INVALID_API_KEY', tr('API Key 不能包含空格、换行或控制字符。'));
  return key || null;
}

export class ModelInterfaces {
  readonly #path: string;
  #state: InterfaceFile = { active: null, interfaces: [] };

  constructor(private readonly directory: string) {
    this.#path = join(directory, interfaceFileName);
    const file = lstatSync(this.#path, { throwIfNoEntry: false });
    if (!file) return;
    if (!file.isFile()) throw new HarnessError('UNSAFE_STATE_PATH', tr('接口凭据需要保存在工作区内的普通文件中。'));
    try {
      this.#state = fileSchema.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
      loadKeys(this.directory, this.#state.interfaces);
    } catch {
      throw new HarnessError('INVALID_MODEL_INTERFACES', tr('无法读取 .ohmycli/model-interfaces.json，请检查文件格式和权限。'));
    }
  }

  get active(): ModelInterface | null {
    const entry = this.#state.interfaces.find(item => item.id === this.#state.active);
    return entry ? summary(entry) : null;
  }

  list(): ModelInterface[] { return this.#state.interfaces.map(summary); }

  credential(id: string): { apiKey: string | null } { return { apiKey: this.#get(id).apiKey }; }

  authentication(config: ModelSettings): { id: string; apiKey: string | null } | undefined {
    const item = this.#state.interfaces.find(entry => entry.id === this.#state.active);
    if (item && modelAddress(config.baseURL) === item.baseURL && !switchedProviderDefaults(item.provider, config.provider).baseURL) {
      return { id: item.id, apiKey: item.apiKey };
    }
  }

  save(input: ModelInterfaceInput, id: string | null, activate: boolean, check?: CheckModelInterface): void {
    const previous = id ? this.#get(id) : null;
    const baseURL = modelAddress(input.baseURL);
    const model = input.model.trim();
    if (!model) throw new HarnessError('MODEL_REQUIRED', tr('请填写此接口支持的模型 ID。'));
    const sameEndpoint = previous?.baseURL === baseURL && !switchedProviderDefaults(previous.provider, input.provider).baseURL;
    const apiKey = input.apiKey === undefined ? (sameEndpoint ? previous.apiKey : null) : parseApiKey(input.apiKey ?? '');
    const entry = interfaceSchema.parse({ ...input, id: id ?? randomUUID(), baseURL, model, name: input.name.trim() || model, apiKey });
    const interfaces = previous ? this.#state.interfaces.map(item => item.id === entry.id ? entry : item) : [...this.#state.interfaces, entry];
    this.#save({ interfaces, active: activate ? entry.id : this.#state.active }, check);
  }

  select(id: string | null, check?: CheckModelInterface): void {
    if (id) this.#get(id);
    this.#save({ ...this.#state, active: id }, check);
  }

  remove(id: string, check?: CheckModelInterface): void {
    this.#get(id);
    this.#save({ active: this.#state.active === id ? null : this.#state.active, interfaces: this.#state.interfaces.filter(item => item.id !== id) }, check);
  }

  #get(id: string): SavedInterface {
    const entry = this.#state.interfaces.find(item => item.id === id);
    if (!entry) throw new HarnessError('MODEL_INTERFACE_NOT_FOUND', tr('此接口已被移除。'));
    return entry;
  }

  #save(next: InterfaceFile, check?: CheckModelInterface): void {
    const entry = next.interfaces.find(item => item.id === next.active);
    check?.(entry ? summary(entry) : null);
    ensureScopeDirectory(this.directory);
    const ignore = join(this.directory, '.gitignore');
    const file = lstatSync(ignore, { throwIfNoEntry: false });
    const text = file?.isFile() ? readFileSync(ignore, 'utf8') : '';
    const existing = new Set(text.split(/\r?\n/));
    const rules = ['/.gitignore', `/${interfaceFileName}`, `/${interfaceFileName}.*.tmp`, '/credentials.env', '/credentials.env.*.tmp', '/permissions.json', '/permissions.json.*.tmp'];
    const missing = rules.filter(rule => !existing.has(rule));
    if (missing.length) {
      if (file && !file.isFile()) throw new HarnessError('UNSAFE_STATE_PATH', tr('接口凭据需要工作区 .ohmycli 中的普通 .gitignore 文件。'));
      appendFileSync(ignore, `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
    }
    const metadata = { active: next.active, interfaces: next.interfaces.map(({ apiKey, ...item }) => item) };
    storeKeys(this.directory, next.interfaces, () => writeLocalConfig(this.#path, JSON.stringify(metadata, null, 2) + '\n', 0o600));
    this.#state = next;
  }
}
