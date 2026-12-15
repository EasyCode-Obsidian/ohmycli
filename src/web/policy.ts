import { isIP } from 'node:net';
import { redactSecrets } from '../security.js';
import { HarnessError } from '../types.js';

export type WebMode = 'auto' | 'fresh' | 'research';
export const webTools = new Set(['web_search', 'web_open']);
const offline = /(?:不要|禁止|无需|不用|不允许|别|勿|严禁)\s*(?:使用|进行|访问)?\s*(?:联网|上网|搜索引擎|网络|网上搜|外网|互联网|在线搜索|搜网页)|仅限本地|离线回答|\b(?:offline only|stay offline|without (?:the )?(?:internet|web|browsing)|no (?:web|internet|browsing|online search)|(?:do not|don't|never) (?:browse|go online|search (?:the )?(?:web|internet|online)|use (?:the )?(?:web|internet)))\b/i;
const explicit = /https?:\/\/|联网|上网|网上(?:查|搜)|网络(?:查|搜)|全网|官网|官方网站|搜索引擎|在线(?:搜|查)|\b(?:web_search|web_open|look (?:it )?up|browse|official (?:site|website)|(?:search|check|consult) (?:the )?(?:web|internet|online)|(?:web|online) search)\b/i;
const research = /深度(?:调研|研究|调查)|(?:行业|市场|竞品|文献)(?:调研|调查|研究|综述|分析)|调研报告|多来源|交叉验证|\b(?:deep research|in.depth (?:research|report)|market research|literature review|cross.check sources)\b/i;
const recent = /最新|最近发布|实时|现价|今日|今天的|新闻|天气|票价|汇率|行情|(?:现在|当前|目前|查询|对比).{0,20}(?:价格|版本|定价)|\b(?:latest|today['’]s|as of today|current (?:prices?|pricing|release|version|events)|breaking news|weather|exchange rates?|real.time)\b/i;
const local = /工作区|本地|文件夹|当前项目|本项目|这个项目|根据.{0,10}(?:文件|附件|材料)|\b(?:workspace|local (?:file|repo)|this (?:project|repo|directory)|git (?:commit|log|diff)|attached (?:file|document))\b/i;

export function webIntent(text: string): WebMode | 'off' | undefined {
  if (offline.test(text)) return 'off';
  if (!explicit.test(text) && local.test(text)) return undefined;
  if (research.test(text)) return 'research';
  if (recent.test(text)) return 'fresh';
  if (explicit.test(text) || /查一下|帮我(?:搜|查)|搜一下|搜索.{1,60}(?:资料|信息|报道)|给出来源|引用来源|\b(?:cite sources|find sources|fact.check|search for information|look up|research the)\b/i.test(text)) return 'auto';
  return undefined;
}

const privateText = /[\u0000-\u001f\u007f]|-----BEGIN |\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]+|bearer\s+\S+)|(?:password|api[_-]?key|token|secret|cookie|authorization|密码|密钥)\s*[:=]|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:[a-z]:\\|\/(?:Users|home)\/|\.ohmycli[\\/])/i;

export function publicQuery(value: string): string {
  const text = value.trim().replace(/ +/g, ' ');
  if (!text || text.length > 400 || privateText.test(text) || redactSecrets(text) !== text || /:\/\//.test(text)) {
    throw new HarnessError('INVALID_WEB_QUERY', 'Use short public search terms only, not credentials, personal data, paths or URLs. Use web_open for public HTTPS links.');
  }
  return text;
}

const privateHost = /(?:^|\.)(?:localhost|local|internal|localdomain|test|invalid|lan|home|corp|onion|arpa)$/i;
const searchHost = /(?:^|\.)(?:bing\.com|google\.[a-z.]+|duckduckgo\.com|yahoo\.[a-z.]+|search\.brave\.com|baidu\.com|sogou\.com|yandex\.[a-z.]+)$/i;
const sensitiveKey = /(?:^|[_-])(?:key|token|signature|sig|secret|password|auth|session|code|credential|access_token|apikey)(?:$|[_-])/i;

export function publicUrl(input: string): string | null {
  if (input.length > 2048 || /[\s\\]/.test(input)) return null;
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/\.$/, '');
  if (!host.includes('.') || isIP(host) || !/^[a-z0-9.-]+$/.test(host) || privateHost.test(host)) return null;
  url.hostname = host;
  url.hash = '';
  let decoded: string;
  try { decoded = decodeURIComponent(url.href); } catch { return null; }
  if (privateText.test(decoded) || redactSecrets(decoded) !== decoded || redactSecrets(url.href) !== url.href) return null;
  if (searchHost.test(host) && (/^\/(?:search|s|html|lite|images|news|url)(?:\/|$)/i.test(decodeURIComponent(url.pathname)) || url.searchParams.has('q'))) return null;
  for (const name of [...url.searchParams.keys()]) {
    if (sensitiveKey.test(name)) return null;
    if (/^(?:utm_.*|gclid|fbclid|msclkid|googsrc)$/i.test(name)) url.searchParams.delete(name);
  }
  return url.href;
}
