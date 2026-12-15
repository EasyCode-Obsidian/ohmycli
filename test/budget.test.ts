import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configSchema, workspaceSettings } from '../src/config.js';
import { budgetBounds, parseCompressionThreshold, parseTokenAmount, planContextBudget, presentContextBudget, toolPreviewTokens } from '../src/budget.js';
import { fixture, reply } from './helpers.js';
import { AgentController } from '../src/controller.js';
import { budgetLabel } from '../src/ui/budget-label.js';
import type { Frame, Metrics } from '../src/types.js';

test('all models start with the same 128k total window and room to grow before compression', () => {
  for (const model of ['', 'vendor/demo-flash-2', 'custom-model', 'gpt-6.1-sol']) {
    const config = configSchema.parse({ model });
    const first = planContextBudget(config, { required: 2000, evidence: 0 });
    assert.equal(first.modelWindowSource, 'default');
    assert.equal(first.modelWindowTokens, 128_000);
    assert.equal(first.reservedTokens, 16_384 + 8192);
    assert.equal(first.effectiveMaxTokens, 103_424);
    assert.equal(first.softLimitTokens, 82_739);
    assert.equal(first.targetTokens, 64_000);
    assert.equal(first.workingSetTokens, 32_000);
    assert.equal(config.maxOutputTokens, null);
    assert.equal(config.maxRunInputTokens, null);
    const next = planContextBudget(config, { required: 40_000, evidence: 32_000 }, first);
    assert.ok(next.targetTokens > first.targetTokens && next.targetTokens < first.effectiveMaxTokens);
  }
});

test('automatic input follows manual window changes and a restored default replaces stale frame limits', () => {
  const config = configSchema.parse({ model: 'custom-flash', modelContextTokens: 256_000 });
  const previous = planContextBudget(config, { required: 110_000, evidence: 0 });
  assert.equal(previous.modelWindowSource, 'configured');
  assert.equal(previous.effectiveMaxTokens, 231_424);
  assert.equal(previous.softLimitTokens, 185_139);
  assert.equal(budgetBounds({ ...config, maxContextTokens: 96_000 }).effectiveMaxTokens, 96_000);
  const restored = presentContextBudget({ ...config, modelContextTokens: null }, { ...emptyFrame(), budget: previous });
  assert.equal(restored.budget.modelWindowSource, 'default');
  assert.equal(restored.budget.targetTokens, 103_424);
  assert.equal(restored.budget.softLimitTokens, 82_739);
  assert.equal(restored.inputTokens, 110_000);
  assert.equal(previous.modelWindowTokens, 256_000);
  assert.throws(() => configSchema.parse({ maxOutputTokens: 120_000 }));
  assert.equal(budgetBounds(configSchema.parse({ modelContextTokens: 2_000_000 })).effectiveMaxTokens, 1_975_424);
});

test('compression follows usable input, not the adaptive target, and updates prepared frames', () => {
  const config = configSchema.parse({ modelContextTokens: 124_576, minContextTokens: 16_000 });
  const initial = planContextBudget(config, { required: 1500, evidence: 0 });
  assert.equal(config.maxOutputTokens, null);
  assert.equal(initial.effectiveMaxTokens, 100_000);
  assert.equal(initial.targetTokens, 16_000);
  assert.equal(initial.softLimitTokens, 80_000);
  assert.equal(toolPreviewTokens(config), 25_000);
  const frame = { ...emptyFrame(), budget: initial };
  assert.equal(presentContextBudget({ ...config, compressionThreshold: '55%' }, frame).budget.softLimitTokens, 55_000);
  assert.equal(presentContextBudget({ ...config, compressionThreshold: 120_000 }, frame).budget.softLimitTokens, 100_000);
  const disabled = presentContextBudget({ ...config, autoCompact: false }, frame).budget;
  assert.equal(disabled.autoCompact, false);
  assert.equal(disabled.softLimitTokens, 100_000);
  assert.equal(frame.budget.softLimitTokens, 80_000);
  assert.equal(parseCompressionThreshold(' 80% '), '80%');
  assert.equal(parseCompressionThreshold('128k'), 128_000);
  for (const value of ['0%', '101%', '66.6%', '-1', '999', '11m']) assert.throws(() => parseCompressionThreshold(value));
});

test('workspace settings retire old tool knobs and generated limits but retain custom context choices', () => {
  const old = { maxToolRounds: 500, repeatedFailureLimit: 3, inlineToolTokens: 1400, toolHistoryTokens: 4000,
    phaseCheckpointTokens: 12000, workingSetTokens: 6000, minContextTokens: 16000, softContextTokens: 24000,
    maxOutputTokens: 4096, maxRunInputTokens: 5_000_000 };
  const restored = configSchema.parse(workspaceSettings(old));
  assert.equal(restored.maxToolRounds, null);
  assert.equal(restored.maxRunInputTokens, null);
  assert.equal(restored.maxOutputTokens, null);
  assert.equal(restored.minContextTokens, 64_000);
  assert.equal(restored.workingSetTokens, 32_000);
  assert.equal(restored.compressionThreshold, '80%');
  assert.deepEqual(workspaceSettings({ ...old, maxOutputTokens: 16000, maxRunInputTokens: 20_000_000, phaseCheckpointTokens: 72000 }),
    { maxOutputTokens: 16000, maxRunInputTokens: 20_000_000, compressionThreshold: 72000 });
  assert.deepEqual(workspaceSettings({ maxOutputTokens: 4096, phaseCheckpointTokens: 12000 }), { maxOutputTokens: 4096, compressionThreshold: 12000 });
});

test('adaptive targets grow inside the user range and only shrink at a phase boundary', () => {
  const config = configSchema.parse({ modelContextTokens: 1_050_000, minContextTokens: 16000, maxContextTokens: 1000000 });
  const small = planContextBudget(config, { required: 5000, evidence: 1000 });
  assert.equal(small.targetTokens, 16000);
  const large = planContextBudget(config, { required: 70000, evidence: 80000 }, small);
  assert.ok(large.targetTokens > small.targetTokens && large.targetTokens < 1000000);
  const held = planContextBudget(config, { required: 5000, evidence: 0 }, large);
  assert.ok(held.targetTokens >= Math.floor(large.targetTokens * 0.9) && held.targetTokens <= large.targetTokens);
  const compact = planContextBudget(config, { required: 5000, evidence: 0 }, large, true);
  assert.equal(compact.targetTokens, 16000);
  const nearLimit = planContextBudget(config, { required: 850000, evidence: 100000 }, compact);
  assert.equal(nearLimit.targetTokens, 1000000);
});

test('user input ceiling, declared model window and output reservations are distinct limits', () => {
  const config = configSchema.parse({ minContextTokens: 16000, maxContextTokens: 1000000, modelContextTokens: 32768, maxOutputTokens: 4096, contextReserveTokens: 8192 });
  const bounds = budgetBounds(config);
  assert.equal(bounds.effectiveMaxTokens, 20480);
  assert.equal(bounds.userMaxTokens, 1000000);
  assert.equal(bounds.modelWindowSource, 'configured');
  assert.equal(planContextBudget(config, { required: 30000, evidence: 0 }).targetTokens, 20480);
  assert.equal(budgetBounds(configSchema.parse({ modelContextTokens: 16_000 })).effectiveMaxTokens, 5856);
  assert.throws(() => configSchema.parse({ minContextTokens: 32000, maxContextTokens: 16000 }));
  assert.throws(() => configSchema.parse({ modelContextTokens: 8000 }));
});

test('token shorthand and fixed-mode legacy configurations remain usable', () => {
  assert.equal(parseTokenAmount('16K'), 16000); assert.equal(parseTokenAmount('1m'), 1000000); assert.equal(parseTokenAmount('0.5M'), 500000);
  assert.throws(() => parseTokenAmount('-1m')); assert.throws(() => parseTokenAmount('Infinity'));
  const legacy = configSchema.parse({ contextBudgetMode: 'fixed', softContextTokens: 1000, maxContextTokens: 2000 });
  assert.equal(legacy.minContextTokens, 1000);
  assert.equal(planContextBudget(legacy, { required: 1500, evidence: 0 }).targetTokens, 1000);
});

test('a context beyond the old 48k cap is preserved, cached, and shrinks after an explicit correction', async t => {
  const f = fixture([reply('已收到资料')], { model: 'gpt-6.1-sol', minContextTokens: 16000, maxContextTokens: 1000000 }); t.after(() => f.close());
  const original = 'record '.repeat(60000) + 'Do not change the public API.';
  await f.harness.run(original);
  const first = f.store.metrics(f.session.id)[0]!;
  assert.ok(first.estimatedInputTokens > 48000);
  assert.ok(first.contextBreakdown!.budget!.targetTokens >= first.estimatedInputTokens);
  assert.equal(f.session.instructions[0]!.text, original);
  assert.equal(f.provider.requests[0]!.items.filter(i => i.kind === 'user' && i.text === original).length, 1);
  assert.ok(!f.provider.requests[0]!.snapshot.includes(original), 'the initial request must not duplicate the user document');
  assert.ok(f.session.state.focus.length < original.length / 10, 'a task label must not duplicate the full document');
  const snapshot = f.session.frame.snapshot;
  let fullEncodes = 0;
  const count = f.harness.tokens.count.bind(f.harness.tokens);
  f.harness.tokens.count = value => { if (value === snapshot) fullEncodes++; return count(value); };
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  f.harness.context.prepare(f.session, f.harness.tools.definitions());
  assert.equal(fullEncodes, 0, 'unchanged large snapshots must reuse their token count');
  const oldTarget = f.session.frame.budget!.targetTokens;
  f.harness.replaceInstruction(f.session.instructions[0]!.id, 'The document review is complete. Keep the API constraint and work on the next small task.');
  f.harness.checkpoint('new phase');
  assert.ok(f.session.frame.budget!.targetTokens < oldTarget);
  assert.ok(f.store.historyItems(f.session.id).some(item => item.kind === 'user' && item.text === original));
});

test('budget updates persist and apply to existing harness objects without rewriting history', async t => {
  const f = fixture([reply('done')]); t.after(() => f.close());
  const controller = new AgentController(f.store, f.config, () => f.provider, f.session.id);
  const harness = controller.harness();
  await harness.run('keep my original instruction');
  const snapshot = harness.session.frame.snapshot;
  controller.budget(32000, 256000);
  assert.equal(harness.config.maxContextTokens, 256000);
  assert.equal(harness.context.prepare(harness.session, harness.tools.definitions()).breakdown.hardLimit, 103_424);
  controller.updateSettings({ modelContextTokens: 320_000 });
  assert.equal(harness.context.prepare(harness.session, harness.tools.definitions()).breakdown.hardLimit, 256000);
  assert.equal(harness.session.frame.snapshot, snapshot);
  assert.equal(controller.budgetInfo().minTokens, 32000);
  await controller.close();
});

const legacyMetric: Metrics = { sessionId: 'legacy', epoch: 2, reported: true, estimatedInputTokens: 19462, inputTokens: 16113, outputTokens: 1000, cachedTokens: 0, cacheWriteTokens: 0, fullHistoryEstimate: 20000, durationMs: 1000, firstTokenMs: 50 };
const emptyFrame = (): Frame => ({ epoch: 2, snapshot: '{}', items: [], checkpointRequested: false, checkpointReason: '', seenInvalidations: [] });

test('legacy session footer labels historical usage without inventing a 16k ceiling', () => {
  const config = configSchema.parse({ model: 'gpt-6.1-sol' });
  const frame = emptyFrame(); const before = JSON.stringify(frame);
  const status = presentContextBudget(config, frame, legacyMetric);
  assert.equal(status.inputSource, 'previous'); assert.equal(status.inputTokens, 16113); assert.equal(status.estimated, false);
  const label = budgetLabel(status, 100);
  assert.match(label, /上次输入 16\.1k/); assert.match(label, /上限 103\.4k/);
  assert.ok(!label.includes('/ 16k')); assert.ok(!label.includes('目标'));
  assert.equal(JSON.stringify(frame), before, 'rendering must not change or migrate conversation state');
  assert.match(budgetLabel(presentContextBudget(config, frame, { ...legacyMetric, reported: false }), 100), /上次输入约 19\.5k/);
});

test('a new phase displays its own prepared estimate instead of the last phase metric', () => {
  const config = configSchema.parse({ model: 'gpt-6.1-sol' });
  const frame = { ...emptyFrame(), epoch: 3, budget: planContextBudget(config, { required: 5000, evidence: 1000 }) };
  const status = presentContextBudget(config, frame, legacyMetric);
  assert.equal(status.inputTokens, 6000); assert.equal(status.inputSource, 'prepared'); assert.equal(status.budget, frame.budget);
  const label = budgetLabel(status, 100);
  assert.match(label, /目标 64k/); assert.match(label, /上限 103\.4k/); assert.ok(!label.includes('19.5k'));
  assert.match(budgetLabel(status, 12), /103\.4k/);
});
