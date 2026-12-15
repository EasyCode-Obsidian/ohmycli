import { apiEndpoint, type Config } from './config.js';

export async function discoverModels(config: Pick<Config, 'baseURL' | 'provider' | 'requestTimeoutMs'>, key: string | null): Promise<string[]> {
  const endpoint = apiEndpoint(config.baseURL);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/models';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (config.provider === 'claude') {
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
  } else if (config.provider === 'gemini') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) headers.Authorization = 'Bearer ' + key;
  const signal = AbortSignal.timeout(Math.min(config.requestTimeoutMs, 8000));
  const models = new Set<string>();
  const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512
    && !/[\s\p{Cc}\p{Cf}]/u.test(value) && value !== key && !(key && key.length >= 8 && value.includes(key));
  for (let page = 0; page < 10; page++) {
    const response = await fetch(endpoint, { headers, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('HTTP ' + response.status);
    }
    const body = await response.json();
    const entries = body?.data ?? body?.models;
    if (!Array.isArray(entries)) break;
    for (const entry of entries) {
      const name = config.provider === 'gemini' && typeof entry?.name === 'string' ? entry.name.replace(/^models\//, '') : undefined;
      const model = entry?.id ?? name;
      if (valid(model)) models.add(model);
    }
    const parameter = config.provider === 'claude' ? 'after_id' : 'pageToken';
    const cursor = config.provider === 'claude' && body.has_more === true ? body.last_id : config.provider === 'gemini' ? body.nextPageToken : null;
    if (!valid(cursor) || endpoint.searchParams.get(parameter) === cursor) break;
    endpoint.searchParams.set(parameter, cursor);
  }
  return [...models];
}
