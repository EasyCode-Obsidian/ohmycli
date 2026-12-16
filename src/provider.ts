import { tr } from './i18n.js';
import { modelText } from './evidence.js';
import OpenAI from 'openai';
import type { ReasoningEffort } from 'openai/resources/shared';
import { toResponseInputItems } from 'openai/lib/responses/ResponseInputItems';
import { setTimeout as delay, setImmediate as yieldImmediate } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { defaultBaseURL, type Config } from './config.js';
import { activeModes, deadlineExceeded, deadlineItem, nativePersistent, remainingReasoningMs, speedReport, turnDeadline } from './model-modes.js';
import { ClaudeProvider } from './provider-claude.js';
import { GeminiProvider } from './provider-gemini.js';
import { providerConnection } from './provider-connection.js';
import { HarnessError, type ContextRequest, type JsonObject, type ModelReply, type Provider, type ToolCall, type Usage } from './types.js';

export { providerIdentity } from './provider-connection.js';

function incompleteResponse(response: OpenAI.Responses.Response, limit: number | null): HarnessError {
  if (response.incomplete_details?.reason === 'reasoning_deadline_exceeded') return deadlineExceeded();
  if (response.incomplete_details?.reason === 'max_output_tokens') {
    const detail = limit === null ? tr('本次未指定输出上限，请检查模型或网关限制') : tr('可在「模型与请求」调高或清空单次输出上限（当前 {0}）', limit);
    return new HarnessError('INCOMPLETE_RESPONSE', tr('已达输出限制（max_output_tokens）。{0}。本轮工具未执行。', detail));
  }
  const detail = response.error ?? response.incomplete_details;
  return new HarnessError('INCOMPLETE_RESPONSE', detail ? `Model response did not complete: ${JSON.stringify(detail)}` : `Response status: ${response.status}`);
}

const clockItems = new Set(['reasoning_deadline', 'clock_call', 'clock_call_output', 'current_time_reminder']);

export function responsesInput(request: ContextRequest, breakpoints = false, persistent = true): OpenAI.Responses.ResponseInput {
  const text = (value: string): string | OpenAI.Responses.ResponseInputText[] => breakpoints
    ? [{ type: 'input_text', text: value, prompt_cache_breakpoint: { mode: 'explicit' } }] : value;
  const input: OpenAI.Responses.ResponseInput = [
    { role: 'developer', content: text(request.system) },
    { role: 'user', content: `Harness context data:\n${request.snapshot}` },
  ];
  if (persistent && request.reasoningDeadline) input.push(request.reasoningDeadline);
  for (const item of request.items) {
    if (item.kind === 'guidance') input.push({ role: 'developer', content: text(item.text) });
    else if (item.kind === 'user' || item.kind === 'notice') input.push({ role: 'user', content: modelText(item) });
    else if (item.kind === 'assistant') {
      const replay = item.reply.replay as unknown as OpenAI.Responses.ResponseInput;
      for (const entry of replay) {
        if (!persistent && entry.type && clockItems.has(entry.type)) continue;
        if (entry.type === 'configuration_update' && (persistent ? entry.reasoning?.effort != null : entry.reasoning?.experimental?.persistent)) {
          if (entry.text) input.push({ type: 'configuration_update', text: entry.text });
        } else input.push(entry);
      }
    }
    else if (item.kind === 'tool') input.push({ type: 'function_call_output', call_id: item.callId, output: text(item.text) });
  }
  return input;
}

export function chatMessages(request: ContextRequest, breakpoints = false): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const text = (value: string): string | OpenAI.Chat.Completions.ChatCompletionContentPartText[] => breakpoints
    ? [{ type: 'text', text: value, prompt_cache_breakpoint: { mode: 'explicit' } }] : value;
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: text(request.system) },
    { role: 'user', content: `Harness context data:\n${request.snapshot}` },
  ];
  for (const item of request.items) {
    if (item.kind === 'guidance') messages.push({ role: 'system', content: text(item.text) });
    else if (item.kind === 'user' || item.kind === 'notice') messages.push({ role: 'user', content: modelText(item) });
    else if (item.kind === 'assistant') messages.push(...item.reply.replay as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[]);
    else if (item.kind === 'tool') messages.push({ role: 'tool', tool_call_id: item.callId, content: text(item.text) });
  }
  return messages;
}

const zeroUsage = (): Usage => ({ reported: false, inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 });
// Avoid rediscovering unsupported parameters in every session. Account-specific, bounded and
// short-lived; the credential itself is never retained in the key or written to diagnostics.
const cacheCompatibility = new Map<string, { expiresAt: number; keyRejected: boolean; breakpointsRejected: boolean }>();

export function createProvider(config: Config, apiKey?: string | null, interfaceId?: string): Provider {
  switch (config.provider) {
    case 'claude': return new ClaudeProvider(config, apiKey, interfaceId);
    case 'gemini': return new GeminiProvider(config, apiKey, interfaceId);
    default: return new OpenAIProvider(config, apiKey, interfaceId);
  }
}

export class OpenAIProvider implements Provider {
  readonly client: OpenAI;
  readonly identity: string;
  readonly kind: 'responses' | 'chat';
  private compatibilityKey: string;
  private readonly directEndpoint: boolean;
  constructor(readonly config: Config, apiKey?: string | null, interfaceId?: string) {
    if (config.provider !== 'responses' && config.provider !== 'chat') throw new HarnessError('INVALID_PROVIDER', tr('请选择 OpenAI Responses 或 Chat Completions 协议。'));
    const { key, identity, url } = providerConnection(config, apiKey, interfaceId);
    this.client = new OpenAI({ apiKey: key || 'local-no-key', baseURL: config.baseURL, timeout: config.requestTimeoutMs, maxRetries: 1,
      fetchOptions: { redirect: 'error' } });
    this.kind = config.provider;
    this.identity = identity;
    this.directEndpoint = url.origin === new URL(defaultBaseURL).origin;
    this.compatibilityKey = createHash('sha256').update(this.identity + '\0' + (key ?? '')).digest('hex');
    const previous = cacheCompatibility.get(this.compatibilityKey);
    if (previous && previous.expiresAt > Date.now()) {
      this.cacheKeyRejected = previous.keyRejected;
      this.breakpointsRejected = previous.breakpointsRejected;
    }
  }
  private cacheKeyRejected = false;
  private breakpointsRejected = false;
  private rememberCompatibility(): void {
    if (cacheCompatibility.size >= 32 && !cacheCompatibility.has(this.compatibilityKey)) cacheCompatibility.delete(cacheCompatibility.keys().next().value!);
    cacheCompatibility.set(this.compatibilityKey, { expiresAt: Date.now() + 15 * 60 * 1000, keyRejected: this.cacheKeyRejected, breakpointsRejected: this.breakpointsRejected });
  }
  private toolPayloads = new WeakMap<ContextRequest['tools'], { strict: boolean; responses: OpenAI.Responses.Tool[]; chat: OpenAI.Chat.Completions.ChatCompletionTool[] }>();
  private cacheBreakpoints(): boolean {
    if (this.breakpointsRejected) return false;
    const mode = this.config.promptCacheBreakpoints;
    if (mode !== 'auto') return mode !== 'off';
    if (!this.directEndpoint) return false;
    const match = /^gpt-(\d+)(?:\.(\d+))?(?:[-.]|$)/.exec(this.config.model);
    return !!match && (Number(match[1]) >= 6 || (Number(match[1]) === 5 && Number(match[2]) >= 6));
  }
  private tools(request: ContextRequest) {
    let payload = this.toolPayloads.get(request.tools);
    if (!payload || payload.strict !== this.config.strictTools) {
      payload = { strict: this.config.strictTools,
        responses: request.tools.map(t => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.parameters, strict: this.config.strictTools })),
        chat: request.tools.map(t => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters, strict: this.config.strictTools } })),
      };
      this.toolPayloads.set(request.tools, payload);
    }
    return payload;
  }
  async generate(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal, onSummary?: (summary: string) => void): Promise<ModelReply> {
    const generationStarted = performance.now();
    // Let completed response/socket drain callbacks run before dispatching the
    // next request. Synchronous tool/context work alone does not yield to them.
    try { await yieldImmediate(undefined, signal ? {signal} : {}); }
    catch(error) { signal?.throwIfAborted(); throw error; }
    let streamed = false;
    let rateLimitRetries = 0;
    let streamRetries = 0;
    let adapterAttempts = 0;
    const forward = (text: string): void => { if (text.length) streamed = true; onText?.(text); };
    for (;;) {
      try {
        adapterAttempts++;
        const attemptOffset = performance.now() - generationStarted;
        const reply = this.kind === 'responses' ? await this.responses(request, forward, signal, onSummary) : await this.chat(request, forward, signal);
        // The SDK can end iteration normally when its stream is aborted,
        // including after a completion event but before the connection closes.
        signal?.throwIfAborted();
        if (reply.firstTokenMs !== null) reply.firstTokenMs += attemptOffset;
        if (reply.streamTimings) {
          // Only timestamps shift across adapter attempts; counts and gap durations do not.
          for (const key of ['firstEventMs','firstTextMs','firstArgumentsMs','lastTextMs','lastArgumentsMs','lastContentMs','completedMs','streamEndMs'] as const) {
            const value = reply.streamTimings[key];
            if (value != null) reply.streamTimings[key] = value + attemptOffset;
          }
        }
        // A failed stream may already have consumed tokens without returning usage.
        if (streamRetries) reply.usage.reported = false;
        reply.cacheHints = { breakpoints: this.breakpointsRejected ? 'unsupported' : this.cacheBreakpoints() ? 'enabled' : 'disabled', keyEnabled: !!this.cacheKey(request), adapterAttempts };
        return reply;
      } catch (error) {
        signal?.throwIfAborted();
        const message = error instanceof Error ? error.message : '';
        const unsupported = /not supported|unsupported|unknown parameter|unrecognized|not permitted/i.test(message);
        const parameterRejected = error instanceof OpenAI.APIError && (error.status === 400 || error.status === 422 || error.status === undefined && unsupported)
          || error instanceof HarnessError && ['PROVIDER_ERROR', 'INCOMPLETE_RESPONSE'].includes(error.code) && unsupported;
        if (nativePersistent(this.config) && request.purpose !== 'review' && !(error instanceof OpenAI.APIError && parameterRejected)) throw error;
        if (!streamed && this.cacheBreakpoints() && parameterRejected && /prompt_cache_(?:options|breakpoint)/i.test(message)) {
          this.breakpointsRejected = true; this.rememberCompatibility(); continue;
        }
        // A rejected request ran no tools. Back off briefly for shared endpoint concurrency limits;
        // never retry a partly displayed response, and keep user interruption immediately effective.
        if (!streamed && error instanceof OpenAI.APIError && error.status === 429 && error.code !== 'insufficient_quota' && rateLimitRetries < 2) {
          await delay(1000 * 2 ** rateLimitRetries++, undefined, signal ? { signal } : {});
          continue;
        }
        // Some compatible endpoints reject unknown parameters; drop the cache hint once and resend.
        if (!streamed && !this.cacheKeyRejected && this.cacheKey(request) && parameterRejected && /prompt_cache_key/i.test(message)) {
          this.cacheKeyRejected = true; this.rememberCompatibility(); continue;
        }
        // A request that ended before any visible output and before any tool ran is safe to resend unchanged.
        const transient = (error instanceof HarnessError && error.retryable)
          || (error instanceof OpenAI.APIConnectionError && !(error instanceof OpenAI.APIConnectionTimeoutError))
          || (error instanceof TypeError && error.cause instanceof Error
            && ['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE'].includes(String((error.cause as NodeJS.ErrnoException).code)));
        if (!transient || streamed || streamRetries++ >= this.config.streamRetries) throw error;
      }
    }
  }
  private cacheKey(request: ContextRequest): string | undefined {
    return this.config.promptCacheKey && !this.cacheKeyRejected && request.cacheKey ? request.cacheKey : undefined;
  }
  private cacheKeyParam(request: ContextRequest): { prompt_cache_key: string } | Record<string, never> {
    const key = this.cacheKey(request);
    return key ? { prompt_cache_key: key } : {};
  }
  private async responses(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal, onSummary?: (summary: string) => void): Promise<ModelReply> {
    const started = performance.now();
    const { speedMode } = activeModes(this.config);
    const persistentReasoning = nativePersistent(this.config) && request.purpose !== 'review';
    const previousDeadline = persistentReasoning ? turnDeadline(request) : undefined;
    const options = { ...(signal ? { signal } : {}), ...(persistentReasoning ? { timeout: remainingReasoningMs(previousDeadline?.deadline), maxRetries: 0 } : {}) };
    const timings: NonNullable<ModelReply['streamTimings']> = {firstEventMs:null,firstTextMs:null,firstArgumentsMs:null,lastTextMs:null,lastArgumentsMs:null,lastContentMs:null,completedMs:null,streamEndMs:null};
    const gaps = {eventCount:0,contentDeltas:0,maxEventGapMs:null as number|null,maxContentGapMs:null as number|null};
    let lastEventMs: number | null = null;
    let firstTokenMs: number | null = null;
    const mark = (): void => { firstTokenMs ??= performance.now() - started; };
    const body: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
      model: this.config.model, input: responsesInput(request, this.cacheBreakpoints(), persistentReasoning), store: false,
      ...(speedMode !== 'auto' ? { service_tier: speedMode } : {}),
      include: ['reasoning.encrypted_content'],
      ...(this.config.maxOutputTokens !== null ? { max_output_tokens: this.config.maxOutputTokens } : {}),
      ...(request.purpose === 'review' ? {} : { tools: persistentReasoning ? [...this.tools(request).responses, { type: 'clock' as const }] : this.tools(request).responses }),
      ...(this.cacheBreakpoints() ? { prompt_cache_options: { mode: 'implicit' as const } } : {}),
      ...(persistentReasoning ? { reasoning: { experimental: { persistent: { deadline: '24h' } } } }
        : this.config.reasoningEffort ? { reasoning: { effort: this.config.reasoningEffort as ReasoningEffort } } : {}),
      ...this.cacheKeyParam(request),
    };
    let response: OpenAI.Responses.Response | undefined;
    let summary = '';
    if (this.config.stream) {
      const stream = await this.client.responses.create({ ...body, stream: true }, options);
      for await (const event of stream) {
        const elapsed = performance.now() - started;
        gaps.eventCount++;
        if (lastEventMs !== null) gaps.maxEventGapMs = Math.max(gaps.maxEventGapMs ?? 0, elapsed-lastEventMs);
        lastEventMs = elapsed;
        timings.firstEventMs ??= elapsed;
        if ((event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta' || event.type === 'response.function_call_arguments.delta') && event.delta.length) {
          gaps.contentDeltas++;
          if (timings.lastContentMs !== null) gaps.maxContentGapMs = Math.max(gaps.maxContentGapMs ?? 0, elapsed-timings.lastContentMs);
        }
        if (event.type === 'response.reasoning_summary_text.delta' && event.delta) {
          summary = (summary + event.delta).slice(-4096);
          onSummary?.(summary);
        }
        if ((event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') && event.delta.length) {
          timings.firstTextMs ??= elapsed; timings.lastTextMs = elapsed; timings.lastContentMs = elapsed;
          mark(); onText?.(event.delta);
        }
        if (event.type === 'response.function_call_arguments.delta' && event.delta.length) {
          timings.firstArgumentsMs ??= elapsed; timings.lastArgumentsMs = elapsed; timings.lastContentMs = elapsed;
          mark();
        }
        if (event.type === 'response.completed') timings.completedMs = elapsed;
        if (event.type === 'response.completed') response = event.response;
        if (event.type === 'response.failed' || event.type === 'response.incomplete') {
          throw incompleteResponse(event.response, this.config.maxOutputTokens);
        }
        if (event.type === 'error') throw new HarnessError('PROVIDER_ERROR', event.message);
      }
      timings.streamEndMs = performance.now() - started;
      timings.gaps = gaps;
      if (!response) throw new HarnessError('INCOMPLETE_RESPONSE', 'Response stream ended without response.completed; no tools were executed', true);
    } else {
      response = await this.client.responses.create(body, options);
    }
    if (response.status !== 'completed') throw incompleteResponse(response, this.config.maxOutputTokens);
    const text = response.output.filter(item => item.type === 'message').flatMap(item => item.content)
      .map(part => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '').join('');
    if (!this.config.stream && text) onText?.(text);
    const reasoningSummary = response.output.filter(item => item.type === 'reasoning')
      .flatMap(item => item.summary ?? []).filter(part => part.type === 'summary_text' && typeof part.text === 'string')
      .map(part => part.text).join('\n').slice(-4096) || summary;
    const calls = response.output.filter(item => item.type === 'function_call').map(item => ({ id: item.call_id, name: item.name, arguments: item.arguments }));
    const replay = toResponseInputItems(response.output) as unknown as JsonObject[];
    const inference = speedReport(speedMode, response.service_tier);
    if (persistentReasoning) {
      inference.deadline = (deadlineItem(replay) ?? previousDeadline)?.deadline ?? null;
      if (calls.length && !inference.deadline) throw new HarnessError('PERSISTENT_UNCONFIRMED', tr('服务端未返回持久推理截止时间，本轮工具未执行。请检查模型支持或关闭持久推理。'));
    }
    const details = response.usage?.input_tokens_details as { cached_tokens?: number; cache_write_tokens?: number } | undefined;
    return {
      ...(reasoningSummary ? { reasoningSummary } : {}),
      text, calls, replay, firstTokenMs,
      ...(persistentReasoning || speedMode !== 'auto' ? { inference } : {}),
      ...(this.config.stream ? {streamTimings:timings} : {}),
      usage: { reported: response.usage != null, inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0,
        reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens ?? null, cacheReadReported: typeof details?.cached_tokens === 'number',
        cacheWriteReported: typeof details?.cache_write_tokens === 'number', cachedTokens: details?.cached_tokens ?? 0, cacheWriteTokens: details?.cache_write_tokens ?? 0 },
    };
  }
  private async chat(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal): Promise<ModelReply> {
    const started = performance.now();
    const { speedMode } = activeModes(this.config);
    let served: string | null | undefined;
    let firstTokenMs: number | null = null;
    const mark = (): void => { firstTokenMs ??= performance.now() - started; };
    const body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: this.config.model, messages: chatMessages(request, this.cacheBreakpoints()),
      ...(speedMode === 'fast' ? { service_tier: 'fast' } : {}),
      ...(request.purpose === 'review' ? {} : { tools: this.tools(request).chat }),
      ...(this.cacheBreakpoints() ? { prompt_cache_options: { mode: 'implicit' as const } } : {}),
      ...(this.config.maxOutputTokens !== null ? { [this.config.chatTokenLimit]: this.config.maxOutputTokens } : {}),
      ...(this.config.reasoningEffort ? { reasoning_effort: this.config.reasoningEffort as ReasoningEffort } : {}),
      ...this.cacheKeyParam(request),
    };
    let message: JsonObject;
    let finishReason: string | null = null;
    let usage: Usage = zeroUsage();
    const readUsage = (value: OpenAI.CompletionUsage | undefined): void => {
      const details = value?.prompt_tokens_details as { cached_tokens?: number; cache_write_tokens?: number } | undefined;
      if (value) usage = { reported: true, inputTokens: value.prompt_tokens, outputTokens: value.completion_tokens,
        reasoningTokens: value.completion_tokens_details?.reasoning_tokens ?? null, cacheReadReported: typeof details?.cached_tokens === 'number',
        cacheWriteReported: typeof details?.cache_write_tokens === 'number', cachedTokens: details?.cached_tokens ?? 0, cacheWriteTokens: details?.cache_write_tokens ?? 0 };
    };
    if (this.config.stream) {
      message = { role: 'assistant', content: '' };
      const toolCalls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
      const stream = await this.client.chat.completions.create({ ...body, stream: true, ...(this.config.chatStreamUsage ? { stream_options: { include_usage: true } } : {}) }, signal ? { signal } : {});
      for await (const chunk of stream) {
        served = chunk.service_tier ?? served;
        readUsage(chunk.usage ?? undefined);
        const choice = chunk.choices[0];
        if (!choice) continue;
        finishReason = choice.finish_reason ?? finishReason;
        const delta = (choice.delta ?? {}) as unknown as JsonObject;
        if (typeof delta.content === 'string' && delta.content.length) { mark(); message.content = String(message.content) + delta.content; onText?.(delta.content); }
        // Some compatible reasoning APIs require their private reasoning field on replay.
        // Store it as opaque provider data; never expose it as user-facing text.
        for (const key of ['reasoning_content', 'reasoning', 'refusal']) {
          if (typeof delta[key] === 'string') message[key] = String(message[key] ?? '') + delta[key];
        }
        for (const part of choice.delta?.tool_calls ?? []) {
          if (!Number.isSafeInteger(part.index) || part.index < 0 || part.type && part.type !== 'function') {
            throw new HarnessError('INVALID_TOOL_CALL', 'Provider returned an invalid tool call index or type');
          }
          if (part.function?.arguments?.length) mark();
          const tool = toolCalls.get(part.index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
          if (part.id && part.id !== tool.id) tool.id += part.id;
          if (part.function?.name && part.function.name !== tool.function.name) tool.function.name += part.function.name;
          if (part.function?.arguments) tool.function.arguments += part.function.arguments;
          toolCalls.set(part.index, tool);
        }
      }
      if (toolCalls.size) message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
      if (!message.content) message.content = null;
    } else {
      const response = await this.client.chat.completions.create(body, signal ? { signal } : {});
      served = response.service_tier;
      const choice = response.choices[0];
      if (!choice) throw new HarnessError('EMPTY_RESPONSE', 'Provider returned no choices');
      const raw = choice.message as unknown as JsonObject;
      message = { role: 'assistant', content: raw.content ?? null };
      for (const key of ['tool_calls', 'reasoning_content', 'reasoning', 'refusal']) if (raw[key] !== undefined) message[key] = raw[key];
      finishReason = choice.finish_reason;
      readUsage(response.usage);
      if (typeof message.content === 'string') onText?.(message.content);
    }
    // A missing finish_reason means the stream was cut off; length/content_filter are model outcomes and are not retried.
    if (finishReason !== 'stop' && finishReason !== 'tool_calls') throw new HarnessError('INCOMPLETE_RESPONSE', `Chat response finish_reason=${finishReason}; no tools were executed`, finishReason === null);
    const nativeCalls = (message.tool_calls ?? []) as Array<{ id: string; type: string; function?: { name: string; arguments: string } }>;
    if (!Array.isArray(nativeCalls) || (finishReason === 'tool_calls' && !nativeCalls.length)) {
      throw new HarnessError('INVALID_TOOL_CALL', 'Chat signalled tool calls without a valid call list');
    }
    const calls: ToolCall[] = nativeCalls.map(call => {
      if (!call?.id || call.type !== 'function' || !call.function?.name || typeof call.function.arguments !== 'string') {
        throw new HarnessError('INVALID_TOOL_CALL', 'Provider returned an unsupported or incomplete tool call');
      }
      return { id: call.id, name: call.function.name, arguments: call.function.arguments };
    });
    return { text: typeof message.content === 'string' ? message.content : String(message.refusal ?? ''), calls, replay: [message], usage, firstTokenMs,
      ...(speedMode === 'fast' ? { inference: speedReport(speedMode, served) } : {}) };
  }
}
