import type { Config } from './config.js';
import { tr } from './i18n.js';
import { HarnessError, type ContextRequest, type InferenceMode, type JsonObject, type ProviderKind, type ReasoningDeadline } from './types.js';

type Modes = Pick<Config, 'speedMode' | 'persistentReasoning' | 'persistentBackend' | 'claudeAdaptiveThinking'>;
export const auxiliaryModes = { speedMode: 'auto', persistentReasoning: false, persistentBackend: 'cli', claudeAdaptiveThinking: false, reasoningEffort: '' } as const;
export const persistentWindowMs = 24 * 60 * 60 * 1000;

export function nativePersistent(config: Pick<Config, 'provider' | 'persistentReasoning' | 'persistentBackend'>): boolean {
  return config.provider === 'responses' && config.persistentReasoning && config.persistentBackend === 'native';
}

export function claudeEffort(value: string | undefined) {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max' ? value : undefined;
}

export function activeModes(config: Modes & { provider: ProviderKind }): Modes {
  const { provider, speedMode } = config;
  return {
    speedMode: provider === 'gemini' || speedMode === 'ultrafast' && provider !== 'responses' ? 'auto' : speedMode,
    persistentReasoning: config.persistentReasoning,
    persistentBackend: provider === 'responses' ? config.persistentBackend : 'cli',
    claudeAdaptiveThinking: provider === 'claude' && config.claudeAdaptiveThinking,
  };
}

export function validateModes(provider: ProviderKind, changes: Partial<Modes> & Pick<Config, 'reasoningEffort'>): void {
  const active = activeModes({ ...auxiliaryModes, ...changes, provider });
  if (changes.reasoningEffort && (provider === 'gemini' || provider === 'claude' && !claudeEffort(changes.reasoningEffort))) {
    throw new HarnessError('UNSUPPORTED_MODE', tr('选择模型支持的推理强度。'));
  }
  if (changes.speedMode && changes.speedMode !== active.speedMode || changes.persistentBackend === 'native' && provider !== 'responses'
    || changes.claudeAdaptiveThinking && !active.claudeAdaptiveThinking) {
    throw new HarnessError('UNSUPPORTED_MODE', tr('当前协议 {0} 不支持所选模式。Fast 支持 GPT 和 Claude，Ultrafast 与原生持久推理仅支持 Responses，自适应思考仅支持 Claude。', provider));
  }
}

export function modeCommand(config: Config, command: string, value: string): { changes?: Partial<Modes>; notice: string } {
  const { speedMode, persistentReasoning } = activeModes(config);
  if (command === '/speed') {
    const usage = tr('用法：/speed auto|fast|ultrafast，加速可能额外收费。');
    if (!value) return { notice: speedMode + ' · ' + usage };
    if (value !== 'auto' && value !== 'fast' && value !== 'ultrafast') throw new HarnessError('INVALID_MODE', usage);
    validateModes(config.provider, { speedMode: value });
    return { changes: { speedMode: value }, notice: tr('推理速度：{0}', value) };
  }
  const usage = tr('用法：/persistent on|off|native。on 由 CLI 验收并续跑，native 仅限 Responses。可能增加费用。');
  if (!value) return { notice: (nativePersistent(config) ? 'native' : persistentReasoning ? 'on' : 'off') + ' · ' + usage };
  if (value !== 'on' && value !== 'off' && value !== 'native') throw new HarnessError('INVALID_MODE', usage);
  const changes: Partial<Modes> = { persistentReasoning: value !== 'off', persistentBackend: value === 'native' ? 'native' : 'cli' };
  validateModes(config.provider, changes);
  return { changes, notice: tr('持久推理：{0}', value) };
}

export function deadlineItem(items: JsonObject[]): ReasoningDeadline | undefined {
  return items.findLast((item): item is ReasoningDeadline => item.type === 'reasoning_deadline' && typeof item.id === 'string'
    && (item.reason === 'activated' || item.reason === 'turn_start' || item.reason === 'updated')
    && typeof item.deadline === 'string' && Number.isFinite(Date.parse(item.deadline)));
}

export function turnDeadline(frame: Pick<ContextRequest, 'items' | 'reasoningDeadline'>): ReasoningDeadline | undefined {
  for (let index = frame.items.length - 1; index >= 0; index--) {
    const item = frame.items[index]!;
    if (item.kind !== 'assistant') continue;
    if (!item.reply.calls.length || item.reply.inference?.deadline === undefined) return undefined;
    const deadline = deadlineItem(item.reply.replay);
    if (deadline) return deadline;
  }
  return frame.reasoningDeadline;
}

export function deadlineExceeded(): HarnessError {
  return new HarnessError('REASONING_DEADLINE', tr('本轮持久推理已到期。请新建会话或关闭持久推理后继续。'));
}

export function remainingReasoningMs(deadline?: string): number {
  if (deadline === undefined) return persistentWindowMs;
  const remaining = Date.parse(deadline) - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) throw deadlineExceeded();
  return Math.min(persistentWindowMs, remaining);
}

export function speedReport(speed: Modes['speedMode'], served?: string | null): InferenceMode {
  return speed === 'auto' ? {} : { speed, served: served && /^[a-z_]{1,24}$/.test(served) ? served : null };
}

export function inferenceLabel(mode: InferenceMode): string {
  const parts: string[] = [];
  if (mode.speed) parts.push(mode.speed + ' → ' + (mode.served || tr('未确认')));
  if (mode.deadline !== undefined) parts.push(tr('持久推理截止：{0}', mode.deadline ?? tr('未确认')));
  return parts.join(' · ');
}
