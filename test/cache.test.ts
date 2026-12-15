import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fixture, call, reply } from './helpers.js';
import { OpenAIProvider } from '../src/provider.js';
import { configSchema } from '../src/config.js';
import type { ContextRequest, JsonObject } from '../src/types.js';

const names = (request: ContextRequest): string[] => request.tools.map(t => t.name);

test('advertised tools stay stable within a plan mode and only change state schema on explicit handoff', async t => {
  const list = (id: string) => call(id, 'directory_list', { path: '.', recursive: false, offset: null, limit: null });
  const f = fixture([
    reply('', [list('a')]), reply('', [list('b')]), reply('', [list('c')]), reply('', [list('d')]), reply('', [list('e')]),
    reply('', [call('cp', 'context_checkpoint', { reason: 'phase done', handoff: 'continue listing' })]),
    reply('', [call('en', 'tools_enable', { names: ['file_apply_patch'] })]),
    reply('done'),
  ]); t.after(() => f.close());
  await f.harness.run('列目录');
  const requests = f.provider.requests;
  assert.equal(requests.length, 8);
  for (const request of requests.slice(1, 6)) assert.deepEqual(request.tools, requests[0]!.tools);
  // An explicit handoff switches the initial compact execution plan to full state.
  const afterCheckpoint = requests[6]!;
  assert.deepEqual(afterCheckpoint.tools.filter(t=>t.name!=='workspace_apply'), requests[0]!.tools.filter(t=>t.name!=='workspace_apply'));
  const state = (r:ContextRequest) => (r.tools.find(t=>t.name==='workspace_apply')!.parameters as any).properties.task_state.anyOf.find((b:any)=>b.type==='object');
  assert.deepEqual(state(requests[0]!).required, ['plan','open_questions']);
  assert.ok(state(afterCheckpoint).required.includes('handoff'));
  assert.ok(!names(requests[0]!).includes('file_apply_patch'));
  // Enabling appends a tool and removes it from loader choices; other schemas stay identical.
  const last = requests[7]!;
  assert.deepEqual(last.tools.slice(0, afterCheckpoint.tools.length).filter(t=>t.name!=='tools_enable'), afterCheckpoint.tools.filter(t=>t.name!=='tools_enable'));
  assert.equal(names(last).at(-1), 'file_apply_patch');
  assert.equal(new Set(requests.map(r => r.cacheKey)).size, 1);
  assert.match(requests[0]!.cacheKey!, /^ohmycli:workspace:[a-f0-9]{24}$/);
});

test('a registered but unadvertised tool still runs and becomes advertised', async t => {
  const f = fixture([reply('', [call('m', 'directory_create', { path: 'x', recursive: true })]), reply('', [call('h', 'changes_list', { limit: null })]), reply('ok')]);
  t.after(() => f.close());
  await f.harness.run('do it');
  const [, second, third] = f.provider.requests;
  assert.ok(!names(second!).includes('changes_list'));
  assert.equal(names(third!).at(-1), 'changes_list');
});

test('Git tools are advertised and enabled only inside a Git repository', async t => {
  const plain = fixture([reply('ok')]); t.after(() => plain.close());
  await plain.harness.run('hi');
  assert.ok(!names(plain.provider.requests[0]!).some(n => n.startsWith('git_')));
  const repo = fixture([reply('ok')]); t.after(() => repo.close());
  mkdirSync(join(repo.root, '.git'));
  await repo.harness.run('hi');
  assert.ok(names(repo.provider.requests[0]!).includes('git_diff'));
  assert.equal((await plain.harness.tools.execute('tools_enable', { names: ['file_delete'] })).ok, true);
  assert.equal((await plain.harness.tools.execute('tools_enable', { names: ['git_status'] })).ok, false);
  assert.equal((await plain.harness.tools.execute('tools_enable', { names: ['changes_list'] })).ok, true);
});

test('file_create creates missing parent directories', async t => {
  const f = fixture(); t.after(() => f.close());
  const created = await f.harness.tools.execute('file_create', { path: 'src/routes/api.js', content: 'ok' });
  assert.equal(created.ok, true);
  assert.equal(readFileSync(join(f.root, 'src', 'routes', 'api.js'), 'utf8'), 'ok');
  assert.equal((await f.harness.tools.execute('file_create', { path: '../escape.js', content: 'x' })).ok, false);
  assert.equal(existsSync(join(f.root, '..', 'escape.js')), false);
});

async function server(handler: (body: JsonObject, response: ServerResponse, index: number) => void) {
  const requests: JsonObject[] = [];
  const srv = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(parts).toString()) as JsonObject;
    requests.push(body);
    handler(body, res, requests.length - 1);
  });
  await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
  return { requests, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`, close: () => new Promise<void>(resolve => { srv.close(() => resolve()); srv.closeAllConnections(); }) };
}
const sse = (res: ServerResponse, values: unknown[]): void => {
  res.setHeader('Content-Type', 'text/event-stream');
  for (const value of values) res.write(`data: ${JSON.stringify(value)}\n\n`);
  res.end();
};
const request: ContextRequest = { system: 'rules', snapshot: '{}', items: [{ kind: 'user', text: 'inspect' }], tools: [], cacheKey: 'ohmycli:s1' };
const completed = { type: 'response.completed', sequence_number: 2, response: { id: 'r', status: 'completed', usage: null,
  output: [{ type: 'function_call', id: 'fc', call_id: 'call_1', name: 'file_read', arguments: '{"path":"a"}', status: 'completed' }] } };
const truncated = { type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0, delta: '{"pa', sequence_number: 1 };

test('a truncated stream without visible output is resent once with the same body and cache key', async t => {
  const srv = await server((_b, res, i) => sse(res, i === 0 ? [truncated] : [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  const result = await provider.generate(request);
  assert.equal(result.calls[0]!.id, 'call_1');
  assert.equal(srv.requests.length, 2);
  assert.deepEqual(srv.requests[0], srv.requests[1]);
  assert.equal(srv.requests[0]!.prompt_cache_key, 'ohmycli:s1');
});

test('a truncated stream after visible text is not resent', async t => {
  const text = { type: 'response.output_text.delta', delta: 'partial', output_index: 0, content_index: 0, sequence_number: 1 };
  const srv = await server((_b, res, i) => sse(res, i === 0 ? [text] : [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  await assert.rejects(provider.generate(request, () => {}), /without response.completed/);
  assert.equal(srv.requests.length, 1);
});

test('a reset SSE socket retries only before text, with unknown total usage', async t=>{
  const srv=await server((_body,res,i)=>{
    if(i){sse(res,[truncated,{...completed,response:{...completed.response,usage:{input_tokens:10,output_tokens:2,total_tokens:12}}}]);return;}
    res.setHeader('Content-Type','text/event-stream');
    res.write('data: '+JSON.stringify(truncated)+'\n\n');
    setTimeout(()=>res.destroy(),30);
  });t.after(()=>srv.close());
  const provider=new OpenAIProvider(configSchema.parse({provider:'responses',baseURL:srv.url,model:'test'}),'key');
  const result=await provider.generate(request);
  assert.equal(srv.requests.length,2);assert.deepEqual(srv.requests[0],srv.requests[1]);
  assert.equal(result.calls.length,1);assert.equal(result.usage.reported,false);
  assert.equal(result.cacheHints?.adapterAttempts,2);
  assert.ok(result.firstTokenMs!==null && result.firstTokenMs>=30, 'retry delay belongs to first-token latency');
});

test('visible stream text prevents retry even without a text callback',async t=>{
  const srv=await server((_body,res)=>{
    res.setHeader('Content-Type','text/event-stream');
    res.write('data: '+JSON.stringify({type:'response.output_text.delta',delta:'partial'})+'\n\n');
    setTimeout(()=>res.destroy(),30);
  });t.after(()=>srv.close());
  const provider=new OpenAIProvider(configSchema.parse({provider:'responses',baseURL:srv.url,model:'test'}),'key');
  await assert.rejects(provider.generate(request));assert.equal(srv.requests.length,1);
});

test('an endpoint that rejects prompt_cache_key is retried without it and not sent it again', async t => {
  const srv = await server((body, res) => {
    if (body.prompt_cache_key !== undefined) { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: prompt_cache_key' } })); return; }
    sse(res, [completed]);
  }); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  await provider.generate(request);
  await provider.generate(request);
  assert.equal(srv.requests.length, 3);
  assert.equal(srv.requests[2]!.prompt_cache_key, undefined);
});

test('shared endpoint rate limits back off without executing partial tools or losing the request', async t => {
  const srv = await server((_body, res, index) => {
    if (index < 2) { res.statusCode = 429; res.setHeader('Content-Type', 'application/json'); res.setHeader('retry-after-ms', '1'); res.end(JSON.stringify({ error: { message: 'Concurrent request limit reached' } })); }
    else sse(res, [completed]);
  }); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  const result = await provider.generate(request);
  assert.equal(result.calls[0]!.id, 'call_1');
  assert.equal(srv.requests.length, 3);
  for (const body of srv.requests) assert.deepEqual(body, srv.requests[0]);
});

test('rate-limit backoff obeys user interruption', async t => {
  const aborter = new AbortController();
  const srv = await server((_body, res, index) => {
    res.statusCode = 429; res.setHeader('Content-Type', 'application/json'); res.setHeader('retry-after-ms', '1');
    res.end(JSON.stringify({ error: { message: 'Concurrent request limit reached' } }));
    if (index === 1) setTimeout(() => aborter.abort(), 50);
  }); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  await assert.rejects(provider.generate(request, undefined, aborter.signal));
  assert.equal(aborter.signal.aborted, true);
  assert.equal(srv.requests.length, 2);
});

test('modern Responses inputs retain explicit cache boundaries and opaque assistant replay', async t => {
  const srv = await server((_body, res) => sse(res, [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', model: 'gpt-6.1-sol' }), 'key');
  provider.client.baseURL = srv.url;
  const replay = [{ type: 'reasoning', encrypted_content: 'opaque', summary: [] }, { type: 'function_call', call_id: 'prior', name: 'file_read', arguments: '{}' }];
  const input: ContextRequest = { ...request, items: [...request.items, { kind: 'assistant', reply: { ...reply(''), replay } }, { kind: 'tool', callId: 'prior', text: 'evidence' }, { kind: 'guidance', text: 'new scoped rules' }] };
  await provider.generate(input);
  const first = srv.requests[0]!;
  assert.deepEqual(first.prompt_cache_options, { mode: 'implicit' });
  const items = first.input as JsonObject[];
  assert.equal(typeof items[1]!.content, 'string');
  assert.deepEqual(items.find(i => i.type === 'reasoning'), replay[0]);
  const output = items.find(i => i.type === 'function_call_output')!;
  assert.deepEqual(output.output, [{ type: 'input_text', text: 'evidence', prompt_cache_breakpoint: { mode: 'explicit' } }]);
  await provider.generate({ ...input, items: [...input.items, { kind: 'user', text: 'continue' }] });
  const next = srv.requests[1]!.input as JsonObject[];
  assert.deepEqual(next.slice(0, items.length), items);
});

test('initial scoped rules keep the static system cache anchor among the latest explicit boundaries', async t => {
  const srv = await server((_body, res) => sse(res, [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'gpt-6.1-sol', promptCacheBreakpoints: 'on' }), 'key');
  await provider.generate({ ...request, items: [{ kind: 'user', text: 'task' }, { kind: 'guidance', text: 'root rules' }] });
  const input = srv.requests[0]!.input as JsonObject[];
  const explicit = input.filter(item => Array.isArray(item.content) && (item.content as JsonObject[]).some(part => part.prompt_cache_breakpoint));
  assert.ok(explicit.length <= 3);
  assert.equal(explicit[0]!.role, 'developer');
  assert.equal((explicit[0]!.content as JsonObject[])[0]!.text, request.system);
});

test('unsupported cache extensions fall back once without removing the routing key or reasoning', async t => {
  const srv = await server((body, res) => {
    if (body.prompt_cache_options) {
      res.statusCode = 400; res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'prompt_cache_breakpoint is not supported on this model' } }));
    } else sse(res, [completed]);
  }); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'custom', promptCacheBreakpoints: 'on', reasoningEffort: 'low' }), 'key');
  const first = await provider.generate(request); await provider.generate(request);
  assert.equal(srv.requests.length, 3);
  assert.equal(first.cacheHints?.breakpoints, 'unsupported');
  assert.ok(srv.requests[0]!.prompt_cache_options);
  for (const body of srv.requests.slice(1)) {
    assert.equal(body.prompt_cache_options, undefined);
    assert.equal(body.prompt_cache_key, request.cacheKey);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.equal(typeof (body.input as JsonObject[])[0]!.content, 'string');
  }
});

test('Chat uses supported content-block breakpoints and reports compatible cache writes', async t => {
  const srv = await server((_body, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'chat', choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop', index: 0 }],
      usage: { prompt_tokens: 1200, completion_tokens: 10, total_tokens: 1210, prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 200 } } }));
  }); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: srv.url, model: 'gpt-6.1-sol', stream: false, promptCacheBreakpoints: 'on' }), 'key');
  const result = await provider.generate(request);
  assert.equal(result.usage.cacheWriteTokens, 200);
  assert.deepEqual(srv.requests[0]!.prompt_cache_options, { mode: 'implicit' });
  const message = (srv.requests[0]!.messages as JsonObject[])[0]!;
  assert.deepEqual(message.content, [{ type: 'text', text: request.system, prompt_cache_breakpoint: { mode: 'explicit' } }]);
});

test('auto uses standard cache requests for relayed GPT models and for older or unknown official models', async t => {
  const srv = await server((body, res) => {
    if (JSON.stringify(body).includes('"prompt_cache_breakpoint"')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'prompt_cache_breakpoint is not supported on this model' } }));
    } else sse(res, [completed]);
  }); t.after(() => srv.close());
  for (const [model, baseURL] of [['gpt-6.2-sol', srv.url], ['gpt-5.5', undefined], ['custom', undefined]] as const) {
    const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL, model }), 'key');
    provider.client.baseURL = srv.url;
    const result = await provider.generate(request);
    assert.deepEqual(result.cacheHints, { breakpoints: 'disabled', keyEnabled: true, adapterAttempts: 1 });
  }
  assert.equal(srv.requests.length, 3);
  for (const body of srv.requests) {
    assert.equal(body.prompt_cache_options, undefined);
    assert.equal(body.prompt_cache_key, request.cacheKey);
  }
});

test('a cache extension rejected inside an HTTP 200 stream safely falls back before any output', async t => {
  const srv = await server((body, res) => sse(res, body.prompt_cache_options
    ? [{ type: 'error', code: 'unsupported_parameter', message: 'prompt_cache_breakpoint is not supported on this model', param: 'prompt_cache_breakpoint', sequence_number: 0 }]
    : [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'gpt-6.1-sol', promptCacheBreakpoints: 'on' }), 'key');
  const first = await provider.generate(request); await provider.generate(request);
  assert.equal(srv.requests.length, 3);
  assert.ok(srv.requests[0]!.prompt_cache_options);
  assert.equal(srv.requests[1]!.prompt_cache_options, undefined);
  assert.equal(srv.requests[2]!.prompt_cache_options, undefined);
  assert.equal(first.cacheHints?.breakpoints, 'unsupported');
  assert.equal(first.cacheHints?.adapterAttempts, 2);
});

test('cache rejection after a visible stream delta does not replay the request', async t => {
  const srv = await server((_body, res) => sse(res, [
    { type: 'response.output_text.delta', delta: 'partial', output_index: 0, content_index: 0, sequence_number: 1 },
    { type: 'error', code: 'unsupported_parameter', message: 'prompt_cache_breakpoint is not supported', sequence_number: 2 },
  ])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'gpt-6.1-sol', promptCacheBreakpoints: 'on' }), 'key');
  await assert.rejects(provider.generate(request, () => {}), /not supported/);
  assert.equal(srv.requests.length, 1);
});

test('new sessions reuse unsupported-cache knowledge only for the same endpoint, model and credential', async t => {
  const srv = await server((body, res) => sse(res, body.prompt_cache_options
    ? [{ type: 'error', code: 'unsupported_parameter', message: 'prompt_cache_breakpoint is not supported on this model', sequence_number: 0 }]
    : [completed])); t.after(() => srv.close());
  const config = configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'gpt-6.1-sol', promptCacheBreakpoints: 'on' });
  await new OpenAIProvider(config, 'account-a').generate(request);
  assert.equal(srv.requests.length, 2);
  const second = await new OpenAIProvider(config, 'account-a').generate(request);
  assert.equal(second.cacheHints?.adapterAttempts, 1);
  assert.equal(second.cacheHints?.breakpoints, 'unsupported');
  const other = await new OpenAIProvider(config, 'account-b').generate(request);
  assert.equal(other.cacheHints?.adapterAttempts, 2);
  assert.equal(srv.requests.length, 5);
});

test('an SDK APIError without HTTP status from a streamed error envelope falls back safely', async t => {
  const srv = await server((body, res) => sse(res, body.prompt_cache_options
    ? [{ error: { code: 'invalid_parameter', message: 'prompt_cache_breakpoint is not supported on this model' } }]
    : [completed])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'gpt-6.1-sol', promptCacheBreakpoints: 'on' }), 'key');
  const result = await provider.generate(request);
  assert.equal(result.calls[0]!.id, 'call_1');
  assert.equal(result.cacheHints?.breakpoints, 'unsupported');
  assert.equal(result.cacheHints?.adapterAttempts, 2);
  assert.equal(srv.requests.length, 2);
});
