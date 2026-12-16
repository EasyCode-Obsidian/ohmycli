import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { languages, tr } from './i18n.js';
import { HarnessError, providerKinds, type ProviderKind } from './types.js';
import { ensureScopeDirectory, readScopeFile, scopePaths, storageScopes, userScopeDirectory } from './scopes.js';
import { permissionMode, readPermissions } from './permissions/policy.js';
import { editScopeFile } from './settings-file.js';
import { parseCompressionThreshold, parseTokenAmount } from './token-settings.js';
export { editScopeFile, writeLocalConfig } from './settings-file.js';

export const maxBackgroundTimeoutMs = 24 * 60 * 60 * 1000;
export const defaultAssistantName = '助手';
export const defaultUserName = '你';
export const defaultBaseURL = 'https://api.openai.com/v1';
const openAIDefaults = { baseURL: defaultBaseURL, apiKeyEnv: 'OPENAI_API_KEY' };
export const providerDefaults = {
  responses: openAIDefaults,
  chat: openAIDefaults,
  claude: { baseURL: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  gemini: { baseURL: 'https://generativelanguage.googleapis.com/v1beta', apiKeyEnv: 'GEMINI_API_KEY' },
} as const;
export const providerSchema = z.enum(providerKinds);
export const speedModes = ['auto', 'fast', 'ultrafast'] as const;
export const defaultModelContextTokens = 128_000;
const defaultWorkingTarget = 64_000;
const compressionThreshold = z.union([
  z.number().int().min(1000).max(10_000_000),
  z.string().regex(/^(?:[1-9]\d?|100)%$/),
]);

export function switchedProviderDefaults(current: ProviderKind, next: ProviderKind): Partial<typeof openAIDefaults> {
  return providerDefaults[current].baseURL === providerDefaults[next].baseURL ? {} : providerDefaults[next];
}

export const configSchema = z.object({
  language: z.enum(languages).default('auto'),
  storageScope: z.enum(storageScopes).default('project'),
  provider: providerSchema.default('responses'),
  model: z.string().default(''),
  baseURL: z.url().optional(),
  apiKeyEnv: z.string().min(1).optional(),
  softContextTokens: z.number().int().min(1000).default(defaultWorkingTarget),
  maxContextTokens: z.number().int().min(2000).max(10000000).nullable().default(null),
  minContextTokens: z.number().int().min(1000).max(10000000).optional(),
  contextBudgetMode: z.enum(['adaptive', 'fixed']).default('adaptive'),
  modelContextTokens: z.number().int().min(2000).max(10000000).nullable().default(null),
  contextReserveTokens: z.number().int().min(0).max(1000000).default(8192),
  autoCompact: z.boolean().default(true),
  compressionThreshold: compressionThreshold.optional(),
  phaseCheckpointTokens: z.number().int().min(4000).max(1000000).optional(),
  maxOutputTokens: z.number().int().min(256).nullable().default(null),
  maxToolRounds: z.number().int().min(1).nullable().default(null),
  inlineToolTokens: z.number().int().min(256).default(64_000),
  workingSetTokens: z.number().int().min(256).default(32_000),
  toolHistoryTokens: z.number().int().min(2000).nullable().default(null),
  requestTimeoutMs: z.number().int().min(1000).default(180000),
  backgroundTimeoutMs: z.number().int().min(100).max(maxBackgroundTimeoutMs).default(300000),
  encoding: z.enum(['o200k_base', 'cl100k_base']).default('o200k_base'),
  stream: z.boolean().default(true),
  chatTokenLimit: z.enum(['max_tokens', 'max_completion_tokens']).default('max_completion_tokens'),
  allowCommands: z.boolean().default(false),
  permissionMode: permissionMode.default('standard'),
  strictTools: z.boolean().default(true),
  lazyTools: z.boolean().default(true),
  webSearch: z.boolean().default(true),
  preloadFiles: z.boolean().default(true),
  contextAssembly: z.enum(['classic', 'hybrid']).default('hybrid'),
  promptCacheKey: z.boolean().default(true),
  promptCacheScope: z.enum(['workspace', 'session']).default('workspace'),
  promptCacheBreakpoints: z.enum(['auto', 'on', 'explicit', 'off']).default('auto'),
  promptCacheTTL: z.enum(['5m', '1h']).default('5m'),
  streamRetries: z.number().int().min(0).max(3).default(1),
  chatStreamUsage: z.boolean().default(true),
  speedMode: z.enum(speedModes).default('auto'),
  persistentReasoning: z.boolean().default(false),
  persistentBackend: z.enum(['cli', 'native']).default('cli'),
  claudeAdaptiveThinking: z.boolean().default(false),
  reasoningEffort: z.string().optional(),
  uiAnimations: z.boolean().default(true),
  uiCompactMessages: z.boolean().default(true),
  uiMouse: z.boolean().default(true),
  uiScrollLines: z.number().int().min(1).max(20).default(3),
  uiMaxWidth: z.number().int().min(24).max(1000).nullable().default(null),
  uiChatWidth: z.number().int().min(24).max(1000).default(144),
  uiExpandedWidth: z.number().int().min(24).max(1000).default(168),
  uiProseWidth: z.number().int().min(20).max(1000).default(120),
  uiEditorRows: z.number().int().min(1).max(40).default(12),
  uiSidebarHidden: z.boolean().default(false),
  uiRememberSidebar: z.boolean().default(true),
  uiAssistantName: z.string().trim().min(1).default(defaultAssistantName),
  uiUserName: z.string().trim().min(1).default(defaultUserName),
  maxRunInputTokens: z.number().int().min(1000).nullable().default(null),
  repeatedFailureLimit: z.number().int().min(2).max(20).default(3),
  pricing: z.object({ input: z.number().nonnegative(), cachedInput: z.number().nonnegative(), output: z.number().nonnegative(), cacheWrite: z.number().nonnegative().nullable() }).strict().nullable().default(null),
}).strict().superRefine((c, ctx) => {
  if (c.maxContextTokens !== null && c.minContextTokens !== undefined && c.minContextTokens > c.maxContextTokens) ctx.addIssue({ code: 'custom', message: tr('minContextTokens 不能大于 maxContextTokens。') });
  if ((c.modelContextTokens ?? defaultModelContextTokens) < (c.maxOutputTokens ?? 256) + c.contextReserveTokens + 1000) ctx.addIssue({ code: 'custom', message: tr('模型窗口扣除输出和安全预留后，至少需保留 1,000 个输入 token。请增大模型窗口或调小预留。') });
}).transform(c => ({ ...c, baseURL: c.baseURL ?? providerDefaults[c.provider].baseURL,
  apiKeyEnv: c.apiKeyEnv ?? providerDefaults[c.provider].apiKeyEnv,
  compressionThreshold: c.compressionThreshold ?? c.phaseCheckpointTokens ?? '80%',
  minContextTokens: c.minContextTokens ?? Math.min(defaultWorkingTarget, c.maxContextTokens ?? Infinity, c.contextBudgetMode === 'fixed' ? c.softContextTokens : Infinity) }));
export type Config = z.infer<typeof configSchema>;

export function adjustInputCeiling(config: Config, changes: Partial<Config>): Partial<Config> {
  if (changes.maxContextTokens != null && changes.minContextTokens === undefined && changes.maxContextTokens < config.minContextTokens) {
    return { ...changes, minContextTokens: changes.maxContextTokens };
  }
  return changes;
}

export function apiEndpoint(baseURL: string): URL {
  const url = URL.parse(baseURL);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HarnessError('INVALID_BASE_URL', tr('请输入 HTTP(S) 接口地址。地址中不能包含账号密码、查询参数或片段。'));
  }
  return url;
}

export function expandSetting(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z_0-9]*)\}/g, (_match, name: string) => {
    if (/key|secret|password|token|auth|credential/i.test(name) || !process.env[name]) {
      throw new HarnessError('INVALID_VARIABLE', tr('配置变量 {0} 未设置或不是公开配置变量。密钥请使用 apiKeyEnv。', name));
    }
    return process.env[name]!;
  });
}

function resolveVariables(settings: Record<string, unknown>) {
  for (const key of ['baseURL', 'model', 'provider', 'modelContextTokens', 'compressionThreshold', 'promptCacheBreakpoints', 'promptCacheTTL', 'speedMode', 'reasoningEffort']) {
    const source = settings[key];
    if (typeof source !== 'string') continue;
    const value = expandSetting(source);
    settings[key] = key === 'modelContextTokens' ? parseTokenAmount(value) : key === 'compressionThreshold' ? parseCompressionThreshold(value) : value;
  }
  return settings;
}

export function endpointVariable(protocol: unknown): string | undefined {
  return process.env.OHMYCLI_BASE_URL || (protocol === 'claude' ? process.env.ANTHROPIC_BASE_URL : protocol === 'gemini' ? process.env.GEMINI_BASE_URL : process.env.OPENAI_BASE_URL);
}

export function workspaceSettings(values: Record<string, unknown>): Record<string, unknown> {
  const { profile: _legacyProfile, allowCommands: _legacyCommands, maxToolRounds, inlineToolTokens, toolHistoryTokens,
    repeatedFailureLimit: _legacyFailures, phaseCheckpointTokens, ...settings } = values;
  const oldDefaults = phaseCheckpointTokens !== undefined && maxToolRounds !== undefined && inlineToolTokens !== undefined && toolHistoryTokens !== undefined;
  if (oldDefaults) {
    if (settings.minContextTokens === 16000) delete settings.minContextTokens;
    if (settings.softContextTokens === 24000 && settings.contextBudgetMode !== 'fixed') delete settings.softContextTokens;
    if (settings.workingSetTokens === 6000) delete settings.workingSetTokens;
    if (settings.maxOutputTokens === 4096) delete settings.maxOutputTokens;
    if (settings.maxRunInputTokens === 5000000) delete settings.maxRunInputTokens;
  }
  if (phaseCheckpointTokens !== undefined && (!oldDefaults || phaseCheckpointTokens !== 12000)) settings.compressionThreshold ??= phaseCheckpointTokens;
  return settings;
}

export function loadConfig(root: string, overrides: Record<string, unknown> = {}, userDirectory = userScopeDirectory()): Config {
  const paths = scopePaths(root, userDirectory);
  const layer = (directory: string) => workspaceSettings((readScopeFile(directory, 'config.json') ?? {}) as Record<string, unknown>);
  const user = layer(paths.user);
  const file = layer(paths.project);
  const policy = readPermissions(paths);
  if (file.permissionMode === 'full-access') delete file.permissionMode;
  if (policy) file.permissionMode = policy.mode;
  const env: Record<string, unknown> = {};
  if (process.env.OHMYCLI_LANGUAGE) env.language = process.env.OHMYCLI_LANGUAGE;
  if (process.env.OHMYCLI_MODEL) env.model = process.env.OHMYCLI_MODEL;
  if (process.env.OHMYCLI_PROVIDER) env.provider = process.env.OHMYCLI_PROVIDER;
  if (process.env.OHMYCLI_STORAGE_SCOPE) env.storageScope = process.env.OHMYCLI_STORAGE_SCOPE;
  if (process.env.OHMYCLI_CONTEXT_WINDOW) env.modelContextTokens = process.env.OHMYCLI_CONTEXT_WINDOW;
  if (process.env.OHMYCLI_COMPRESSION_THRESHOLD) env.compressionThreshold = process.env.OHMYCLI_COMPRESSION_THRESHOLD;
  if (process.env.OHMYCLI_PERMISSION_MODE) env.permissionMode = process.env.OHMYCLI_PERMISSION_MODE;
  if (process.env.OHMYCLI_CACHE_MODE) env.promptCacheBreakpoints = process.env.OHMYCLI_CACHE_MODE;
  if (process.env.OHMYCLI_CACHE_TTL) env.promptCacheTTL = process.env.OHMYCLI_CACHE_TTL;
  if (process.env.OHMYCLI_SPEED) env.speedMode = process.env.OHMYCLI_SPEED;
  if (process.env.OHMYCLI_PERSISTENT_REASONING) env.persistentReasoning = z.stringbool().parse(process.env.OHMYCLI_PERSISTENT_REASONING);

  let settings: Record<string, unknown> = {};
  for (const layer of [user, file, { ...env, allowCommands: true, ...overrides }]) {
    if (typeof layer.provider === 'string') layer.provider = expandSetting(layer.provider);
    const previous = providerSchema.safeParse(settings.provider ?? 'responses').data;
    const next = providerSchema.safeParse(layer.provider).data;
    const defaults = previous && next ? switchedProviderDefaults(previous, next) : {};
    settings = { ...settings, ...defaults, ...layer };
  }
  const address = endpointVariable(settings.provider);
  if (!overrides.baseURL && address) settings.baseURL = address;
  const config = configSchema.parse(resolveVariables(settings));
  apiEndpoint(config.baseURL);
  return config;
}

export function saveWorkspaceSettings(directory: string, changes: Record<string, unknown>, create = false): void {
  if (create) {
    ensureScopeDirectory(directory);
    writeFileSync(resolve(directory, 'config.json'), JSON.stringify(workspaceSettings(changes), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return;
  }
  editScopeFile(directory, 'config.json', current => ({ ...workspaceSettings((current ?? {}) as Record<string, unknown>), ...workspaceSettings(changes) }));
}
