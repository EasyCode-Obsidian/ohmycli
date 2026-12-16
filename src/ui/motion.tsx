import { tr } from '../i18n.js';
import React, { createContext, useEffect, useRef, useState } from 'react';
import { Text } from 'ink';
import type { ActivityState } from '../controller.js';
import { palette } from './colors.js';
import { toolSummary } from './view.js';

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
export const TerminalMotion = createContext(false);

/** Interpolate finite UI transitions without leaving an idle animation timer running. */
export function useTween(target: number, animated: boolean, duration = 180, initial = target): number {
  const [value, setValue] = useState(initial);
  const current = useRef(initial);
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    if (!animated) { current.current = target; setValue(target); return; }
    const start = performance.now();
    const timer = setInterval(() => {
      const progress = Math.min(1, (performance.now() - start) / duration);
      current.current = progress === 1 ? target : from + (target - from) * (1 - Math.pow(1 - progress, 3));
      setValue(current.current);
      if (progress === 1) clearInterval(timer);
    }, 32);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [target, animated, duration]);
  return animated ? value : target;
}
export function motionEnabled(configured: boolean, nativeWindowsTerminal = false): boolean {
  return configured && !['1', 'true'].includes(process.env.OHMYCLI_REDUCED_MOTION ?? '') && (process.env.TERM !== 'dumb' || nativeWindowsTerminal) && process.env.INK_SCREEN_READER !== 'true';
}
export function spinnerFrame(elapsed: number, enabled = true): string {
  return enabled ? SPINNER_FRAMES[Math.floor(Math.max(0, elapsed) / 90) % SPINNER_FRAMES.length]! : '•';
}
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Only this small leaf rerenders on ticks. Animation never reloads history or calls a model. */
export function ActivityIndicator({ state, animated, queued = 0, background = false }: { state?: ActivityState | undefined; animated: boolean; queued?: number; background?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const active = state && ['thinking', 'streaming', 'tool', 'review'].includes(state.phase);
  useEffect(() => {
    setNow(Date.now());
    if (active) {
      const timer = setInterval(() => setNow(Date.now()), animated ? 90 : 1000);
      timer.unref?.(); return () => clearInterval(timer);
    }
    if (state?.phase === 'done') {
      const timer = setTimeout(() => setNow(Date.now()), Math.max(0, 1600 - (Date.now() - state.startedAt)));
      timer.unref?.(); return () => clearTimeout(timer);
    }
  }, [state?.phase, state?.startedAt, active, animated]);
  if (!state) return null;
  const suffix = queued ? tr('  +{0} 条待处理', queued) : '';
  const elapsed = elapsedLabel((state.endedAt ?? now) - state.runStartedAt);
  if (state.phase === 'done') return now - state.startedAt < 1600 ? <Text color={palette.success}>{tr('✓ 本轮结束  ')}{elapsed}{suffix}</Text> : null;
  if (state.phase === 'interrupted') return <Text color={palette.warning}>{tr('已中断  ')}<Text color={palette.muted}>{elapsed}{suffix}</Text></Text>;
  if (state.phase === 'error') return <Text color={palette.error}>{tr('请求未完成  ')}<Text color={palette.muted}>{elapsed}{suffix}</Text></Text>;
  const label = state.phase === 'review' ? tr('目标验收') : state.phase === 'thinking' ? tr('思考中') : state.phase === 'streaming' ? tr('回复中') : toolSummary(state.toolName ?? 'tool', state.arguments ?? '{}');
  const activity = state.phase === 'streaming' ? palette.assistantTitle : state.phase === 'tool' ? palette.info : palette.accent;
  const detail = state.phase === 'thinking' ? suffix : `  ${elapsed}${suffix}`;
  return <Text color={activity} wrap="truncate-end"><Text bold>{spinnerFrame(now - state.startedAt, animated)}</Text> {background ? tr('后台 ') : ''}{label}<Text color={palette.muted}>{detail}</Text></Text>;
}

export function StreamCursor({ animated }: { animated: boolean }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!animated) return;
    const timer = setInterval(() => setVisible(value => !value), 480);
    timer.unref?.(); return () => clearInterval(timer);
  }, [animated]);
  return <Text color={palette.assistantTitle}>{!animated || visible ? '▏' : ' '}</Text>;
}
