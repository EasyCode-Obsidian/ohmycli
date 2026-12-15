import { lookup } from 'node:dns';
import { get } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { terminalText } from '../security.js';
import { VERSION } from '../version.js';
import { HarnessError } from '../types.js';
import { publicUrl } from './policy.js';

export interface SourcePage {
  url: string;
  title: string;
  text: string;
  checkedAt: string;
  modifiedAt: string | null;
  publishedAt: string | null;
  ageSeconds: number | null;
}

const maxBytes = 2 * 1024 * 1024;
const skip = new Set(['script', 'noscript', 'style', 'template', 'svg', 'nav', 'footer', 'iframe', 'form', 'canvas', 'aside']);
const blocks = new Set(['p', 'div', 'section', 'article', 'main', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'tr', 'li', 'dl', 'dt', 'dd']);

export function pageContents(html: string) {
  const pending: DefaultTreeAdapterMap['node'][] = [parse(html)];
  let title = '';
  let publishedAt: string | null = null;
  const content: string[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ('value' in node) {
      content.push(node.value);
      continue;
    }
    if ('tagName' in node) {
      const tag = node.tagName;
      if (skip.has(tag) || node.attrs.some(attr => attr.name === 'hidden' || (attr.name === 'aria-hidden' && attr.value === 'true'))) continue;
      if (tag === 'title') {
        title ||= node.childNodes.map(child => 'value' in child ? child.value : '').join('').trim();
        continue;
      }
      if (tag === 'meta' && node.attrs.some(attr => /^(?:property|name)$/.test(attr.name) && /^(?:article:published_time|datePublished|date)$/i.test(attr.value))) {
        const date = node.attrs.find(attr => attr.name === 'content')?.value;
        if (date && Number.isFinite(Date.parse(date))) publishedAt = date.slice(0, 40);
      }
      if (blocks.has(tag)) content.push('\n');
      if (tag === 'td' || tag === 'th') content.push(' | ');
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push(node.childNodes[index]!);
    }
  }
  return { title: terminalText(title).slice(0, 240), publishedAt,
    text: terminalText(content.join('')).split('\n').map(line => line.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n') };
}

export function publicAddress(address: string): boolean {
  const parsed = ipaddr.parse(address);
  return parsed.range() === 'unicast' && (parsed.kind() === 'ipv4' || (parsed.toByteArray()[0]! >> 5) === 1);
}

const lookupPublic: LookupFunction = (hostname, options, done) => {
  lookup(hostname, { all: true, order: 'ipv4first' }, (error, addresses) => {
    if (error) return done(error, '', 0);
    const usable = addresses.filter(record => publicAddress(record.address));
    if (!usable.length) return done(new HarnessError('PRIVATE_ADDRESS', 'Only public internet destinations are allowed.'), '', 0);
    if (options.all) done(null, usable);
    else done(null, usable[0]!.address, usable[0]!.family);
  });
};

function request(url: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get(url, { agent: false, signal, lookup: lookupPublic, headers: {
      'User-Agent': 'ohmycli/' + VERSION, Accept: 'text/html, text/plain, text/markdown, application/json, application/xhtml+xml',
      'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache',
    } }, resolve).once('error', reject);
  });
}

async function body(response: IncomingMessage) {
  const contentType = response.headers['content-type'] ?? '';
  const mime = contentType.split(';')[0]!.trim().toLowerCase();
  if (!/^(?:text\/(?:html|plain|markdown|csv)|application\/(?:xhtml\+xml|json|[a-z.+-]+\+json))$/.test(mime)) {
    throw new HarnessError('WEB_UNSUPPORTED', 'Expected a readable HTML, text or JSON page.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxBytes) throw new HarnessError('WEB_TOO_LARGE', 'Page exceeds the 2 MiB download limit.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const charset = /charset=["']?([a-z0-9_-]+)/i.exec(contentType)?.[1] ?? /<meta\s+[^>]*charset=["']?([a-z0-9_-]+)/i.exec(bytes.toString('latin1', 0, 1024))?.[1];
  const text = new TextDecoder(charset ?? 'utf-8').decode(bytes);
  const parsed = mime.includes('html') ? pageContents(text) : { title: '', publishedAt: null, text: terminalText(text).trim() };
  if (!parsed.text || /^(?:just a moment|access denied|captcha|attention required|请完成安全验证)\b/i.test(parsed.title)) {
    throw new HarnessError('WEB_EMPTY', 'This site did not return readable content.');
  }
  return parsed;
}

export async function readSource(input: string, signal: AbortSignal): Promise<SourcePage> {
  let next = input;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = publicUrl(next);
    if (!url) throw new HarnessError('INVALID_WEB_URL', 'Only public HTTPS source pages are allowed.');
    signal.throwIfAborted();
    const response = await request(url, signal);
    try {
      const code = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(code) && response.headers.location) {
        next = new URL(response.headers.location, url).href;
        continue;
      }
      if (code !== 200) throw new HarnessError('WEB_HTTP', 'Source returned HTTP ' + code + '.');
      const contents = await body(response);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/releases/latest')) {
        const release = JSON.parse(contents.text);
        if (typeof release.tag_name !== 'string' || release.draft || release.prerelease) throw new HarnessError('WEB_FORMAT', 'No stable release.');
        contents.title = String(release.name || release.tag_name);
        contents.publishedAt = release.published_at ?? null;
        contents.text = [release.tag_name, release.published_at, release.html_url, release.body].join('\n');
      }
      signal.throwIfAborted();
      const age = Number(response.headers.age);
      return { ...contents, url, checkedAt: new Date().toISOString(), modifiedAt: response.headers['last-modified'] ?? null,
        ageSeconds: Number.isFinite(age) && age >= 0 ? age : null };
    } finally { response.destroy(); }
  }
  throw new HarnessError('WEB_REDIRECTS', 'Too many redirects while reading this page.');
}
