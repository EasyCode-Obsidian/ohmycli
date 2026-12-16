import { tr } from './i18n.js';
import { modelText } from './evidence.js';
import type Anthropic from '@anthropic-ai/sdk';
import type { Config } from './config.js';
import { outputReserve } from './budget.js';
import { activeModes, claudeEffort, speedReport } from './model-modes.js';
import { providerConnection } from './provider-connection.js';
import { HarnessError, type ContextRequest, type JsonObject, type ModelReply, type Provider, type ToolDefinition } from './types.js';
import { ClaudeCache, claudeUsage } from './claude-cache.js';

export function claudeTools(tools: ToolDefinition[]): Anthropic.Tool[] {
  return tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters as Anthropic.Tool.InputSchema }));
}

function claudeInput(request: ContextRequest, cacheControl?: Anthropic.CacheControlEphemeral): Pick<Anthropic.MessageCreateParams, 'system' | 'messages'> {
  const system: Anthropic.TextBlockParam[] = [];
  if (request.system) system.push({ type: 'text', text: request.system, ...(cacheControl ? { cache_control: cacheControl } : {}) });
  const messages: Anthropic.MessageParam[] = [];
  const appendUser = (block: Anthropic.TextBlockParam | Anthropic.ToolResultBlockParam): void => {
    const preceding = messages.at(-1);
    if (preceding?.role === 'user' && Array.isArray(preceding.content)) preceding.content.push(block);
    else messages.push({ role: 'user', content: [block] });
  };
  appendUser({ type: 'text', text: `Harness context data:\n${request.snapshot}`, ...(cacheControl ? { cache_control: cacheControl } : {}) });
  for (const item of request.items) {
    switch (item.kind) {
      case 'guidance': system.push({ type: 'text', text: item.text }); break;
      case 'assistant': messages.push({ role: 'assistant', content: item.reply.replay as unknown as Anthropic.ContentBlockParam[] }); break;
      case 'tool': appendUser({ type: 'tool_result', tool_use_id: item.callId, content: item.text }); break;
      default: appendUser({ type: 'text', text: modelText(item) });
    }
  }
  // Cache the phase prefix and the growing conversation without marking signed thinking blocks.
  const last = messages.findLast(message => message.role === 'user')?.content;
  if (cacheControl && Array.isArray(last)) {
    const block = last.at(-1);
    if (block?.type === 'text' || block?.type === 'tool_result') block.cache_control = cacheControl;
  }
  return { system, messages };
}

export class ClaudeProvider implements Provider {
  readonly kind = 'claude';
  readonly identity: string;
  private readonly connection: ReturnType<typeof providerConnection>;
  private client?: Promise<Anthropic>;
  private readonly cache = new ClaudeCache();

  constructor(readonly config: Config, apiKey?: string | null, interfaceId?: string) {
    this.connection = providerConnection(config, apiKey, interfaceId);
    this.identity = this.connection.identity;
  }

  async generate(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal): Promise<ModelReply> {
    const started = performance.now();
    const timeout = AbortSignal.timeout(this.config.requestTimeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    deadline.throwIfAborted();
    const { key, url } = this.connection;
    const { speedMode, claudeAdaptiveThinking } = activeModes(this.config);
    const effort = claudeEffort(this.config.reasoningEffort);
    const baseURL = url.href.replace(/\/+$/, '').replace(/\/v1$/, '');
    const client = await (this.client ??= import('@anthropic-ai/sdk').then(({ default: Client }) => new Client({
      apiKey: key || 'local-no-key', authToken: null, baseURL, timeout: this.config.requestTimeoutMs, logLevel: 'off',
      fetchOptions: { redirect: 'error' },
    })));
    let visibleText = false;
    let firstTokenMs: number | null = null;
    const forward = (text: string): void => {
      if (!text) return;
      firstTokenMs ??= performance.now() - started;
      visibleText = true;
      onText?.(text);
    };
    for (let attempt = 1; ; attempt++) {
      deadline.throwIfAborted();
      const cache = this.cache.policy(this.config);
      const tools = claudeTools(request.tools);
      const input: Anthropic.MessageCreateParamsNonStreaming = { model: this.config.model, max_tokens: outputReserve(this.config), ...claudeInput(request, cache.control),
        ...(speedMode === 'fast' ? { speed: 'fast' } : {}),
        ...(claudeAdaptiveThinking ? { thinking: { type: 'adaptive' } } : {}),
        ...(effort ? { output_config: { effort } } : {}),
        ...(tools.length ? { tools } : {}) };
      const options = { signal: deadline, maxRetries: this.config.streamRetries,
        ...(speedMode === 'fast' ? { headers: { 'anthropic-beta': 'fast-mode-2026-02-01' } } : {}) };
      try {
        let message: Anthropic.Message;
        let deltaUsage: Partial<Anthropic.Usage> = {};
        if (this.config.stream) {
          const stream = client.messages.stream(input, options);
          stream.on('text', forward);
          stream.on('streamEvent', event => {
            if (event.type === 'message_delta') {
              const usage = event.usage as Partial<Anthropic.Usage>;
              if (usage.cache_creation) deltaUsage = { cache_creation: usage.cache_creation };
              if (usage.speed) deltaUsage.speed = usage.speed;
            }
            if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') firstTokenMs ??= performance.now() - started;
          });
          message = await stream.finalMessage();
        } else message = await client.messages.create(input, options);
        deadline.throwIfAborted();
        if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'tool_use' && message.stop_reason !== 'stop_sequence') {
          throw new HarnessError('INCOMPLETE_RESPONSE', tr('Claude {0}，本轮工具未执行。', message.stop_reason ?? tr('缺少结束状态')));
        }
        const calls = message.content.flatMap(block => block.type === 'tool_use' ? [
          { id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        ] : []);
        const text = message.content.map(block => block.type === 'text' ? block.text : '').join('');
        if (!visibleText) forward(text);
        if (calls.length) firstTokenMs ??= performance.now() - started;
        return { text, calls, replay: message.content as unknown as JsonObject[], firstTokenMs,
          ...(speedMode === 'fast' ? { inference: speedReport(speedMode, deltaUsage.speed ?? message.usage?.speed) } : {}),
          cacheHints: { breakpoints: cache.status, keyEnabled: false, adapterAttempts: attempt, ...(cache.ttl ? { ttl: cache.ttl } : {}) },
          usage: claudeUsage({ ...message.usage, ...deltaUsage }),
        };
      } catch (error) {
        deadline.throwIfAborted();
        if (visibleText || !this.cache.fallback(error, cache.ttl)) throw error;
      }
    }
  }
}
