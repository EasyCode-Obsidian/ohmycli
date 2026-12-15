import { tr } from './i18n.js';
import { HarnessError } from './types.js';
import type { Config } from './config.js';

export function parseTokenAmount(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(value.trim());
  if (!match) throw new HarnessError('INVALID_TOKEN_AMOUNT', tr('请填写数字、16k 或 1m。'));
  const amount = Number(match[1]) * (match[2]?.toLowerCase() === 'm' ? 1000000 : match[2]?.toLowerCase() === 'k' ? 1000 : 1);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new HarnessError('INVALID_TOKEN_AMOUNT', tr('Token 数必须为正整数。'));
  return amount;
}

export function parseCompressionThreshold(value: string): Config['compressionThreshold'] {
  const text = value.trim();
  if (/^(?:[1-9]\d?|100)%$/.test(text)) return text;
  if (!text.includes('%')) {
    const amount = parseTokenAmount(text);
    if (amount >= 1000 && amount <= 10_000_000) return amount;
  }
  throw new HarnessError('INVALID_THRESHOLD', tr('请输入 1%–100% 的整数百分比或 1k–10m 的 token 数。'));
}
