import type Anthropic from '@anthropic-ai/sdk';
import type { Config } from './config.js';
import type { Usage } from './types.js';

export function claudeUsage(usage: Partial<Anthropic.Usage> | undefined): Usage {
  const cachedTokens = usage?.cache_read_input_tokens ?? 0;
  const short = usage?.cache_creation?.ephemeral_5m_input_tokens;
  const long = usage?.cache_creation?.ephemeral_1h_input_tokens;
  const details = typeof short === 'number' || typeof long === 'number';
  const cacheWriteTokens = usage?.cache_creation_input_tokens ?? ((short ?? 0) + (long ?? 0));
  const cacheReadReported = typeof usage?.cache_read_input_tokens === 'number';
  const cacheWriteReported = typeof usage?.cache_creation_input_tokens === 'number' || details;
  return {
    reported: typeof usage?.input_tokens === 'number' && typeof usage.output_tokens === 'number',
    inputTokens: (usage?.input_tokens ?? 0) + cachedTokens + cacheWriteTokens, outputTokens: usage?.output_tokens ?? 0,
    inputTokensComplete: cacheReadReported && cacheWriteReported, cacheReadReported, cacheWriteReported, cachedTokens, cacheWriteTokens,
    ...(details ? { cacheWriteBreakdown: { '5m': short ?? 0, '1h': long ?? 0 } } : {}),
  };
}

export class ClaudeCache {
  private rejected = false;
  private shortOnly = false;

  policy(config: Config) {
    if (config.promptCacheBreakpoints === 'off') return { status: 'disabled' } as const;
    if (this.rejected) return { status: 'unsupported' } as const;
    const ttl = this.shortOnly ? '5m' : config.promptCacheTTL;
    return { status: 'enabled', ttl, control: { type: 'ephemeral', ...(ttl === '1h' ? { ttl } : {}) } } as const;
  }

  fallback(error: unknown, ttl: Config['promptCacheTTL'] | undefined): boolean {
    if (!ttl || !(error instanceof Error)) return false;
    const status = 'status' in error ? error.status : undefined;
    if (status !== 400 && status !== 422) return false;
    if (ttl === '1h' && /\bttl\b|\b1h\b|cache[_ ]control/i.test(error.message)) this.shortOnly = true;
    else if (/cache[_ ]control|prompt caching/i.test(error.message)) this.rejected = true;
    else return false;
    return true;
  }
}
