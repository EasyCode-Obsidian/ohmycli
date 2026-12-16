import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { Content } from '@google/genai';
import { configSchema } from '../src/config.js';
import { Harness, usageCost } from '../src/harness.js';
import { sessionEfficiency } from '../src/metrics.js';
import { createProvider } from '../src/provider.js';
import type { JsonObject } from '../src/types.js';
import { fixture } from './helpers.js';

const key = 'native-fixture-key';
const paths = ['one.txt', 'two.txt'];
const args = (path: string) => ({ path, start_line: null, end_line: null, offset: null, limit: null });

async function endpoint(t: TestContext, send: (round: number, response: ServerResponse) => void) {
  const requests: { url: string; headers: IncomingHttpHeaders; body: JsonObject }[] = [];
  const server = createServer(async (request, response) => {
    try {
      const body = await json(request) as JsonObject;
      requests.push({ url: request.url!, headers: request.headers, body });
      send(requests.length, response);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { requests, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}/fixture` };
}

test('a Claude gateway that rejects cache boundaries retries with the same messages and no boundary', async t => {
  const { origin, requests } = await endpoint(t, (round, response) => {
    if (round === 1) {
      response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        type: 'error', error: { type: 'invalid_request_error', message: 'cache_control is not supported' },
      }));
    } else respond(response, { content: [{ type: 'text', text: 'verified' }], stop_reason: 'end_turn', usage: { input_tokens: 120, output_tokens: 4 } });
  });
  const provider = createProvider(configSchema.parse({ provider: 'claude', baseURL: origin, model: 'fixture-model', stream: false }), key);
  const reply = await provider.generate({ system: 'Stable system instructions', snapshot: '{}', items: [{ kind: 'user', text: 'Check the result' }], tools: [] });
  assert.equal(reply.text, 'verified');
  assert.equal(reply.usage.cacheWriteReported, false);
  assert.equal(reply.usage.inputTokensComplete, false);
  assert.equal(usageCost(reply.usage, { input: 1, cachedInput: 0.1, output: 4, cacheWrite: 2 }), null);
  assert.deepEqual(reply.cacheHints, { breakpoints: 'unsupported', keyEnabled: false, adapterAttempts: 2 });
  const [initial, retry] = requests.map(request => JSON.stringify(request.body));
  assert.match(initial!, /"cache_control"/);
  assert.equal(initial!.replace(/,"cache_control":\{"type":"ephemeral"\}/g, ''), retry);
});

function respond(response: ServerResponse, body: unknown) {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

for (const protocol of ['chat', 'responses', 'claude', 'gemini'] as const) {
  test('CLI persistence and goals use ordinary ' + protocol + ' requests with isolated tool-free review', async context => {
    const { origin, requests } = await endpoint(context, (round, response) => {
      const met = round === 4;
      const text = round % 2 ? round === 1 ? 'draft' : 'verified' : JSON.stringify({
        status: met ? 'complete' : 'continue', reason: met ? 'verified' : 'missing the conclusion',
        checks: [{ criterion: 'conclusion', met, evidence: met ? 'verified' : 'absent' }],
      });
      if (protocol === 'responses') return respond(response, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] });
      if (protocol === 'chat') return respond(response, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] });
      if (protocol === 'claude') return respond(response, { stop_reason: 'end_turn', content: [{ type: 'text', text }] });
      respond(response, { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] });
    });
    const sample = fixture([], { provider: protocol, baseURL: origin, model: 'custom', stream: false, persistentReasoning: true });
    context.after(() => sample.close());
    const provider = createProvider(sample.config, key);
    const session = sample.store.createSession(provider.identity);
    const harness = new Harness(sample.store, sample.config, provider, session);
    assert.equal(await harness.run('Write a conclusion'), 'verified');
    assert.equal(requests.length, 4);
    for (const [index, { body }] of requests.entries()) {
      assert.doesNotMatch(JSON.stringify(body), /"persistent"|"clock"|reasoning_deadline/);
      if (index % 2) {
        assert.match(JSON.stringify(body), /ohmycli acceptance review/);
        assert.equal((body.tools as unknown[] | undefined)?.length ?? 0, 0);
      } else assert.match(JSON.stringify(body), /ohmycli persistent execution/);
    }
    assert.match(JSON.stringify(requests[2]?.body), /missing the conclusion/);
    assert.equal(session.goal?.status, 'completed');
  });
}

test('Claude downgrades a rejected 1h TTL to 5m, keeps the prompt and remembers the accepted setting', async context => {
  const { origin, requests } = await endpoint(context, (round, response) => {
    if (round === 1) response.writeHead(422, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      type: 'error', error: { type: 'invalid_request_error', message: 'cache_control.ttl must be 5m' },
    }));
    else respond(response, { content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn',
      usage: { input_tokens: 22, output_tokens: 2, cache_read_input_tokens: 150, cache_creation_input_tokens: 30,
        cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 0 } } });
  });
  const config = configSchema.parse({ provider: 'claude', model: 'fixture', baseURL: origin, stream: false, promptCacheBreakpoints: 'explicit', promptCacheTTL: '1h' });
  const provider = createProvider(config, key);
  const request = { system: 'Stable instructions', snapshot: '{}', items: [], tools: [] };
  const result = await provider.generate(request);
  assert.equal(result.usage.inputTokens, 202);
  assert.equal(result.usage.cacheWriteTokens, 30);
  assert.deepEqual(result.usage.cacheWriteBreakdown, { '5m': 30, '1h': 0 });
  assert.deepEqual(result.cacheHints, { breakpoints: 'enabled', keyEnabled: false, adapterAttempts: 2, ttl: '5m' });
  await provider.generate(request);
  assert.equal(requests.length, 3);
  const bodies = requests.map(request => JSON.stringify(request.body));
  assert.match(bodies[0]!, /"ttl":"1h"/);
  assert.equal(bodies[0]!.replaceAll(',"ttl":"1h"', ''), bodies[1]);
  assert.equal(bodies[1], bodies[2]);
});

test('Claude streaming accepts cache creation breakdown from message_delta without a top-level write count', async context => {
  const { origin, requests } = await endpoint(context, (_round, response) => streamResponse(response, [
    { type: 'message_start', message: { id: 'msg1', type: 'message', role: 'assistant', content: [], model: 'fixture', stop_reason: null,
      usage: { input_tokens: 20, cache_read_input_tokens: 40, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1, cache_creation: { ephemeral_5m_input_tokens: 11, ephemeral_1h_input_tokens: 29 } } },
    { type: 'message_stop' },
  ], true));
  const provider = createProvider(configSchema.parse({ provider: 'claude', baseURL: origin, model: 'fixture', stream: true, promptCacheTTL: '1h' }), key);
  const result = await provider.generate({ system: 'Stable', snapshot: '{}', items: [], tools: [] });
  assert.equal(result.text, 'OK');
  assert.equal(requests.length, 1);
  assert.equal(result.usage.inputTokens, 100);
  assert.equal(result.usage.cacheWriteReported, true);
  assert.equal(result.usage.cacheWriteTokens, 40);
  assert.deepEqual(result.usage.cacheWriteBreakdown, { '5m': 11, '1h': 29 });
});

test('Claude respects cache off and never retries an unrelated request error', async context => {
  const { origin, requests } = await endpoint(context, (_round, response) => {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid model' } }));
  });
  for (const mode of ['off', 'auto']) {
    const provider = createProvider(configSchema.parse({ provider: 'claude', baseURL: origin, model: 'fixture', stream: false, promptCacheBreakpoints: mode }), key);
    await assert.rejects(provider.generate({ system: 'Stable', snapshot: '{}', items: [], tools: [] }), /invalid model/);
  }
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[0]!.body), /cache_control/);
  assert.match(JSON.stringify(requests[1]!.body), /cache_control/);
});

function streamResponse(response: ServerResponse, events: unknown[], named = false) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of events) {
    if (named) response.write(`event: ${(event as { type: string }).type}\n`);
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  response.end();
}

test('persistent requests outlast the normal timeout but still stop immediately on user cancellation', async context => {
  const controller = new AbortController();
  const { origin, requests } = await endpoint(context, (round, response) => {
    if (round > 1) return controller.abort(new Error('manual stop'));
    setTimeout(() => respond(response, { status: 'completed', output: [
      { type: 'reasoning_deadline', id: 'rd_1', deadline: new Date(Date.now() + 60_000).toISOString(), reason: 'activated' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] },
    ] }), 1200);
  });
  const sample = fixture([], { provider: 'responses', model: 'test', baseURL: origin, persistentReasoning: true, persistentBackend: 'native', requestTimeoutMs: 1000, stream: false });
  context.after(() => sample.close());
  const provider = createProvider(sample.config, key);
  const session = sample.store.createSession(provider.identity);
  const harness = new Harness(sample.store, sample.config, provider, session);
  assert.equal(await harness.run('Slow reply'), 'done');
  await assert.rejects(harness.run('Stop me', { signal: controller.signal }), /manual stop/);
  assert.equal(sample.store.getSession(session.id).status, 'interrupted');
  assert.equal(requests.length, 2);
});

test('persistent turns survive tool checkpoints and session reload without resetting the server deadline', async context => {
  const deadline = { type: 'reasoning_deadline', id: 'rd_1', deadline: new Date(Date.now() + 60_000).toISOString(), reason: 'activated' } as const;
  const { origin, requests } = await endpoint(context, (round, response) => {
    const output = round === 1 ? [deadline, { type: 'function_call', call_id: 'read_1', name: 'file_read', arguments: JSON.stringify(args('one.txt')) }]
      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }];
    respond(response, { status: 'completed', output });
  });
  const sample = fixture([], { provider: 'responses', model: 'test', baseURL: origin, persistentReasoning: true, persistentBackend: 'native', stream: false, maxToolRounds: 1, preloadFiles: false });
  context.after(() => sample.close());
  writeFileSync(join(sample.root, 'one.txt'), 'one');
  const provider = createProvider(sample.config, key);
  const session = sample.store.createSession(provider.identity);
  const harness = new Harness(sample.store, sample.config, provider, session);
  await assert.rejects(harness.run('Review the document'), { code: 'ROUND_LIMIT' });
  assert.equal(sample.store.toolRun(session.id, 'read_1')?.status, 'finished');
  harness.checkpoint('compact');
  const restored = sample.store.getSession(session.id);
  assert.deepEqual(restored.frame.reasoningDeadline, deadline);
  const resumed = new Harness(sample.store, sample.config, provider, restored);
  assert.equal(await resumed.run(null), 'done');
  assert.deepEqual((requests[1]?.body.input as JsonObject[]).filter(item => item.type === 'reasoning_deadline'), [deadline]);
  assert.equal(sample.store.metrics(session.id).at(-1)?.inference?.deadline, deadline.deadline);
  resumed.checkpoint('final');
  assert.equal(restored.frame.reasoningDeadline, undefined);
  restored.frame.reasoningDeadline = { ...deadline, type: 'reasoning_deadline', deadline: new Date(0).toISOString() };
  await assert.rejects(resumed.run(null), { code: 'REASONING_DEADLINE' });
  assert.equal(requests.length, 2);
});

test('Claude Fast is opt-in and compatible with adaptive thinking, effort and cache control', async context => {
  const message = { id: 'msg', role: 'assistant', type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { speed: 'fast', output_tokens: 2, input_tokens: 1 } };
  const { origin, requests } = await endpoint(context, (round, result) => {
    if (round !== 1) return respond(result, message);
    streamResponse(result, [
      { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' },
    ], true);
  });
  const request = { system: 'Stable', snapshot: '{}', items: [], tools: [] };
  for (const stream of [true, false]) {
    const config = configSchema.parse({ provider: 'claude', model: 'alias', baseURL: origin, stream, speedMode: 'fast', claudeAdaptiveThinking: true, reasoningEffort: 'max', persistentReasoning: true });
    const answer = await createProvider(config, key).generate(request);
    assert.deepEqual(answer.inference, { speed: 'fast', served: 'fast' });
    const { body, headers } = requests.at(-1)!;
    assert.equal(body.speed, 'fast');
    assert.equal(headers['anthropic-beta'], 'fast-mode-2026-02-01');
    assert.deepEqual(body.thinking, { type: 'adaptive' });
    assert.deepEqual(body.output_config, { effort: 'max' });
    assert.match(JSON.stringify(body), /cache_control/);
    assert.doesNotMatch(JSON.stringify(body), /service_tier|persistent|clock/);
  }
  const config = configSchema.parse({ provider: 'claude', model: 'alias', baseURL: origin, stream: false });
  await createProvider(config, key).generate(request);
  assert.equal(requests.at(-1)!.headers['anthropic-beta'], undefined);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)!.body), /speed|thinking|output_config/);
});

test('Gemini does not request thoughts and keeps signed parts separate from visible text', async context => {
  const output = { candidates: [{ content: { parts: [{ thought: true, text: '步骤概览', thoughtSignature: 'opaque' }, { text: '结果' }] }, finishReason: 'STOP' }] };
  const { origin, requests } = await endpoint(context, (round, result) => {
    if (round === 1) streamResponse(result, [output]);
    else respond(result, output);
  });
  const request = { system: 'test', snapshot: '{}', items: [], tools: [] };
  for (const stream of [true, false]) {
    const provider = createProvider(configSchema.parse({ provider: 'gemini', baseURL: origin + '/v1beta', model: 'test', stream, streamRetries: 0 }), key);
    const visible: string[] = [];
    const answer = await provider.generate(request, part => visible.push(part));
    assert.equal(visible.join(''), '结果');
    assert.equal(answer.text, '结果');
    assert.equal(answer.replay[0]?.thoughtSignature, 'opaque');
  }
  assert.equal(requests.length, 2);
  for (const { body } of requests) assert.doesNotMatch(JSON.stringify(body), /includeThoughts/);
});

async function run(t: TestContext, providerKind: 'claude' | 'gemini', baseURL: string, stream: boolean) {
  const f = fixture([], { provider: providerKind, model: 'fixture-model', baseURL, stream, streamRetries: 0, preloadFiles: false });
  t.after(() => f.close());
  for (const path of paths) writeFileSync(join(f.root, path), `verified ${path}`);
  const provider = createProvider(f.config, key);
  const session = f.store.createSession(provider.identity);
  const harness = new Harness(f.store, f.config, provider, session);
  const chunks: string[] = [];
  const read: { name: string; ok: boolean }[] = [];
  assert.equal(await harness.run('Read these two files.', {
    onText: text => chunks.push(text),
    onTool: (name, ok) => read.push({ name, ok }),
  }), 'verified');
  assert.equal(chunks.join(''), 'verified');
  assert.deepEqual(read, paths.map(() => ({ name: 'file_read', ok: true })));
  const metrics = f.store.metrics(session.id);
  assert.equal(metrics.length, 2);
  assert.ok(metrics.every(metric => metric.reported));
  return { metrics, totals: sessionEfficiency(metrics) };
}

for (const stream of [true, false]) {
  test(`Claude Messages preserves signed tool turns and tracks cache reads and writes (stream=${stream})`, async t => {
    const thinking = { type: 'thinking', thinking: 'private', signature: 'claude-signature' };
    const toolUses = paths.map((path, i) => ({ type: 'tool_use', id: `toolu_${i}`, name: 'file_read', input: args(path) }));
    const { origin, requests } = await endpoint(t, (round, response) => {
      const first = round === 1;
      const content = first ? [thinking, ...toolUses] : [{ type: 'text', text: 'verified' }];
      const stop_reason = first ? 'tool_use' : 'end_turn';
      const usage = { input_tokens: 80, output_tokens: 14, cache_read_input_tokens: first ? 0 : 5120, cache_creation_input_tokens: first ? 5120 : 32 };
      const message = { id: `msg_${round}`, model: 'fixture-model', role: 'assistant', type: 'message', stop_reason, stop_sequence: null, content, usage };
      if (!stream) return respond(response, message);
      const blocks = content.flatMap((block, index) => {
        const start = block.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' }
          : block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
        const deltas = block.type === 'thinking'
          ? [{ type: 'thinking_delta', thinking: thinking.thinking }, { type: 'signature_delta', signature: thinking.signature }]
          : block.type === 'tool_use' && 'input' in block ? [{ type: 'input_json_delta', partial_json: JSON.stringify(block.input) }]
          : [{ type: 'text_delta', text: 'verified' }];
        return [{ type: 'content_block_start', index, content_block: start },
          ...deltas.map(delta => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }];
      });
      streamResponse(response, [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } },
        ...blocks, { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
        { type: 'message_stop' },
      ], true);
    });
    const { metrics, totals } = await run(t, 'claude', origin + '/v1', stream);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.url, '/fixture/v1/messages');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      assert.ok(request.headers['anthropic-version']);
      assert.equal(request.body.stream ?? false, stream);
      assert.equal(request.body.max_tokens, 16_384);
    }
    const first = requests[0]!.body;
    const second = requests[1]!.body;
    assert.deepEqual(first.system, second.system);
    assert.deepEqual(first.tools, second.tools);
    assert.ok((first.tools as Anthropic.Tool[]).some(tool => tool.name === 'file_read' && tool.input_schema.type === 'object'));
    assert.match(JSON.stringify(first.system), /"cache_control":\{"type":"ephemeral"\}/);
    const messages = second.messages as Anthropic.MessageParam[];
    const initial = (first.messages as Anthropic.MessageParam[])[0]?.content as Anthropic.TextBlockParam[];
    const replayed = messages[0]?.content as Anthropic.TextBlockParam[];
    assert.deepEqual(replayed.map(block => block.text), initial.map(block => block.text));
    assert.deepEqual(replayed[0]?.cache_control, initial[0]?.cache_control);
    assert.deepEqual(initial.at(-1)?.cache_control, { type: 'ephemeral' });
    assert.deepEqual(messages[1], { role: 'assistant', content: [thinking, ...toolUses] });
    const results = messages[2]?.content as Anthropic.ToolResultBlockParam[];
    assert.deepEqual(results.map(block => [block.type, block.tool_use_id]), toolUses.map(tool => ['tool_result', tool.id]));
    assert.match(String(results[0]?.content), /verified one\.txt/);
    assert.deepEqual(results.at(-1)?.cache_control, { type: 'ephemeral' });
    assert.deepEqual(metrics.map(m => [m.inputTokens, m.outputTokens, m.cachedTokens, m.cacheWriteTokens]),
      [[5200, 14, 0, 5120], [5232, 14, 5120, 32]]);
    assert.equal(totals.cachedTokens, 5120);
    assert.equal(totals.cacheWriteTokens, 5152);
    assert.equal(totals.latestRun?.cacheWriteTokens, 5152);
    assert.equal(totals.ordinaryInputTokens, 160);
    assert.equal(totals.cacheWriteReportedRequests, 2);
  });

  test(`Gemini GenerateContent replays signed calls and reports actual cached tokens (stream=${stream})`, async t => {
    const calls = paths.map((path, i) => ({
      ...(i === 0 ? { thoughtSignature: 'gemini-signature' } : {}),
      functionCall: { name: 'file_read', args: args(path), ...(stream ? { id: `call_${i}` } : {}) },
    }));
    const { origin, requests } = await endpoint(t, (round, response) => {
      const first = round === 1;
      const prompt = { promptTokenCount: 5300, ...(first ? {} : { cachedContentTokenCount: 5120 }) };
      const output = { candidatesTokenCount: 14, thoughtsTokenCount: 6, toolUsePromptTokenCount: first ? 0 : 3 };
      if (!stream) return respond(response, {
        candidates: [{ content: { role: 'model', parts: first ? calls : [{ text: 'verified' }] }, finishReason: 'STOP' }],
        usageMetadata: { ...prompt, ...output },
      });
      streamResponse(response, [
        { candidates: [{ content: { role: 'model', parts: first ? calls : [{ text: 'veri' }] } }], usageMetadata: prompt },
        { candidates: [{ ...(first ? {} : { content: { role: 'model', parts: [{ text: 'fied' }] } }), finishReason: 'STOP' }], usageMetadata: output },
      ]);
    });
    const { metrics, totals } = await run(t, 'gemini', origin + '/v1beta', stream);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.url, '/fixture/v1beta/models/fixture-model:' + (stream ? 'streamGenerateContent?alt=sse' : 'generateContent'));
      assert.equal(request.headers['x-goog-api-key'], key);
      assert.ok(!JSON.stringify(request.body).includes('"maxOutputTokens"'));
    }
    const first = requests[0]!.body;
    const second = requests[1]!.body;
    assert.ok(first.systemInstruction);
    assert.deepEqual(first.systemInstruction, second.systemInstruction);
    assert.deepEqual(first.tools, second.tools);
    assert.match(JSON.stringify(first.tools), /"parametersJsonSchema":\{/);
    const contents = second.contents as Content[];
    assert.deepEqual(contents.slice(0, -2), first.contents);
    assert.deepEqual(contents.at(-2), { role: 'model', parts: calls });
    const results = contents.at(-1)?.parts?.map(part => part.functionResponse);
    assert.deepEqual(results?.map(result => [result?.name, result?.id]), calls.map(call => ['file_read', call.functionCall.id]));
    assert.match(JSON.stringify(results?.[0]?.response), /verified one\.txt/);
    assert.deepEqual(metrics.map(m => [m.inputTokens, m.outputTokens, m.cachedTokens, m.reasoningTokens]),
      [[5300, 20, 0, 6], [5303, 20, 5120, 6]]);
    assert.equal(totals.cachedTokens, 5120);
    assert.equal(totals.cacheWriteTokens, 0);
  });
}
