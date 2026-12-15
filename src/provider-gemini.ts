import { tr } from './i18n.js';
import { modelText } from './evidence.js';
import { randomUUID } from 'node:crypto';
import type { Content, GenerateContentParameters, GenerateContentResponseUsageMetadata, GoogleGenAI, Part, Tool } from '@google/genai';
import type { Config } from './config.js';
import { providerConnection } from './provider-connection.js';
import { HarnessError, type ContextRequest, type JsonObject, type ModelReply, type Provider, type ToolCall, type ToolDefinition } from './types.js';

export function geminiTools(tools: ToolDefinition[]): Tool[] {
  return tools.length ? [{ functionDeclarations: tools.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }] : [];
}

function functionOutput(text: string): JsonObject {
  try {
    const result: unknown = JSON.parse(text);
    if (result && typeof result === 'object' && !Array.isArray(result)) return result as JsonObject;
  } catch { /* Legacy tool results may be plain text. */ }
  return { output: text };
}

function geminiInput(request: ContextRequest): { system: Content; contents: Content[] } {
  const system: Content = { parts: request.system ? [{ text: request.system }] : [] };
  const contents: Content[] = [{ role: 'user', parts: [{ text: `Harness context data:\n${request.snapshot}` }] }];
  const calls = new Map<string, { name: string; nativeId: string | undefined }>();
  let toolResults: Part[] | undefined;
  for (const item of request.items) {
    if (item.kind === 'tool') {
      const call = calls.get(item.callId);
      if (!call) throw new HarnessError('INVALID_TOOL_CHAIN', `Missing Gemini function call for ${item.callId}`);
      if (!toolResults) {
        toolResults = [];
        contents.push({ role: 'user', parts: toolResults });
      }
      toolResults.push({ functionResponse: { name: call.name, ...(call.nativeId ? { id: call.nativeId } : {}), response: functionOutput(item.text) } });
      calls.delete(item.callId);
      continue;
    }
    toolResults = undefined;
    if (item.kind === 'guidance') system.parts!.push({ text: item.text });
    else if (item.kind === 'assistant') {
      const parts = item.reply.replay as Part[];
      contents.push({ role: 'model', parts });
      let toolIndex = 0;
      for (const part of parts) if (part.functionCall) {
        const call = item.reply.calls[toolIndex++];
        if (call) calls.set(call.id, { name: call.name, nativeId: part.functionCall.id });
      }
    } else contents.push({ role: 'user', parts: [{ text: modelText(item) }] });
  }
  return { system, contents };
}

export class GeminiProvider implements Provider {
  readonly kind = 'gemini';
  readonly identity: string;
  private readonly connection: ReturnType<typeof providerConnection>;
  private client?: Promise<GoogleGenAI>;

  constructor(readonly config: Config, apiKey?: string | null, interfaceId?: string) {
    this.connection = providerConnection(config, apiKey, interfaceId);
    this.identity = this.connection.identity;
  }

  async generate(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal): Promise<ModelReply> {
    const started = performance.now();
    const timeout = AbortSignal.timeout(this.config.requestTimeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    deadline.throwIfAborted();
    const { url, key } = this.connection;
    const address = url.href.replace(/\/+$/, '');
    const version = /\/(v\d+(?:alpha\d*|beta\d*)?)$/.exec(address)?.[1];
    const ai = await (this.client ??= import('@google/genai').then(({ GoogleGenAI: Client }) => new Client({
      apiKey: key || 'local-no-key', vertexai: false, apiVersion: version ?? 'v1beta',
      httpOptions: {
        baseUrl: version ? address.slice(0, -version.length - 1) : address, timeout: this.config.requestTimeoutMs,
        fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
      },
    })));
    const { system, contents } = geminiInput(request);
    const tools = geminiTools(request.tools);
    const input: GenerateContentParameters = { model: this.config.model, contents, config: {
      ...(system.parts?.length ? { systemInstruction: system } : {}), ...(tools.length ? { tools } : {}),
      ...(this.config.maxOutputTokens !== null ? { maxOutputTokens: this.config.maxOutputTokens } : {}), abortSignal: deadline,
      httpOptions: { retryOptions: { attempts: this.config.streamRetries + 1 } },
    } };
    const replay: Part[] = [];
    const calls: ToolCall[] = [];
    let text = '';
    let firstTokenMs: number | null = null;
    let finishReason: string | undefined;
    let blocked: string | undefined;
    let measured: GenerateContentResponseUsageMetadata = {};
    deadline.throwIfAborted();
    try {
      const chunks = this.config.stream ? await ai.models.generateContentStream(input) : [await ai.models.generateContent(input)];
      for await (const chunk of chunks) {
        deadline.throwIfAborted();
        if (chunk.usageMetadata) measured = { ...measured, ...chunk.usageMetadata };
        const candidate = chunk.candidates?.[0];
        finishReason = candidate?.finishReason ?? finishReason;
        blocked = chunk.promptFeedback?.blockReason ?? blocked;
        for (const part of candidate?.content?.parts ?? []) {
          // Signed parts must be replayed verbatim. Combine only unannotated text deltas.
          const previous = replay.at(-1);
          if (typeof part.text === 'string' && Object.keys(part).length === 1 && previous && typeof previous.text === 'string' && Object.keys(previous).length === 1) {
            replay[replay.length - 1] = { text: previous.text + part.text };
          } else replay.push(part);
          if (part.text && !part.thought) {
            firstTokenMs ??= performance.now() - started;
            text += part.text;
            onText?.(part.text);
          }
          if (part.functionCall) {
            const { id, name, args } = part.functionCall;
            if (!name) throw new HarnessError('INVALID_TOOL_CALL', tr('Gemini 返回了缺少名称的工具调用。'));
            firstTokenMs ??= performance.now() - started;
            calls.push({ id: id || `gemini_${randomUUID()}`, name, arguments: JSON.stringify(args ?? {}) });
          }
        }
      }
    } catch (error) {
      deadline.throwIfAborted();
      throw error;
    }
    deadline.throwIfAborted();
    if (finishReason !== 'STOP' || !replay.length) throw new HarnessError('INCOMPLETE_RESPONSE', tr('Gemini {0}，本轮工具未执行。', blocked ?? finishReason ?? tr('缺少结束状态')));
    const inputTokens = (measured.promptTokenCount ?? 0) + (measured.toolUsePromptTokenCount ?? 0);
    const reasoningTokens = measured.thoughtsTokenCount ?? 0;
    const outputTokens = (measured.candidatesTokenCount ?? Math.max(0, (measured.totalTokenCount ?? inputTokens) - inputTokens - reasoningTokens)) + reasoningTokens;
    return { text, calls, replay: replay as JsonObject[], firstTokenMs,
      usage: { reported: typeof measured.promptTokenCount === 'number', inputTokens, outputTokens, reasoningTokens,
        cacheReadReported: typeof measured.cachedContentTokenCount === 'number', cachedTokens: measured.cachedContentTokenCount ?? 0, cacheWriteTokens: 0 },
    };
  }
}
