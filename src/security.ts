import stripAnsi from 'strip-ansi';

const apiKeys = new Set<string>();

export function registerApiKey(value: string): void {
  if (value.length >= 8) apiKeys.add(value);
}

export function redactSecrets(text: string): string {
  let result = text;
  for (const value of apiKeys) result = result.replaceAll(value, '[redacted]');
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 8 && /(?:api.?key|token|secret|password)/i.test(name)) result = result.replaceAll(value, '[redacted]');
  }
  return result.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[redacted]');
}

export function redactToolData(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactToolData);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redactSecrets(key), redactToolData(item)]));
  }
  return value;
}

/** Terminal content can contain source code or tool output, never terminal control instructions. */
export function terminalText(text: string): string {
  return stripAnsi(redactSecrets(text)).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').replaceAll('\t', '  ');
}
