import { tr } from '../i18n.js';
import stringWidth from 'string-width';
import type { ContextBudgetPresentation } from '../budget.js';
import { number } from './view.js';
import { truncateCells } from './layout.js';

/** Target is a working goal, never a hard ceiling shown as a misleading denominator. */
export function budgetLabel(status: ContextBudgetPresentation, width: number): string {
  if (status.inputTokens === null || width <= 0) return '';
  const input = `${status.inputSource === 'previous' ? tr('上次输入') : tr('上下文')}${status.estimated ? tr('约 ') : ' '}${number(status.inputTokens)}`;
  const maximum = tr('上限 {0}', number(status.budget.effectiveMaxTokens));
  const choices = status.inputSource === 'prepared'
    ? [tr('{0}  目标 {1}  {2}', input, number(status.budget.targetTokens), maximum), `${input}  ${maximum}`, input, maximum]
    : [`${input}  ${maximum}`, input, maximum];
  return choices.find(label => stringWidth(label) <= width) ?? truncateCells(maximum, width);
}
