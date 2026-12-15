import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { configSchema, type Config } from '../src/config.js';
import { Store } from '../src/store.js';
import { setLanguage } from '../src/i18n.js';
import { Harness } from '../src/harness.js';
import type { ContextRequest, ModelReply, Provider, ToolCall } from '../src/types.js';

setLanguage('zh');

export function reply(text: string, calls: ToolCall[] = [], kind: 'chat' | 'responses' = 'chat'): ModelReply {
  return { text, calls, firstTokenMs: 1, usage: { reported: true, inputTokens: 100, outputTokens: 20, cachedTokens: 50, cacheWriteTokens: 0 },
    replay: kind === 'chat'
      ? [{ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } : {}) }]
      : [...(text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }] : []), ...calls.map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.arguments }))],
  };
}
export const call = (id: string, name: string, args: unknown): ToolCall => ({ id, name, arguments: JSON.stringify(args) });

export class ScriptedProvider implements Provider {
  identity = 'chat:offline-test';
  kind = 'chat' as const;
  requests: ContextRequest[] = [];
  constructor(readonly script: Array<ModelReply | ((request: ContextRequest) => ModelReply | Promise<ModelReply>)>) {}
  async generate(request: ContextRequest, onText?: (text: string) => void): Promise<ModelReply> {
    this.requests.push(structuredClone(request));
    const next = this.script.shift();
    if (!next) throw new Error('Unexpected model call');
    const result = typeof next === 'function' ? await next(request) : next;
    if (result.text) onText?.(result.text);
    return result;
  }
}

export function fixture(script: ConstructorParameters<typeof ScriptedProvider>[0] = [], overrides: Partial<Config> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ohmycli-test-'));
  const store = new Store(root, { userDirectory: join(root, '.ohmycli', 'test-user') });
  const config = configSchema.parse({ provider: 'chat', permissionMode: 'full-access', language: 'zh', ...overrides });
  const provider = new ScriptedProvider(script);
  const session = store.createSession(provider.identity);
  const harness = new Harness(store, config, provider, session);
  return { root, store, config, provider, session, harness, close() {
    store.close();
    // Delete only the concrete temporary workspace created by this fixture.
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (!rel.startsWith('ohmycli-test-') || rel.includes('..') || rel.includes('/') || rel.includes('\\')) throw new Error('Invalid cleanup target');
    rmSync(root, { recursive: true, force: true });
  } };
}
