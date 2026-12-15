import { tr } from './i18n.js';
import { apiEndpoint, providerDefaults, type Config } from './config.js';
import { registerApiKey } from './security.js';
import { HarnessError } from './types.js';

export function providerIdentity(config: Config, interfaceId?: string, url = apiEndpoint(config.baseURL)): string {
  const identity = `${config.provider}:${url.origin}${url.pathname.replace(/\/$/, '')}:${config.model}`;
  return interfaceId ? `${identity}#${interfaceId}` : identity;
}

export function providerConnection(config: Config, apiKey?: string | null, interfaceId?: string) {
  if (!config.model) throw new HarnessError('MODEL_REQUIRED', tr('在「模型接口管理」填写模型 ID，或通过 OHMYCLI_MODEL、--model 指定模型。'));
  const url = apiEndpoint(config.baseURL);
  const key = apiKey === undefined ? process.env[config.apiKeyEnv] : apiKey;
  if (!key && url.hostname === new URL(providerDefaults[config.provider].baseURL).hostname) {
    throw new HarnessError('API_KEY_REQUIRED', interfaceId ? tr('请在「模型接口管理」填写 API Key。') : tr('请设置 {0} 后再发起请求。', config.apiKeyEnv));
  }
  if (key) registerApiKey(key);
  return { url, key, identity: providerIdentity(config, interfaceId, url) };
}
