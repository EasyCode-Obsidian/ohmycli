import { test } from 'node:test';
import { locale, setLanguage } from '../src/i18n.js';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAIProvider, responsesInput, chatMessages } from '../src/provider.js';
import { configSchema } from '../src/config.js';
import type { ContextRequest, JsonObject } from '../src/types.js';

const request: ContextRequest = { system: 'rules', snapshot: '{"goal":"test"}', items: [{ kind: 'user', text: 'inspect' }], tools: [{ name: 'file_read', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } }] };
async function server(handler: (body: JsonObject, response: ServerResponse) => void) {
  const requests: JsonObject[] = [];
  const srv = createServer(async (req, res) => {
    try {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(parts).toString()) as JsonObject;
      requests.push(body);
      handler(body, res);
    } catch (error) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: String(error) } })); }
  });
  await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
  return { requests, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`, close: () => new Promise<void>((resolve, reject) => { srv.close(error => error ? reject(error) : resolve()); srv.closeAllConnections(); }) };
}
function json(res: ServerResponse, value: unknown) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); }
function sse(res: ServerResponse, values: unknown[]) {
  res.setHeader('Content-Type', 'text/event-stream');
  for (const value of values) res.write(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`);
  res.end();
}

test('Responses keeps encrypted reasoning, phase and tool IDs on replay without server history chaining', async t => {
  const output = [
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque-state' },
    { type: 'message', id: 'msg_1', role: 'assistant', phase: 'commentary', status: 'completed', content: [{ type: 'output_text', text: 'checking', annotations: [] }] },
    { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'file_read', arguments: '{"path":"a.txt"}', status: 'completed' },
  ];
  const srv = await server((_body, res) => json(res, { id: 'resp_1', object: 'response', created_at: 1, status: 'completed', output, usage: { input_tokens: 123, output_tokens: 12, total_tokens: 135, output_tokens_details:{reasoning_tokens:4}, input_tokens_details: { cached_tokens: 100 } } }));
  t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test-model', stream: false }), 'test-key');
  const response = await provider.generate(request);
  assert.equal(response.calls[0]!.id, 'call_1');
  assert.equal(response.usage.cachedTokens, 100);
  assert.equal(response.usage.reasoningTokens,4);
  assert.equal(response.usage.outputTokens,12); // Reasoning is included, never added twice.
  assert.equal(response.replay[0]!.encrypted_content, 'opaque-state');
  assert.equal(response.replay[1]!.phase, 'commentary');
  const next = { ...request, items: [...request.items, { kind: 'assistant' as const, reply: response }, { kind: 'tool' as const, callId: 'call_1', text: 'read result' }] };
  await provider.generate(next);
  const second = srv.requests[1]!;
  assert.equal(second.store, false);
  assert.ok(!('max_output_tokens' in second));
  assert.equal(second.previous_response_id, undefined);
  const input = second.input as JsonObject[];
  assert.ok(input.some(item => item.type === 'reasoning' && item.encrypted_content === 'opaque-state'));
  assert.ok(input.some(item => item.type === 'function_call_output' && item.call_id === 'call_1'));
  assert.deepEqual(input, responsesInput(next));
});

test('Responses sends native persistent reasoning and replays hosted clock items without invoking them locally', async context => {
  const now = new Date().toISOString();
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const clock = [
    { type: 'configuration_update', id: 'conf_1', reasoning: { experimental: { persistent: { deadline: '24h' } } } },
    { type: 'reasoning_deadline', id: 'rd_1', reason: 'activated', deadline },
    { type: 'current_time_reminder', id: 'time_1', current_time: now },
    { type: 'clock_call', id: 'cc_1', call_id: 'clock_1' },
    { type: 'clock_call_output', id: 'co_1', call_id: 'clock_1', output: now },
  ];
  const endpoint = await server((body, result) => {
    const followUp = (body.input as JsonObject[]).some(item => item.type === 'function_call_output');
    const output = followUp ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }]
      : [...clock, { type: 'function_call', id: 'fc_1', name: 'file_read', arguments: '{}', call_id: 'local_1' }];
    const response = { status: 'completed', output, service_tier: 'ultrafast' };
    if (body.stream) sse(result, [{ type: 'response.completed', response }]);
    else json(result, response);
  });
  context.after(() => endpoint.close());
  for (const stream of [true, false]) {
    const config = configSchema.parse({ model: 'alias', baseURL: endpoint.url, stream, speedMode: 'ultrafast', persistentReasoning: true, persistentBackend: 'native', reasoningEffort: 'max' });
    const provider = new OpenAIProvider(config, 'fixture');
    const first = await provider.generate(request);
    assert.deepEqual(first.calls.map(call => call.id), ['local_1']);
    assert.deepEqual(first.inference, { speed: 'ultrafast', served: 'ultrafast', deadline });
    const next: ContextRequest = { ...request, items: [...request.items, { kind: 'assistant', reply: first }, { kind: 'tool', callId: 'local_1', text: 'result' }] };
    const second = await provider.generate(next);
    assert.equal(second.inference?.deadline, deadline);
    for (const body of endpoint.requests.slice(-2)) {
      assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: '24h' } } });
      assert.equal(body.service_tier, 'ultrafast');
      assert.equal(body.store, false);
      assert.equal(body.background, undefined);
      assert.deepEqual((body.tools as JsonObject[]).map(tool => tool.type), ['function', 'clock']);
    }
    assert.deepEqual((endpoint.requests.at(-1)!.input as JsonObject[]).slice(3, 3 + clock.length), clock);
    Object.assign(config, { speedMode: 'auto', persistentReasoning: false });
    const normal = await provider.generate(next);
    assert.equal(normal.inference, undefined);
    const last = endpoint.requests.at(-1)!;
    assert.deepEqual(last.reasoning, { effort: 'max' });
    assert.equal(last.service_tier, undefined);
    assert.doesNotMatch(JSON.stringify(last), /clock_call|reasoning_deadline|current_time_reminder|"clock"|persistent/);
  }
});

test('Fast sends a service tier on both OpenAI protocols and reports the tier actually served', async context => {
  const endpoint = await server((body, result) => {
    if (body.messages) {
      if (body.stream) sse(result, [{ choices: [], service_tier: 'priority' }, { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
      else json(result, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], service_tier: 'priority' });
    } else {
      const response = { status: 'completed', output: [], service_tier: 'default' };
      if (body.stream) sse(result, [{ type: 'response.completed', response }]);
      else json(result, response);
    }
  });
  context.after(() => endpoint.close());
  for (const protocol of ['chat', 'responses']) for (const stream of [true, false]) {
    const config = configSchema.parse({ provider: protocol, model: 'alias', baseURL: endpoint.url, stream, speedMode: 'fast' });
    const provider = new OpenAIProvider(config, 'fixture');
    const answer = await provider.generate(request);
    assert.deepEqual(answer.inference, { speed: 'fast', served: protocol === 'chat' ? 'priority' : 'default' });
    assert.equal(endpoint.requests.at(-1)!.service_tier, 'fast');
    assert.equal(endpoint.requests.at(-1)!.reasoning, undefined);
    if (protocol === 'chat') {
      Object.assign(config, { speedMode: 'ultrafast', persistentReasoning: true });
      await provider.generate(request);
      assert.equal(endpoint.requests.at(-1)!.service_tier, undefined);
      assert.doesNotMatch(JSON.stringify(endpoint.requests.at(-1)), /persistent|"clock"/);
    }
  }
});

test('persistent requests do not resubmit truncated streams, execute unconfirmed calls or ignore an expired deadline', async context => {
  const endpoint = await server((body, result) => {
    if (body.stream) return sse(result, [{ type: 'response.created' }]);
    if (body.service_tier) return json(result, { status: 'incomplete', incomplete_details: { reason: 'reasoning_deadline_exceeded' } });
    json(result, { status: 'completed', output: [{ type: 'function_call', name: 'file_read', arguments: '{}', call_id: 'call' }] });
  });
  context.after(() => endpoint.close());
  const config = configSchema.parse({ model: 'test', baseURL: endpoint.url, persistentReasoning: true, persistentBackend: 'native', streamRetries: 3 });
  const provider = new OpenAIProvider(config, 'fixture');
  await assert.rejects(provider.generate(request), { code: 'INCOMPLETE_RESPONSE' });
  config.stream = false;
  await assert.rejects(provider.generate(request), { code: 'PERSISTENT_UNCONFIRMED' });
  config.speedMode = 'fast';
  await assert.rejects(provider.generate(request), { code: 'REASONING_DEADLINE' });
  assert.equal(endpoint.requests.length, 3);
});

test('Responses preserves effort without requesting summaries or mixing them into text', async context => {
  const output = [
    { type: 'reasoning', id: 'reason', summary: [{ type: 'summary_text', text: '检查输入' }, { type: 'summary_text', text: '比对结果' }], encrypted_content: 'opaque' },
    { type: 'message', id: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '完成', annotations: [] }] },
  ];
  const response = { id: 'response', status: 'completed', output, usage: null };
  const endpoint = await server((body, result) => body.stream ? sse(result, [
    { type: 'response.reasoning_text.delta', delta: 'private' },
    { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: '检查' },
    { type: 'response.reasoning_summary_text.done', output_index: 0, summary_index: 0, text: '检查输入' },
    { type: 'response.output_text.delta', delta: '完成' }, { type: 'response.completed', response },
  ]) : json(result, response));
  context.after(() => endpoint.close());
  for (const stream of [true, false]) {
    const provider = new OpenAIProvider(configSchema.parse({ model: 'test', baseURL: endpoint.url, reasoningEffort: 'low', stream }), 'test');
    const visible: string[] = [];
    const answer = await provider.generate(request, part => visible.push(part));
    assert.deepEqual(endpoint.requests.at(-1)?.reasoning, { effort: 'low' });
    assert.equal(visible.join(''), '完成');
    assert.equal(answer.text, '完成');
    assert.equal(answer.replay[0]!.encrypted_content, 'opaque');
  }
});

test('Chat ignores reasoning summaries in both streamed and completed replies', async context => {
  const fields = { reasoning_summary: '公开摘要', reasoning_content: 'private state', reasoning: 'opaque' };
  const endpoint = await server((body, result) => body.stream ? sse(result, [
    { choices: [{ delta: fields, index: 0 }] }, { choices: [{ delta: { content: '正文' }, finish_reason: 'stop', index: 0 }] }, '[DONE]',
  ]) : json(result, { choices: [{ message: { content: '正文', ...fields }, finish_reason: 'stop' }] }));
  context.after(() => endpoint.close());
  for (const stream of [true, false]) {
    const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', model: 'test', baseURL: endpoint.url, stream }), 'test');
    const visible: string[] = [];
    const answer = await provider.generate(request, part => visible.push(part));
    assert.equal(visible.join(''), '正文');
    assert.equal(answer.text, '正文');
    assert.equal(answer.replay[0]?.reasoning_content, 'private state');
    assert.equal(answer.replay[0]?.reasoning_summary, undefined);
  }
});

test('Responses timing separates content, completion and a delayed stream close', async t => {
  const srv = await server((_body,res)=>{
    res.setHeader('Content-Type','text/event-stream');
    const send=(value:unknown)=>res.write('data: '+JSON.stringify(value)+'\n\n');
    send({type:'response.created',response:{status:'in_progress'}});
    send({type:'response.output_text.delta',delta:''});
    setTimeout(()=>{
      send({type:'response.function_call_arguments.delta',delta:'{}'});
      send({type:'response.output_text.delta',delta:'ready'});
      send({type:'response.completed',response:{status:'completed',output:[],usage:null}});
      setTimeout(()=>res.end(),60);
    },40);
  });t.after(()=>srv.close());
  const provider=new OpenAIProvider(configSchema.parse({provider:'responses',baseURL:srv.url,model:'test'}),'key');
  const response=await provider.generate(request),m=response.streamTimings!;
  assert.ok(m.firstEventMs!==null&&m.firstTextMs!==null&&m.firstArgumentsMs!==null&&m.lastContentMs!==null&&m.completedMs!==null&&m.streamEndMs!==null);
  assert.ok(m.firstArgumentsMs-m.firstEventMs>=20);
  assert.ok(response.firstTokenMs!==null && response.firstTokenMs-m.firstEventMs>=20, 'empty deltas are not a first token');
  assert.equal(m.lastArgumentsMs,m.firstArgumentsMs);
  assert.equal(m.lastTextMs,m.firstTextMs);
  assert.ok(m.firstTextMs>=m.firstArgumentsMs);
  assert.equal(m.lastContentMs,m.firstTextMs);
  assert.ok(m.completedMs>=m.lastContentMs);
  assert.ok(m.streamEndMs-m.completedMs>=30);
});

test('stream gaps distinguish metadata from content and do not shift on adapter fallback', async t => {
  let attempts=0;
  const srv=await server((_body,res)=>{
    if (++attempts===1) {
      setTimeout(()=>{res.statusCode=400;json(res,{error:{message:'unsupported prompt_cache_options'}});},80);
      return;
    }
    res.setHeader('Content-Type','text/event-stream');
    const send=(value:unknown)=>res.write('data: '+JSON.stringify(value)+String.fromCharCode(10,10));
    send({type:'response.output_text.delta',delta:'a'});
    setTimeout(()=>{
      send({type:'response.in_progress',response:{status:'in_progress'}});
      send({type:'response.output_text.delta',delta:''});
      setTimeout(()=>{
        send({type:'response.function_call_arguments.delta',delta:'{}'});
        send({type:'response.completed',response:{status:'completed',output:[],usage:null}});
        res.end();
      },30);
    },30);
  });t.after(()=>srv.close());
  const provider=new OpenAIProvider(configSchema.parse({provider:'responses',baseURL:srv.url,model:'gap-test',promptCacheBreakpoints:'on'}),'key');
  let visible='';const reply=await provider.generate(request,text=>{visible+=text;});
  const timings=reply.streamTimings!,gaps=timings.gaps!;
  assert.equal(attempts,2);assert.equal(reply.cacheHints?.adapterAttempts,2);
  assert.equal(visible,'a');assert.equal(gaps.eventCount,5);assert.equal(gaps.contentDeltas,2);
  assert.ok(timings.firstTextMs!>=60,'successful timestamps include rejected attempt');
  assert.ok(gaps.maxContentGapMs!==null&&gaps.maxEventGapMs!==null);
  assert.ok(Math.abs(gaps.maxContentGapMs-(timings.lastArgumentsMs!-timings.firstTextMs!))<0.001,'duration excludes attempt offset');
  assert.ok(gaps.maxContentGapMs>=gaps.maxEventGapMs);
});

test('Responses streams visible text and waits for a completed response before returning calls', async t => {
  const srv = await server((_body, res) => sse(res, [
    { type: 'response.output_text.delta', delta: 'hello', output_index: 0, content_index: 0, sequence_number: 1 },
    { type: 'response.completed', response: { id: 'resp', status: 'completed', output: [{ type: 'message', id: 'msg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hello', annotations: [] }] }], usage: null }, sequence_number: 2 },
  ])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  let visible = '';
  const response = await provider.generate(request, text => { visible += text; });
  assert.equal(visible, 'hello');
  assert.equal(response.text, 'hello');
  assert.notEqual(response.firstTokenMs, null);
  assert.equal(response.usage.reasoningTokens,null);
});

test('Responses distinguishes a provider cutoff from a configured limit and never replays an incomplete tool', async context => {
  const initialLocale = locale();
  setLanguage('zh');
  context.after(() => setLanguage(initialLocale));
  const response = { id: 'cutoff', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
    output: [{ type: 'function_call', call_id: 'partial', name: 'file_read', arguments: '{' }] };
  const endpoint = await server((body, result) => body.stream ? sse(result, [{ type: 'response.incomplete', response }]) : json(result, response));
  context.after(() => endpoint.close());
  for (const stream of [true, false]) {
    const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: endpoint.url, model: 'test', stream,
      maxOutputTokens: stream ? null : 16000 }), 'key');
    await assert.rejects(provider.generate(request), stream ? /未指定输出上限/ : /当前 16000/);
  }
  assert.equal(endpoint.requests.length, 2);
  assert.ok(!('max_output_tokens' in endpoint.requests[0]!));
  assert.equal(endpoint.requests[1]!.max_output_tokens, 16000);
});

test('a truncated Responses stream never returns a partly generated tool call', async t => {
  const srv = await server((_body, res) => sse(res, [
    { type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0, delta: '{"path":"target"}', sequence_number: 1 },
  ])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'responses', baseURL: srv.url, model: 'test' }), 'key');
  await assert.rejects(provider.generate(request), /without response.completed/);
});

test('Chat handles repeated tool metadata in interleaved deltas without deduplicating argument text', async context => {
  const chunk = (index: number, id: string, name: string, args: string, done = false) => ({
    choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name, arguments: args } }] }, finish_reason: done ? 'tool_calls' : null }],
  });
  const endpoint = await server((_body, response) => sse(response, [
    chunk(0, 'read', 'file_read', '{"path":"'), chunk(1, 'list', 'directory_list', '{"path":"'),
    chunk(0, 'read', 'file_read', 'a'), chunk(0, 'read', 'file_read', 'a'), chunk(1, 'list', 'directory_list', '."}'),
    chunk(0, 'read', 'file_read', '"}', true), '[DONE]',
  ]));
  context.after(() => endpoint.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: endpoint.url, model: 'test' }), 'key');
  const result = await provider.generate(request);
  assert.deepEqual(result.calls, [
    { id: 'read', name: 'file_read', arguments: '{"path":"aa"}' },
    { id: 'list', name: 'directory_list', arguments: '{"path":"."}' },
  ]);
});

test('Chat rejects a tool finish with no calls and distinguishes missing counters from explicit zero', async context => {
  const endpoint = await server((_body, response) => {
    const count = endpoint.requests.length;
    json(response, { choices: [{ finish_reason: count === 1 ? 'tool_calls' : 'stop', message: { role: 'assistant', content: 'ok' } }],
      usage: { prompt_tokens: 100, completion_tokens: 1, ...(count === 3 ? { prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } : {}) } });
  });
  context.after(() => endpoint.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: endpoint.url, model: 'test', stream: false }), 'key');
  await assert.rejects(provider.generate(request), { code: 'INVALID_TOOL_CALL' });
  const absent = (await provider.generate(request)).usage;
  const zero = (await provider.generate(request)).usage;
  assert.equal(absent.cacheReadReported, false);
  assert.equal(zero.cacheReadReported, true);
  assert.equal(absent.cacheWriteReported, false);
  assert.equal(zero.cacheWriteReported, true);
});

test('Chat streaming reconstructs fragmented calls and preserves compatible reasoning without displaying it', async t => {
  const chunk = (delta: unknown, finish_reason: string | null = null) => ({ id: 'chat_1', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta, finish_reason }] });
  const srv = await server((_body, res) => sse(res, [
    chunk({ role: 'assistant', reasoning_content: 'opaque-compatible-state' }),
    chunk({ content: 'checking' }),
    chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'file_read', arguments: '{"pa' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] }, 'tool_calls'),
    { id: 'chat_1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140, completion_tokens_details:{reasoning_tokens:7}, prompt_tokens_details: { cached_tokens: 80 } } },
    '[DONE]',
  ])); t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: srv.url, model: 'test' }), 'key');
  let visible = '';
  const response = await provider.generate(request, text => { visible += text; });
  assert.equal(visible, 'checking');
  assert.ok(!('max_completion_tokens' in srv.requests[0]!) && !('max_tokens' in srv.requests[0]!));
  assert.deepEqual(response.calls, [{ id: 'call_1', name: 'file_read', arguments: '{"path":"a.txt"}' }]);
  assert.equal(response.replay[0]!.reasoning_content, 'opaque-compatible-state');
  assert.equal(response.usage.cachedTokens, 80);
  assert.equal(response.usage.reasoningTokens,7);
  const messages = chatMessages({ ...request, items: [...request.items, { kind: 'assistant', reply: response }, { kind: 'tool', callId: 'call_1', text: 'result' }] });
  assert.equal((messages.at(-2) as unknown as JsonObject).reasoning_content, 'opaque-compatible-state');
  assert.equal((messages.at(-1) as unknown as JsonObject).tool_call_id, 'call_1');
});

test('Chat length truncation is a failure, including when the message contains tool calls', async t => {
  const srv = await server((_body, res) => json(res, { id: 'chat', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: null, tool_calls: [{ id: 'call', type: 'function', function: { name: 'file_read', arguments: '{}' } }] } }], usage: null }));
  t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: srv.url, model: 'test', stream: false, maxOutputTokens: 4096 }), 'key');
  await assert.rejects(provider.generate(request), /finish_reason=length/);
  assert.equal(srv.requests[0]!.max_completion_tokens, 4096);
  assert.equal(srv.requests[0]!.max_tokens, undefined);
});

test('Chat non-streaming retains tool arguments and private compatibility fields', async t => {
  const srv = await server((_body, res) => json(res, { id: 'chat', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: 'opaque', tool_calls: [{ id: 'call', type: 'function', function: { name: 'file_read', arguments: '{"path":"x"}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
  t.after(() => srv.close());
  const provider = new OpenAIProvider(configSchema.parse({ provider: 'chat', baseURL: srv.url, model: 'test', stream: false }), 'key');
  const response = await provider.generate(request);
  assert.equal(response.replay[0]!.reasoning_content, 'opaque');
  assert.equal(response.calls[0]!.name, 'file_read');
  assert.equal(response.usage.inputTokens, 10);
});

test('API credentials cannot be embedded in a persisted provider URL', () => {
  assert.throws(() => new OpenAIProvider(configSchema.parse({ model: 'test', baseURL: 'https://user:secret@example.com/v1' }), 'key'),
    { code: 'INVALID_BASE_URL' });
});
