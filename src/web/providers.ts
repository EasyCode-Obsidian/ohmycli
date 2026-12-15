import { HarnessError } from '../types.js';
import { terminalText } from '../security.js';
import { VERSION } from '../version.js';
import { publicUrl, type WebMode } from './policy.js';

const endpoints = { parallel: 'https://mcp.parallel.ai/mcp', exa: 'https://mcp.exa.ai/mcp' };
export type Engine = keyof typeof endpoints;
export interface Hit {
  url: string;
  title: string;
  publishedAt: string | null;
  snippet: string;
  engine: Engine | 'github';
}
export type Lookup = (engine: Engine, queries: string[], mode: WebMode, signal: AbortSignal) => Promise<Hit[]>;

function hit(engine: Engine, link: unknown, title: unknown, published: unknown, snippet: string): Hit[] {
  if (typeof link !== 'string' || typeof title !== 'string') return [];
  const url = publicUrl(link.trim());
  if (!url || !title.trim()) return [];
  const publishedAt = typeof published === 'string' && Number.isFinite(Date.parse(published)) ? published.slice(0, 40) : null;
  return [{ url, engine, publishedAt, title: terminalText(title).trim().slice(0, 180),
    snippet: terminalText(snippet).replace(/\s+/g, ' ').trim().slice(0, 540) }];
}

export function parseSearch(engine: Engine, text: string, structured?: unknown): Hit[] {
  if (engine === 'exa') {
    return text.split(/(?=^Title: )/m).slice(0, 24).flatMap(section => {
      const title = /^Title: (.+)$/m.exec(section)?.[1];
      const url = /^URL: (.+)$/m.exec(section)?.[1];
      const date = /^Published(?: Date)?: (.+)$/m.exec(section)?.[1];
      const excerpt = /^(?:Highlights|Text|Summary|Content):\s*([\s\S]+)/m.exec(section)?.[1] ?? '';
      return hit(engine, url, title, date, excerpt);
    });
  }
  const content = structured ?? JSON.parse(text);
  if (!content || !Array.isArray(content.results)) throw new HarnessError('WEB_FORMAT', 'Unexpected search response.');
  return content.results.slice(0, 24).flatMap((item: Record<string, unknown>) => {
    if (!item || typeof item !== 'object') return [];
    const excerpts = Array.isArray(item.excerpts) ? item.excerpts.filter(value => typeof value === 'string') : [];
    return hit(engine, item.url, item.title, item.publish_date, excerpts.join(' … '));
  });
}

export const lookupWeb: Lookup = async (engine, queries, mode, signal) => {
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'), import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  ]);
  signal.throwIfAborted();
  const client = new Client({ name: 'ohmycli', version: VERSION });
  const endpoint = new URL(endpoints[engine]);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (url, init) => {
      if (new URL(url).origin !== endpoint.origin) throw new HarnessError('WEB_ENDPOINT', 'Unexpected search service origin.');
      const response = await fetch(url, { ...init, redirect: 'error', credentials: 'omit',
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
      if (response.status === 429) {
        await response.body?.cancel();
        throw new HarnessError('WEB_RATE_LIMIT', 'Search service rate limited.');
      }
      return response;
    },
  });
  const goal = (mode === 'auto' ? 'Find primary sources: ' : 'Find current primary sources as of ' + new Date().toISOString().slice(0, 10) + ': ') + queries.join('; ');
  const tool = engine === 'parallel'
    ? { name: 'web_search', arguments: { objective: goal, search_queries: queries } }
    : { name: 'web_search_exa', arguments: { objective: goal, query: queries[0]!, numResults: 8 } };
  try {
    await client.connect(transport, { signal, timeout: 8000 });
    const result = await client.callTool(tool, undefined, { signal, timeout: 12000 });
    const text = Array.isArray(result.content) ? result.content.map(item => item.type === 'text' ? item.text : '').join('\n') : '';
    if (result.isError) {
      const limited = /rate.?limit|quota|too many requests|\b429\b/i.test(text);
      throw new HarnessError(limited ? 'WEB_RATE_LIMIT' : 'WEB_SEARCH_FAILED', 'Search service did not return results.');
    }
    return parseSearch(engine, text, result.structuredContent);
  } finally { await client.close().catch(() => undefined); }
};
