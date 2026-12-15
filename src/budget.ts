import { tr } from './i18n.js';
import { defaultModelContextTokens, type Config } from './config.js';
import { HarnessError, type ContextBudget, type Frame, type Metrics } from './types.js';

export { parseTokenAmount, parseCompressionThreshold } from './token-settings.js';

export function outputReserve(config: Config): number {
  if (config.maxOutputTokens !== null) return config.maxOutputTokens;
  const available = (config.modelContextTokens ?? defaultModelContextTokens) - config.contextReserveTokens;
  return Math.min(16_384, Math.floor(available / 4), Math.max(0, available - 1000));
}

export function budgetBounds(config: Config): Pick<ContextBudget, 'mode' | 'minTokens' | 'userMaxTokens' | 'modelWindowTokens' | 'modelWindowSource' | 'reservedTokens' | 'effectiveMaxTokens' | 'autoCompact' | 'softLimitTokens'> {
  const modelWindowTokens = config.modelContextTokens ?? defaultModelContextTokens;
  const reservedTokens = outputReserve(config) + config.contextReserveTokens;
  const available = modelWindowTokens - reservedTokens;
  const userMaxTokens = config.maxContextTokens ?? available;
  const effectiveMaxTokens = Math.min(userMaxTokens, available);
  if (effectiveMaxTokens < 1000) throw new HarnessError('CONTEXT_CONFIGURATION', tr('扣除输出和安全预留后，模型窗口过小。请调整 modelContextTokens、maxOutputTokens 或 contextReserveTokens。'));
  const threshold = config.compressionThreshold;
  const trigger = typeof threshold === 'number' ? threshold : Math.floor(effectiveMaxTokens * parseInt(threshold, 10) / 100);
  return { mode: config.contextBudgetMode, minTokens: Math.min(config.minContextTokens, effectiveMaxTokens), userMaxTokens,
    autoCompact: config.autoCompact, softLimitTokens: config.autoCompact ? Math.min(trigger, effectiveMaxTokens) : effectiveMaxTokens,
    modelWindowTokens, modelWindowSource: config.modelContextTokens === null ? 'default' : 'configured', reservedTokens, effectiveMaxTokens };
}

export function toolPreviewTokens(config: Config): number {
  const windowShare = Math.floor(budgetBounds(config).effectiveMaxTokens / 4);
  return Math.min(config.inlineToolTokens, Math.max(256, windowShare));
}

function roundTarget(value: number): number {
  const step = value <= 64000 ? 4000 : value <= 256000 ? 16000 : 64000;
  return Math.ceil(value / step) * step;
}

/** Phase-local growth only; allow shrinking at a deliberate checkpoint. Never pads the prompt. */
export function planContextBudget(config: Config, demand: { required: number; evidence: number; current?: number; unfinished?: number; questions?: number }, previous?: ContextBudget, reset = false): ContextBudget {
  const bounds = budgetBounds(config);
  const demandTokens = Math.max(demand.current ?? 0, demand.required + demand.evidence);
  const complexityReserve = Math.min(8000, (demand.unfinished ?? 0) * 256 + (demand.questions ?? 0) * 512);
  const headroom = Math.max(2048, Math.ceil(demandTokens * 0.25)) + complexityReserve;
  const desired = Math.max(bounds.minTokens, roundTarget(demandTokens + headroom));
  const previousTarget = reset ? 0 : previous?.targetTokens ?? 0;
  let targetTokens: number;
  if (config.contextBudgetMode === 'fixed') {
    targetTokens = Math.min(bounds.effectiveMaxTokens, config.softContextTokens);
  } else {
    const floor = Math.max(desired, Math.floor(previousTarget * 0.9));
    targetTokens = Math.min(bounds.effectiveMaxTokens, Math.max(desired, floor));
  }
  const workingSetTokens = Math.max(0, Math.min(
    config.workingSetTokens, targetTokens - demand.required - 1024,
  ));
  const reason = config.contextBudgetMode === 'fixed' ? 'fixed'
    : demandTokens + headroom >= bounds.effectiveMaxTokens ? 'at_limit'
    : reset && previous && targetTokens < previous.targetTokens ? 'phase_shrink'
    : previous && targetTokens > previous.targetTokens ? 'working_demand_grew' : 'within_working_target';
  return { ...bounds, targetTokens, workingSetTokens, demandTokens, reason };
}

export interface ContextBudgetPresentation {
  budget: ContextBudget;
  inputTokens: number | null;
  inputSource: 'prepared' | 'previous' | 'none';
  estimated: boolean;
}

/** UI reads a prepared frame or a labelled historical metric; it never mixes epochs. */
export function presentContextBudget(config: Config, frame: Pick<Frame, 'budget' | 'epoch'>, lastMetric?: Metrics): ContextBudgetPresentation {
  if (frame.budget) {
    const bounds = budgetBounds(config);
    const existing = frame.budget;
    const unchanged = existing.mode === bounds.mode && existing.minTokens === bounds.minTokens && existing.userMaxTokens === bounds.userMaxTokens
      && existing.effectiveMaxTokens === bounds.effectiveMaxTokens && existing.reservedTokens === bounds.reservedTokens
      && existing.autoCompact === bounds.autoCompact && existing.softLimitTokens === bounds.softLimitTokens
      && (bounds.mode !== 'fixed' || existing.targetTokens === Math.min(config.softContextTokens, bounds.effectiveMaxTokens))
      && existing.workingSetTokens === Math.min(config.workingSetTokens, Math.max(0, existing.targetTokens - 1024))
      && existing.modelWindowTokens === bounds.modelWindowTokens && existing.modelWindowSource === bounds.modelWindowSource;
    const budget = unchanged ? existing : planContextBudget(config, { required: 0, evidence: 0, current: existing.demandTokens }, existing);
    return { budget, inputTokens: existing.demandTokens, inputSource: 'prepared', estimated: true };
  }
  const budget = planContextBudget(config, { required: 0, evidence: 0 });
  if (lastMetric) return { budget, inputTokens: lastMetric.reported ? lastMetric.inputTokens : lastMetric.estimatedInputTokens, inputSource: 'previous', estimated: !lastMetric.reported };
  return { budget, inputTokens: null, inputSource: 'none', estimated: true };
}
