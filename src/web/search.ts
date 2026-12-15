import { HarnessError } from '../types.js';
import { publicQuery, publicUrl, type WebMode } from './policy.js';
import { lookupWeb, type Engine, type Hit, type Lookup } from './providers.js';
import type { SourcePage } from './reader.js';

type Reader = (url: string, signal: AbortSignal) => Promise<SourcePage>;
type Source = Hit & { origin?: Omit<SourcePage, 'text'> & { excerpt: string }; unavailable?: string };
interface SearchResult {
  mode: WebMode;
  searchedAt: string;
  sourceCount: number;
  originCount: number;
  sources: Source[];
  warnings: string[];
  cached: boolean;
}
const read: Reader = async (url, signal) => (await import('./reader.js')).readSource(url, signal);
const lifetime = 5 * 60 * 1000;

function deadline(signal: AbortSignal | undefined, timeout: number) {
  const timer = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}

function remember<Value>(entries: Map<string, Value>, key: string, value: Value, limit: number) {
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > limit) entries.delete(entries.keys().next().value!);
}

function reason(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'timeout';
  if (error instanceof HarnessError) return error.code === 'WEB_HTTP' ? error.message : error.code;
  return 'unavailable';
}

function diversify(batches: Hit[][]): Source[] {
  const domains = new Set<string>();
  const seen = new Set<string>();
  const titles = new Set<string>();
  const first: Source[] = [], other: Source[] = [], similar: Source[] = [];
  for (let rank = 0; rank < Math.max(0, ...batches.map(batch => batch.length)); rank++) {
    for (const batch of batches) {
      const item = batch[rank];
      if (!item) continue;
      const url = publicUrl(item.url);
      if (!url) continue;
      const canonical = new URL(url);
      canonical.searchParams.sort();
      const key = canonical.href.replace(/\/$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      const domain = canonical.hostname.replace(/^www\./, '');
      const title = domain + ':' + item.title.toLowerCase().trim();
      const group = !domains.has(domain) ? first : titles.has(title) ? similar : other;
      group.push({ ...item, url });
      titles.add(title);
      domains.add(domain);
    }
  }
  return first.concat(other, similar);
}

function releaseSource(sources: Source[], queries: string[]): Source | undefined {
  if (!/(?:latest|current|最新|当前).{0,32}(?:release|version|发布|版本)|(?:release|version|版本).{0,20}(?:latest|最新)/i.test(queries.join(' '))) return;
  for (const item of sources) {
    const path = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases(?:[/?]|$)/i.exec(item.url)?.[1];
    if (!path) continue;
    const url = 'https://api.github.com/repos/' + path + '/releases/latest';
    if (!sources.some(source => source.url === url)) {
      return { url, title: path + ' · GitHub latest release API', publishedAt: null, snippet: '', engine: 'github' };
    }
  }
}

function relevantExcerpt(text: string, queries: string[]) {
  if (text.length <= 900) return text;
  const words = new Set(queries.join(' ').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)?.slice(0, 24));
  let start = 0, best = 0;
  for (let index = 0; index < text.length; index += 500) {
    const fragment = text.slice(index, index + 800).toLowerCase();
    let score = 0;
    for (const word of words) if (fragment.includes(word)) score++;
    if (score > best) { best = score; start = index; }
  }
  return text.slice(start, start + 900);
}

export class WebSearch {
  private readonly results = new Map<string, SearchResult>();
  private readonly pages = new Map<string, SourcePage>();
  private readonly cooldown = new Map<Engine, number>();

  constructor(private readonly lookup: Lookup = lookupWeb, private readonly reader: Reader = read) {}

  resetPages(): void { this.pages.clear(); }

  knows(url: string) {
    return this.pages.has(url) || [...this.results.values()].some(result => result.sources.some(source => source.url === url || source.origin?.url === url));
  }

  private async page(url: string, refresh: boolean, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const cached = this.pages.get(url);
    if (!refresh && cached && Date.now() - Date.parse(cached.checkedAt) < lifetime) return { page: cached, cached: true };
    const timeout = deadline(signal, 9500);
    try {
      const page = await this.reader(url, timeout);
      timeout.throwIfAborted();
      if (page.text.length <= 600_000) remember(this.pages, url, page, 16);
      return { page, cached: false };
    } catch (error) {
      signal?.throwIfAborted();
      throw new HarnessError('WEB_READ_FAILED', 'Could not read original page (' + reason(error, timeout) + '). Try a different primary source.');
    }
  }

  async open(input: string, find: string | null, offset: number, refresh: boolean, signal?: AbortSignal) {
    const url = publicUrl(input);
    if (!url) throw new HarnessError('INVALID_WEB_URL', 'Only public HTTPS source pages without credentials are allowed.');
    const {page: {text, ...metadata}, cached} = await this.page(url, refresh, signal);
    const needle = find?.trim();
    const normalized = needle ? text.toLowerCase() : '';
    const match = needle ? normalized.indexOf(needle.toLowerCase(), offset) : null;
    const start = match === null ? Math.min(text.length, offset) : Math.max(0, match - 700);
    const end = match === -1 ? start : Math.min(start + (needle ? 2000 : 5000), text.length);
    const nextMatch = match !== null && match >= 0 && needle ? normalized.indexOf(needle.toLowerCase(), match + needle.length) : -1;
    return { ...metadata, cached, match, offset: start, totalCharacters: text.length, text: text.slice(start, end),
      nextOffset: needle ? (nextMatch < 0 ? null : nextMatch) : end < text.length ? end : null };
  }

  async search(input: string[], mode: WebMode, signal?: AbortSignal): Promise<SearchResult> {
    signal?.throwIfAborted();
    const queries = [...new Set(input.map(publicQuery))];
    const key = JSON.stringify([mode, queries]);
    const cached = this.results.get(key);
    if (mode === 'auto' && cached && Date.now() - Date.parse(cached.searchedAt) < lifetime) return { ...cached, cached: true };
    const warnings: string[] = [];
    const run = async (engine: Engine): Promise<Hit[]> => {
      if ((this.cooldown.get(engine) ?? 0) > Date.now()) {
        warnings.push(engine + ': cooling down');
        return [];
      }
      const timeout = deadline(signal, 14500);
      try {
        const hits = await this.lookup(engine, queries, mode, timeout);
        timeout.throwIfAborted();
        if (!hits.length) warnings.push(engine + ': no usable sources');
        return hits;
      } catch (error) {
        signal?.throwIfAborted();
        const cause = reason(error, timeout);
        warnings.push(engine + ': ' + cause);
        this.cooldown.set(engine, Date.now() + (cause === 'WEB_RATE_LIMIT' ? 60_000 : 15_000));
        return [];
      }
    };
    const batches = mode === 'research' ? await Promise.all([run('parallel'), run('exa')]) : [await run('parallel')];
    let sources = diversify(batches);
    if (mode !== 'research' && (!sources.length || (sources.length === 1 && queries.length > 1))) {
      batches.push(await run('exa'));
      sources = diversify(batches);
    }
    signal?.throwIfAborted();
    if (!sources.length) throw new HarnessError('WEB_SEARCH_UNAVAILABLE', 'No usable sources. Do not claim verification. ' + warnings.join('; '));
    const searchedAt = new Date().toISOString();
    if (mode !== 'auto') {
      const release = releaseSource(sources, queries);
      if (release) sources.unshift(release);
      const check = async (item: Source) => {
        try {
          const {page: {text, ...metadata}} = await this.page(item.url, true, signal);
          item.origin = { ...metadata, excerpt: relevantExcerpt(text, queries) };
        } catch (error) {
          signal?.throwIfAborted();
          item.unavailable = error instanceof HarnessError ? error.message : 'Original page unavailable';
        }
      };
      const count = mode === 'research' ? 3 : 2;
      await Promise.all(sources.slice(0, count).map(check));
      if (!sources.some(source => source.origin)) {
        if (batches.length === 1) {
          const urls = new Set(sources.map(source => source.url));
          const extra = diversify([await run('exa')]).filter(source => !urls.has(source.url));
          sources.splice(count, 0, ...extra);
        }
        await Promise.all(sources.slice(count, count + 2).map(check));
      }
      if (sources.some(source => source.unavailable)) warnings.push('Some pages were not accessible; use only checked originals for current claims.');
      if (sources.some(source => (source.origin?.ageSeconds ?? 0) > 3600)) warnings.push('An origin served cached content. Check source dates before making time-sensitive claims.');
      const domains = new Set(sources.flatMap(source => source.origin ? [new URL(source.origin.url).hostname.replace(/^www\./, '')] : []));
      if (!domains.size) warnings.push('No original page could be read. All excerpts are index-only; freshness is unknown.');
      else if (mode === 'research' && domains.size < 2) warnings.push('Only one origin host read. Seek independent sources before claiming corroboration.');
    }
    const result = { mode, searchedAt, sources, sourceCount: sources.length,
      originCount: sources.filter(source => source.origin).length, warnings, cached: false };
    remember(this.results, key, result, 24);
    return result;
  }
}
