import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HarnessError } from '../src/types.js';
import { setLanguage } from '../src/i18n.js';
import { toolStatus } from '../src/ui/tool-details.js';
import { toolSummary } from '../src/ui/view.js';
import { publicQuery, publicUrl, webIntent } from '../src/web/policy.js';
import { parseSearch, type Engine, type Hit } from '../src/web/providers.js';
import { pageContents, publicAddress, type SourcePage } from '../src/web/reader.js';
import { WebSearch } from '../src/web/search.js';
import { call, fixture, reply } from './helpers.js';

function hit(url: string, engine: Engine = 'parallel'): Hit {
  return { engine, url, title: 'Museum', publishedAt: null, snippet: 'Search excerpt' };
}
function page(url: string, text = 'Opening times: daily'): SourcePage {
  return { url, title: 'Official museum', text, publishedAt: null, modifiedAt: null, checkedAt: new Date().toISOString(), ageSeconds: null };
}
const primary = 'https://museum.example/visit';
const secondary = 'https://gallery.example/admission';

test('search intents distinguish local files, public research, live facts and opt-out', () => {
  assert.equal(webIntent('帮我查一下官网'), 'auto');
  assert.equal(webIntent('查一下当前项目的最新提交'), undefined);
  assert.equal(webIntent('Polish my introduction'), undefined);
  assert.equal(webIntent('最新的市场调研报告'), 'research');
  assert.equal(webIntent('current prices'), 'fresh');
  assert.equal(webIntent('Do not browse. What is the latest version?'), 'off');
  assert.equal(webIntent('不要联网，用现有资料比较两家官网'), 'off');
});

test('keyless search payloads retain provenance and drop unusable links', () => {
  const parsed = parseSearch('parallel', JSON.stringify({ results: [
    { url: primary + '?utm_source=test#section', title: '原文', excerpts: ['摘要一', '摘要二'], publish_date: '2026-01-03' },
    { url: 'file:///private', title: 'discard' }, null,
  ] }));
  assert.deepEqual(parsed, [{ engine: 'parallel', url: primary, title: '原文', snippet: '摘要一 … 摘要二', publishedAt: '2026-01-03' }]);
  const exa = parseSearch('exa', 'Title: Visit\nURL: ' + primary + '\nPublished: N/A\nHighlights:\n Doors open \nTitle: Other\nURL: ' + secondary + '\nPublished Date: 2025-12-31\nText: Details');
  assert.equal(exa.length, 2);
  assert.equal(exa[0]?.publishedAt, null);
  assert.equal(exa[0]?.snippet, 'Doors open');
  assert.equal(exa[1]?.snippet, 'Details');
  assert.equal(exa[1]?.publishedAt, '2025-12-31');
});

test('search cannot send credentials or use search-engine result pages as sources', async () => {
  const invalid = ['http://museum.example/', 'https://localhost', 'https://user:pass@museum.example/', 'https://[::1]/',
    'https://127.0.0.1', 'https://office.internal/path', 'https://museum.example:8080', primary + '?access_token=test',
    'https://www.bing.com/search?q=test', 'https://www.google.com/search?q=x', 'https://html.duckduckgo.com/html/?q=a'];
  for (const url of invalid) assert.equal(publicUrl(url), null, url);
  for (const ip of ['::1', '0.0.0.0', '10.0.0.1', '::ffff:10.0.0.1', '192.168.1.5', '169.254.1.2', 'fe80::1', 'fc00::2']) {
    assert.equal(publicAddress(ip), false, ip);
  }
  assert.equal(publicAddress('1.1.1.1'), true);
  for (const text of ['api_key=test', 'search user@example.com', 'C:\\Users\\me', 'https://museum.example', 'a\nb']) {
    assert.throws(() => publicQuery(text), {code:'INVALID_WEB_QUERY'});
  }
  let invoked = false;
  const web = new WebSearch(async () => { invoked = true; return []; }, async url => { invoked = true; return page(url); });
  await assert.rejects(web.search(['public', 'password=private'], 'research'), {code:'INVALID_WEB_QUERY'});
  await assert.rejects(web.open(invalid[0]!, null, 0, false), {code:'INVALID_WEB_URL'});
  assert.equal(invoked, false);
});

test('original page extraction discards scripts and navigation but preserves tables and dates', () => {
  const body = pageContents('<title>Gallery &amp; Art</title><meta property="article:published_time" content="2026-01-02">' +
    '<nav>home</nav><script>fake</script><style>noise</style><div hidden>skip</div><table><tr><th>Adult</th><td>$10</td></tr></table><p>Exceptions apply.</p>');
  assert.equal(body.title, 'Gallery & Art');
  assert.equal(body.publishedAt, '2026-01-02');
  assert.match(body.text, /Adult.*\$10\nExceptions/);
  assert.doesNotMatch(body.text, /fake|home|noise|skip/);
});

test('ordinary search falls back on throttling, cools down and uses only a short session cache', async context => {
  const calls: Engine[] = [];
  context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const web = new WebSearch(async (engine, queries) => {
    calls.push(engine);
    assert.equal(queries.length, 1);
    if (engine === 'parallel') throw new HarnessError('WEB_RATE_LIMIT', 'rate limit');
    return [hit(primary, engine)];
  });
  const first = await web.search(['museum', 'museum'], 'auto');
  assert.equal(first.sources[0]!.engine, 'exa');
  assert.match(first.warnings[0]!, /WEB_RATE_LIMIT/);
  assert.equal((await web.search(['museum'], 'auto')).cached, true);
  await web.search(['gallery'], 'auto');
  assert.deepEqual(calls, ['parallel', 'exa', 'exa']);
  context.mock.timers.tick(301_000);
  assert.equal((await web.search(['museum'], 'auto')).cached, false);
  assert.deepEqual(calls.slice(-2), ['parallel', 'exa']);
});

test('research batches searches, removes tracked duplicates and checks different domains first', async () => {
  const queries = ['博物馆', 'gallery tickets'];
  const engines: Engine[] = [];
  const urls: string[] = [];
  const web = new WebSearch(async (engine, sent, mode) => {
    assert.deepEqual(sent, queries);
    assert.equal(mode, 'research');
    engines.push(engine);
    return engine === 'parallel' ? [hit(primary), hit(primary + '/faq')]
      : [hit(primary + '?utm_source=news', engine), hit(secondary, engine)];
  }, async url => { urls.push(url); return page(url); });
  const result = await web.search(queries, 'research');
  assert.deepEqual(engines, ['parallel', 'exa']);
  assert.deepEqual(urls, [primary, secondary, primary + '/faq']);
  assert.equal(result.originCount, 3);
  assert.equal(result.sourceCount, 3);
  assert.equal(result.sources[0]?.origin?.publishedAt, null);
  assert.match(result.sources[0]!.origin!.excerpt, /Opening times/);
  assert.equal(web.knows(secondary), true);
  assert.equal(result.warnings.length, 0);
});

test('fresh requests bypass stale results, try another index if originals fail and never present snippets as live', async () => {
  let reachable = true;
  const calls: Engine[] = [];
  const web = new WebSearch(async engine => {
    calls.push(engine);
    return [hit(engine === 'parallel' ? primary : secondary, engine)];
  }, async url => {
    if (!reachable) throw new HarnessError('WEB_HTTP', 'HTTP 403');
    return page(url);
  });
  assert.equal((await web.search(['museum'], 'fresh')).originCount, 1);
  reachable = false;
  const result = await web.search(['museum'], 'fresh');
  assert.deepEqual(calls, ['parallel', 'parallel', 'exa']);
  assert.equal(result.originCount, 0);
  assert.equal(result.sources[0]?.origin, undefined);
  assert.match(result.sources[0]!.unavailable!, /403/);
  assert.match(result.warnings.join(' '), /freshness is unknown/);
  assert.deepEqual(toolStatus({ok:true, data:result}), ['部分结果', 'warning']);
});

test('latest release checks consult the public first-party API for indexed release pages', async () => {
  const source = 'https://github.com/cli/cli/releases/tag/v1';
  const web = new WebSearch(async () => [hit(source)], async url => page(url));
  const result = await web.search(['GitHub CLI latest version'], 'fresh');
  assert.equal(result.sources[0]?.origin?.url, 'https://api.github.com/repos/cli/cli/releases/latest');
  assert.equal(result.sources[1]?.url, source);
});

test('web_open reuses a checked page for page turns or literal finds, and can be refreshed', async () => {
  let reads = 0;
  const web = new WebSearch(async () => [], async url => page(url, 'Page ' + ++reads + ' first' + '.'.repeat(5400) + ' FIRST end'));
  const start = await web.open(primary, null, 0, false);
  const end = await web.open(primary, null, start.nextOffset!, false);
  assert.equal(end.cached, true);
  assert.equal(start.text.length + end.text.length, start.totalCharacters);
  const first = await web.open(primary, 'first', 0, false);
  const last = await web.open(primary, 'first', first.nextOffset!, false);
  assert.match(last.text, /FIRST end/);
  assert.equal(last.nextOffset, null);
  assert.equal((await web.open(primary, 'unknown', 0, false)).match, -1);
  assert.match((await web.open(primary, null, 0, true)).text, /Page 2/);
  assert.equal(reads, 2);
});

test('outages and cancellation give explicit failures with no invented results or extra calls', async () => {
  const failed = new WebSearch(async () => { throw new Error('untrusted upstream details'); });
  await assert.rejects(failed.search(['test'], 'auto'), { code:'WEB_SEARCH_UNAVAILABLE', message:/parallel: unavailable; exa: unavailable/ });
  const abort = new AbortController();
  let count = 0;
  const cancelled = new WebSearch(async () => { count++; abort.abort(); return []; });
  await assert.rejects(cancelled.search(['test'], 'auto', abort.signal), {name:'AbortError'});
  assert.equal(count, 1);
});

test('first turn enables web research without setup and archives full evidence behind a compact preview', async context => {
  const sources = Array.from({ length: 12 }, (_, index) => hit(primary + '/' + index));
  const web = new WebSearch(async () => sources, async url => page(url));
  const search = context.mock.method(WebSearch.prototype, 'search', web.search.bind(web));
  const sample = fixture([reply('', [call('find', 'web_search', { query: '博物馆' })]), reply('报告'), reply('润色')], { permissionMode:'standard' });
  context.after(() => sample.close());
  await sample.harness.run('深度调研博物馆参观规则');
  const [first, after] = sample.provider.requests;
  assert.ok(first!.tools.some(tool => tool.name === 'web_search'));
  assert.ok(first!.tools.some(tool => tool.name === 'web_open'));
  assert.equal(first!.tools.some(tool => tool.name === 'workspace_apply'), false);
  assert.equal(search.mock.calls[0]!.arguments[1], 'research');
  const item = after!.items.at(-1)!;
  assert.ok(item.kind === 'tool');
  const result = JSON.parse(item.text);
  assert.equal(result.ok, true);
  assert.equal(result.data.sources.length, 8);
  assert.equal(result.data.originCount, 3);
  assert.equal(JSON.parse(sample.store.getArtifact(sample.session.id, result.artifactId).text).data.sources.length, 12);
  await sample.harness.run('不要联网，润色刚才的回答');
  assert.doesNotMatch(JSON.stringify(sample.provider.requests.at(-1)!.tools), /web_search|web_open/);
  const rejected = await sample.harness.tools.execute('web_search', {query:'museum'});
  assert.equal(JSON.parse(rejected.full).error.code, 'WEB_DISABLED');
  assert.equal(search.mock.callCount(), 1);
});

test('web tools do not bypass disabled, readonly or unrelated task permissions', async context => {
  const sample = fixture([reply('ok')], { permissionMode:'standard' });
  context.after(() => sample.close());
  await sample.harness.run('润色一篇文章');
  const denied = await sample.harness.tools.execute('web_search', {query:'query'});
  assert.equal(JSON.parse(denied.full).error.code, 'PERMISSION_DENIED');
  const deniedOpen = await sample.harness.tools.execute('web_open', {url:secondary});
  assert.equal(JSON.parse(deniedOpen.full).error.code, 'PERMISSION_DENIED');
  for (const mode of ['readonly', 'full-access'] as const) {
    sample.config.permissionMode = mode;
    sample.config.webSearch = mode === 'readonly';
    assert.doesNotMatch(JSON.stringify(sample.harness.tools.definitions()), /web_search|web_open/);
    assert.equal((await sample.harness.tools.execute('tools_enable', { names: ['web_search'] })).ok, false);
    assert.equal(JSON.parse((await sample.harness.tools.execute('web_open', {url:primary})).full).error.code, 'WEB_DISABLED');
  }
});

test('web activities have English and Chinese labels', context => {
  context.after(() => setLanguage('zh'));
  assert.match(toolSummary('web_open', {url: primary}), /阅读原文/);
  setLanguage('en');
  assert.match(toolSummary('web_search', {query:'Museum', mode:'research'}), /Deep research Museum/);
  assert.match(toolSummary('web_open', {url: primary}), /Read source https/);
});
