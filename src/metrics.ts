import type { Metrics, Usage } from './types.js';

export function cacheReadRatio(usage: Usage): number | null {
  return usage.reported && usage.inputTokensComplete !== false && usage.cacheReadReported !== false && usage.inputTokens > 0 ? usage.cachedTokens / usage.inputTokens : null;
}

function latestRun(conversation: Metrics[]) {
  const runId = conversation.at(-1)?.runId;
  if (!runId) return null;
  const rows = conversation.filter(metric => metric.runId === runId);
  const work = rows.findLast(metric => !metric.purpose);
  const reported = rows.every(metric => metric.reported);
  const complete = reported && rows.every(metric => metric.inputTokensComplete !== false);
  const input = rows.reduce((sum, metric) => sum + metric.inputTokens, 0);
  const output = rows.reduce((sum, metric) => sum + metric.outputTokens, 0);
  const cached = reported && rows.every(metric => metric.cacheReadReported !== false)
    ? rows.reduce((sum, metric) => sum + metric.cachedTokens, 0) : null;
  const written = rows.every(metric => metric.reported && metric.cacheWriteReported !== false && typeof metric.cacheWriteTokens === 'number')
    ? rows.reduce((sum, metric) => sum + metric.cacheWriteTokens, 0) : null;
  return { runId, requests: rows.length, requestedTools: rows.every(metric => metric.requestedTools !== undefined)
    ? rows.reduce((sum, metric) => sum + metric.requestedTools!, 0) : null,
    estimatedInputTokens: rows.reduce((sum, metric) => sum + metric.estimatedInputTokens, 0),
    totalTokens: complete ? input + output : null, inputTokens: complete ? input : null, outputTokens: reported ? output : null,
    cachedTokens: cached, cacheWriteTokens: written, uncachedInputTokens: !complete || cached === null ? null : input - cached,
    estimatedCost: complete && rows.every(metric => metric.estimatedCost != null) ? rows.reduce((sum, metric) => sum + metric.estimatedCost!, 0) : null,
    ttfsMs: work?.turnSpeed?.ttfsMs ?? null, tps: work?.turnSpeed?.tps ?? null,
    modelMs: rows.reduce((sum, metric) => sum + metric.durationMs, 0), assembly: work?.contextBreakdown?.assembly };
}

/** Measured usage and local estimates stay separate; missing usage is never reported as zero cost. */
export function sessionEfficiency(metrics: Metrics[]) {
  const measured = metrics.filter(m => m.reported);
  const conversation = metrics.filter(m => !m.purpose);
  const sum = (key: 'inputTokens' | 'outputTokens') =>
    measured.length ? measured.reduce((total, m) => total + (m[key] ?? 0), 0) : null;
  const inputTokens = sum('inputTokens');
  const cacheSamples = measured.filter(metric => metric.cacheReadReported !== false);
  const ratioSamples = cacheSamples.filter(metric => metric.inputTokensComplete !== false);
  const cacheInput = ratioSamples.reduce((total, metric) => total + metric.inputTokens, 0);
  const cachedTokens = cacheSamples.length ? cacheSamples.reduce((total, metric) => total + metric.cachedTokens, 0) : null;
  const writes = measured.filter(metric => metric.cacheWriteReported !== false && typeof metric.cacheWriteTokens === 'number');
  const cacheWriteTokens = writes.length ? writes.reduce((total, metric) => total + metric.cacheWriteTokens, 0) : null;
  const ordinaryInputTokens = inputTokens !== null && cachedTokens !== null && cacheWriteTokens !== null && cacheSamples.length === measured.length && writes.length === measured.length
    ? Math.max(0, inputTokens - cachedTokens - cacheWriteTokens) : null;
  const estimatedInput = conversation.reduce((total, m) => total + m.estimatedInputTokens, 0);
  const estimatedHistory = conversation.reduce((total, m) => total + m.fullHistoryEstimate, 0);
  const slice = Math.min(5, Math.floor(conversation.length / 2));
  const mean = (values: number[]) => values.length ? values.reduce((a,b) => a + b, 0) / values.length : null;
  const window = (rows: Metrics[]) => ({ requests: rows.length, meanInputTokens: mean(rows.filter(m => m.reported).map(m => m.inputTokens)),
    meanFirstTokenMs: mean(rows.flatMap(m => m.firstTokenMs === null ? [] : [m.firstTokenMs])), meanModelMs: mean(rows.map(m => m.durationMs)) });
  const usageComplete = metrics.length > 0 && measured.length === metrics.length && measured.every(metric => metric.inputTokensComplete !== false);
  const speeds = new Map<string, NonNullable<Metrics['turnSpeed']>>();
  for (const metric of conversation) if (metric.runId && metric.turnSpeed) speeds.set(metric.runId, metric.turnSpeed);
  const turns = Array.from(speeds, ([runId, speed]) => ({ runId, ...speed }));
  const meanTtfsMs = mean(turns.flatMap(turn => turn.ttfsMs === null ? [] : [turn.ttfsMs]));
  const meanTps = mean(turns.flatMap(turn => turn.tps === null ? [] : [turn.tps]));
  return { requests: metrics.length, reportedRequests: measured.length, usageComplete,
    latestRun: latestRun(metrics.filter(metric => !metric.purpose || metric.purpose === 'review')), turns, meanTtfsMs, meanTps,
    inputTokens, outputTokens: sum('outputTokens'), cachedTokens, cacheWriteTokens, ordinaryInputTokens, cacheWriteReportedRequests: writes.length,
    cacheReportedRequests: cacheSamples.length,
    cacheReadRatio: cacheInput > 0 ? ratioSamples.reduce((total, metric) => total + metric.cachedTokens, 0) / cacheInput : null,
    uncachedInputTokens: inputTokens === null || cachedTokens === null || ratioSamples.length !== measured.length ? null : inputTokens - cachedTokens,
    modelMs: metrics.reduce((total, m) => total + m.durationMs, 0), preparationMs: metrics.reduce((total,m) => total + (m.preparationMs ?? 0), 0),
    estimatedInputTokens: estimatedInput, estimatedFullHistoryTokens: estimatedHistory,
    estimatedInputReductionPercent: estimatedHistory ? Math.round((1 - estimatedInput / estimatedHistory) * 10000) / 100 : null,
    early: window(slice ? conversation.slice(0, slice) : []), late: window(slice ? conversation.slice(-slice) : []),
    note: 'Usage totals include reported requests only. Context estimates and early/late windows cover conversation requests. Full-history savings are local estimates, not billed savings. Early/late windows can contain different work; use paired evaluations for performance claims.' };
}
