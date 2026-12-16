import { tr, localized } from '../i18n.js';
import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { budgetBounds, outputReserve, parseCompressionThreshold, parseTokenAmount } from '../budget.js';
import { defaultAssistantName, defaultModelContextTokens, defaultUserName, type Config } from '../config.js';
import type { EditableSettings } from '../controller.js';
import { activeModes, claudeEffort, nativePersistent } from '../model-modes.js';
import { scopeLabels, storageScopes } from '../scopes.js';
import { terminalText } from '../security.js';
import { Action } from './chrome.js';
import { palette, terminalColors as colors } from './colors.js';
import { CursorCell, NativeCaret } from './composer.js';
import { editInput, type EditorKey, type EditorState } from './editor.js';
import { editorIndexAt, layoutEditor, moveVisualCursor, truncateCells } from './layout.js';
import { MouseRegion } from './use-mouse.js';
import { lines, oneLine, type DisplayLine, type Tone } from './view.js';

type SettingKey = keyof EditableSettings;
type SwitchKey = { [K in SettingKey]: EditableSettings[K] extends boolean ? K : never }[SettingKey];
type ChoiceKey = 'storageScope' | 'provider' | 'contextBudgetMode' | 'contextAssembly' | 'chatTokenLimit' | 'promptCacheScope' | 'promptCacheBreakpoints'
  | 'promptCacheTTL' | 'permissionMode' | 'streamRetries' | 'reasoningEffort' | 'speedMode' | 'persistentReasoning' | 'language';
type ChoiceSetting = { kind: 'choice'; key: ChoiceKey; choices: readonly ChoiceOption[] };
type ValueSetting = {
  label: string;
  hint: string;
} & ({ kind: 'text'; key: 'model' | 'baseURL' | 'uiAssistantName' | 'uiUserName' }
  | ChoiceSetting
  | { kind: 'integer'; key: 'uiMaxWidth' | 'uiScrollLines' | 'uiChatWidth' | 'uiExpandedWidth' | 'uiProseWidth' | 'uiEditorRows'; unit?: string }
  | { kind: 'threshold'; key: 'compressionThreshold' }
  | { kind: 'seconds'; key: 'backgroundTimeoutMs' | 'requestTimeoutMs' }
  | { kind: 'tokens'; key: 'minContextTokens' | 'maxContextTokens' | 'maxOutputTokens' | 'maxRunInputTokens' | 'modelContextTokens'
      | 'softContextTokens' | 'contextReserveTokens' | 'workingSetTokens' }
  | { kind: 'environment'; key: 'apiKeyEnv' });
type Setting = { key: SwitchKey; label: string; kind: 'switch' } | ValueSetting |
  { key: 'interfaces' | 'scope' | 'skills' | 'instructionPacks' | 'mcp' | 'clearApprovals'; label: string; kind: 'navigate' };
export interface FieldEdit {
  kind: 'text'; label: string; hint: string; value: EditorState; error: string;
  secret?: boolean; maskAfter?: string; multiline?: boolean; confirmLabel?: string; save: (text: string) => void;
}
export interface ChoiceOption {
  value: string | null;
  label: string;
  detail?: string;
}
export interface ChoiceEdit {
  kind: 'choice'; label: string; hint?: string; location?: string; options: readonly ChoiceOption[]; current: number; index: number; error: string;
  save: (value: string | null) => ChoiceEdit | FieldEdit | void;
}
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const protocolOptions = [
  { value: 'responses', label: 'Responses API', detail: '/responses' },
  { value: 'chat', label: 'Chat Completions', detail: '/chat/completions' },
  { value: 'claude', label: 'Claude Messages', detail: '/messages' },
  { value: 'gemini', label: 'Gemini GenerateContent', detail: ':generateContent' },
] as const;

export const modelSettingsGroup = 1;
export const scopeOptions = localized(() => storageScopes.map(value => ({ value, label: scopeLabels()[value] })));

function permissionSetting(label: string): ValueSetting {
  return { key: 'permissionMode', label, kind: 'choice', hint: tr('切换后清空已记住的授权规则。'), choices: [
    { value: 'standard', label: tr('标准审批'), detail: tr('写文件、运行命令、调用自定义工具前询问') },
    { value: 'readonly', label: tr('只读'), detail: tr('禁止文件变更、命令和外部工具') },
    { value: 'full-access', label: tr('完全访问'), detail: tr('不再询问，仅用于可信工作区') },
  ] };
}

const groups = localized((): { label: string; settings: Setting[] }[] => [
  { label: tr('界面'), settings: [
    { key: 'uiAnimations', label: tr('界面动效'), kind: 'switch' },
    { key: 'uiMouse', label: tr('鼠标操作'), kind: 'switch' },
    { key: 'uiCompactMessages', label: tr('紧凑对话'), kind: 'switch' },
    { key: 'uiScrollLines', label: tr('滚轮步长'), kind: 'integer', unit: tr('行'), hint: tr('每次滚动 1–20 行。') },
    { key: 'uiMaxWidth', label: tr('界面宽度上限'), kind: 'integer', unit: tr('列'), hint: tr('24–1000 列，留空即可随窗口宽度调整。') },
    { key: 'uiAssistantName', label: tr('助手名称'), kind: 'text', hint: tr('用于助手消息标题，留空恢复为「助手」。') },
    { key: 'uiUserName', label: tr('用户名称'), kind: 'text', hint: tr('显示在你发出的消息上，留空恢复为「你」。') },
    { key: 'language', label: tr('界面语言'), kind: 'choice', hint: tr('设置界面语言，不影响对话内容。'), choices: [
      { value: 'auto', label: tr('跟随系统') }, { value: 'zh', label: tr('简体中文') }, { value: 'en', label: 'English' },
    ] },
  ] },
  { label: tr('模型与请求'), settings: [
    { key: 'interfaces', label: tr('模型接口管理'), kind: 'navigate' },
    { key: 'provider', label: tr('接口协议'), kind: 'choice', choices: protocolOptions, hint: tr('选择接口支持的协议。') },
    { key: 'model', label: tr('模型'), kind: 'text', hint: tr('填写接口支持的模型 ID。') },
    { key: 'baseURL', label: tr('API 地址'), kind: 'text', hint: tr('填写对应协议的 HTTP(S) 基础地址。') },
    { key: 'apiKeyEnv', label: tr('密钥变量名'), kind: 'environment', hint: tr('填写环境变量名，例如 OPENAI_API_KEY。') },
    { key: 'stream', label: tr('流式输出'), kind: 'switch' },
    { key: 'speedMode', label: tr('推理速度'), kind: 'choice', hint: tr('加速可能额外收费，需要模型和账号支持。实际档位见会话用量。'), choices: [
      { value: 'auto', label: tr('服务端默认') },
      { value: 'fast', label: 'Fast', detail: tr('优先加速') },
      { value: 'ultrafast', label: 'Ultrafast', detail: tr('需单独开通') },
    ] },
    { key: 'persistentReasoning', label: tr('持久推理'), kind: 'choice', hint: tr('CLI 自动验收和续跑，最长 24 小时。需保持终端开启，可能增加费用。原生模式仅限 Responses，取代推理强度。'), choices: [
      { value: 'false', label: tr('关闭') }, { value: 'true', label: tr('CLI 自动续跑') }, { value: 'native', label: tr('GPT 原生') },
    ] },
    { key: 'claudeAdaptiveThinking', label: tr('Claude 自适应思考'), kind: 'switch' },
    { key: 'reasoningEffort', label: tr('推理强度'), kind: 'choice', hint: tr('填写服务端支持的推理强度。'), choices: [
      { value: '', label: tr('服务端默认') },
      { value: 'none', label: tr('无'), detail: 'none' },
      { value: 'minimal', label: tr('最低'), detail: 'minimal' },
      { value: 'low', label: tr('低'), detail: 'low' },
      { value: 'medium', label: tr('中'), detail: 'medium' },
      { value: 'high', label: tr('高'), detail: 'high' },
      { value: 'xhigh', label: tr('很高'), detail: 'xhigh' },
      { value: 'max', label: tr('最高'), detail: 'max' },
      { value: null, label: tr('自定义…') },
    ] },
    { key: 'requestTimeoutMs', label: tr('请求超时'), kind: 'seconds', hint: tr('单位为秒，最少 1 秒。') },
    { key: 'streamRetries', label: tr('流式重试次数'), kind: 'choice', hint: tr('仅在响应还未显示时重试。'), choices: [
      { value: '0', label: tr('关闭重试') }, { value: '1', label: tr('1 次') }, { value: '2', label: tr('2 次') }, { value: '3', label: tr('3 次') },
    ] },
    { key: 'maxOutputTokens', label: tr('单次输出上限'), kind: 'tokens', hint: tr('留空跟随服务端；Claude 原生接口自动填值。手动指定如 32k，含推理消耗。') },
    { key: 'chatStreamUsage', label: tr('Chat 流式用量'), kind: 'switch' },
    { key: 'chatTokenLimit', label: tr('Chat 输出字段'), kind: 'choice', hint: tr('选择网关支持的输出上限字段。'), choices: [
      { value: 'max_tokens', label: 'max_tokens' }, { value: 'max_completion_tokens', label: 'max_completion_tokens' },
    ] },
  ] },
  { label: tr('权限'), settings: [
    permissionSetting(tr('权限模式')),
    { key: 'clearApprovals', label: tr('清除已记住的授权'), kind: 'navigate' },
  ] },
  { label: tr('缓存'), settings: [
    { key: 'promptCacheKey', label: tr('OpenAI 缓存键'), kind: 'switch' },
    { key: 'promptCacheScope', label: tr('OpenAI 缓存范围'), kind: 'choice', hint: tr('决定提示词缓存键的复用范围。'), choices: [
      { value: 'workspace', label: tr('按工作区') }, { value: 'session', label: tr('按会话') },
    ] },
    { key: 'promptCacheBreakpoints', label: tr('显式缓存边界'), kind: 'choice', hint: tr('OpenAI 中转可按接口能力手动开启。Gemini 由服务端管理缓存。'), choices: [
      { value: 'auto', label: tr('自动') }, { value: 'explicit', label: tr('显式开启') }, { value: 'off', label: tr('关闭') },
    ] },
    { key: 'promptCacheTTL', label: tr('Claude 缓存时长'), kind: 'choice', hint: tr('若接口不支持长时缓存，将尝试默认时长。'), choices: [
      { value: '5m', label: tr('5 分钟') }, { value: '1h', label: tr('1 小时'), detail: tr('写入价格可能不同') },
    ] },
  ] },
  { label: tr('上下文'), settings: [
    { key: 'contextAssembly', label: tr('上下文组装'), kind: 'choice', hint: tr('自动发现需要启用「预读相关文件」。两种模式均可按需调用工具。'), choices: [
      { value: 'hybrid', label: tr('混合'), detail: tr('按任务选择对话、文档、表格或代码材料') },
      { value: 'classic', label: tr('原版'), detail: tr('保留原有预读，不扩展符号图') },
    ] },
    { key: 'modelContextTokens', label: tr('模型窗口'), kind: 'tokens', hint: tr('输入和输出的总容量。所有模型默认 128k，可填 64k、256k 或 1m，留空恢复默认。') },
    { key: 'maxContextTokens', label: tr('单次输入上限'), kind: 'tokens', hint: tr('留空自动扣除输出和安全预留。可填更小的上限，如 96k。箭头右侧为生效值。') },
    { key: 'autoCompact', label: tr('自动压缩'), kind: 'switch' },
    { key: 'compressionThreshold', label: tr('压缩阈值'), kind: 'threshold', hint: tr('输入有效上限的百分比（如 80%）或固定值（如 80k）。在安全边界压缩，留空恢复 80%。') },
    { key: 'workingSetTokens', label: tr('压缩后材料回填'), kind: 'tokens', hint: tr('压缩后按相关性恢复的材料上限，如 32k。不限制原始指令和固定记忆。') },
    { key: 'contextReserveTokens', label: tr('安全预留'), kind: 'tokens', hint: tr('在输出空间之外，为分词估算误差预留的 token 数，如 0、8k。') },
    { key: 'contextBudgetMode', label: tr('工作目标策略'), kind: 'choice', hint: tr('工作目标影响材料组装，不是压缩阈值。'), choices: [
      { value: 'adaptive', label: tr('自适应'), detail: tr('随任务增长') }, { value: 'fixed', label: tr('固定'), detail: tr('按指定目标组装') },
    ] },
    { key: 'minContextTokens', label: tr('起始工作目标'), kind: 'tokens', hint: tr('自适应起点，默认 64k。不会为了达到目标而填充上下文。') },
    { key: 'softContextTokens', label: tr('固定工作目标'), kind: 'tokens', hint: tr('固定模式的组装目标，默认 64k，以实际输入上限为准。') },
    { key: 'maxRunInputTokens', label: tr('任务累计输入上限'), kind: 'tokens', hint: tr('留空不限制。填入如 10m 时，累计本次任务所有请求的输入。') },
  ] },
  { label: tr('工具与执行'), settings: [
    permissionSetting(tr('操作权限')),
    { key: 'strictTools', label: tr('严格工具参数'), kind: 'switch' },
    { key: 'lazyTools', label: tr('工具按需加载'), kind: 'switch' },
    { key: 'preloadFiles', label: tr('预读相关文件'), kind: 'switch' },
    { key: 'webSearch', label: tr('联网搜索（Parallel / Exa）'), kind: 'switch' },
  ] },
  { label: tr('后台任务'), settings: [
    { key: 'backgroundTimeoutMs', label: tr('默认任务超时'), kind: 'seconds', hint: tr('单位为秒，范围 0.1–86400。新启动的后台任务使用此值。') },
  ] },
  { label: tr('存储与扩展'), settings: [
    { key: 'scope', label: tr('切换当前会话库'), kind: 'navigate' },
    { key: 'storageScope', label: tr('项目默认会话库'), kind: 'choice', choices: scopeOptions(), hint: tr('保存到项目配置，下次启动使用。') },
    { key: 'skills', label: tr('Skill 管理'), kind: 'navigate' },
    { key: 'instructionPacks', label: tr('指令包管理'), kind: 'navigate' },
    { key: 'mcp', label: tr('MCP 管理'), kind: 'navigate' },
  ] },
  { label: tr('对话布局'), settings: [
    { key: 'uiChatWidth', label: tr('聊天与输入宽度'), kind: 'integer', unit: tr('列'), hint: tr('侧栏展开时最多占用 24–1000 列。') },
    { key: 'uiExpandedWidth', label: tr('隐藏侧栏后宽度'), kind: 'integer', unit: tr('列'), hint: tr('侧栏隐藏时最多占用 24–1000 列。') },
    { key: 'uiProseWidth', label: tr('正文行宽'), kind: 'integer', unit: tr('列'), hint: tr('普通段落占用 20–1000 列，表格和代码可用整行。') },
    { key: 'uiEditorRows', label: tr('输入框最大高度'), kind: 'integer', unit: tr('行'), hint: tr('1–40 行，最多占用窗口高度的四分之一。') },
    { key: 'uiSidebarHidden', label: tr('默认隐藏侧栏'), kind: 'switch' },
    { key: 'uiRememberSidebar', label: tr('记住侧栏状态'), kind: 'switch' },
  ] },
]);

const legacyKey = new Set<SettingKey>(['provider', 'model', 'baseURL', 'apiKeyEnv']);
export function settingGroups(interfaceName: string | undefined, config: EditableSettings) {
  const native = nativePersistent(config);
  return groups().map(group => ({ ...group, settings: group.settings.filter(setting => {
    if (setting.kind === 'navigate') return setting.key !== 'clearApprovals' || config.permissionMode === 'standard';
    if (setting.key === 'webSearch') return config.permissionMode !== 'readonly';
    if (setting.key === 'speedMode') return config.provider !== 'gemini';
    if (setting.key === 'claudeAdaptiveThinking') return config.provider === 'claude';
    if (setting.key === 'reasoningEffort') return config.provider !== 'gemini' && !native;
    if (setting.key === 'requestTimeoutMs' || setting.key === 'streamRetries') return !native;
    if (interfaceName && legacyKey.has(setting.key)) return false;
    if (setting.key === 'promptCacheKey' || setting.key === 'promptCacheScope') return config.provider === 'chat' || config.provider === 'responses';
    if (setting.key === 'chatStreamUsage') return config.provider === 'chat';
    if (setting.key === 'promptCacheTTL') return config.provider === 'claude' && config.promptCacheBreakpoints !== 'off';
    if (setting.key === 'chatTokenLimit') return config.provider === 'chat' && config.maxOutputTokens !== null;
    if (setting.key === 'compressionThreshold') return config.autoCompact;
    if (setting.key === 'minContextTokens') return config.contextBudgetMode === 'adaptive';
    if (setting.key === 'softContextTokens') return config.contextBudgetMode === 'fixed';
    return true;
  }).map(setting => {
    if (setting.kind !== 'choice') return setting;
    if (setting.key === 'persistentReasoning' && config.provider !== 'responses') return { ...setting, choices: setting.choices.filter(choice => choice.value !== 'native') };
    if (setting.key === 'speedMode' && config.provider !== 'responses') return { ...setting, choices: setting.choices.filter(choice => choice.value !== 'ultrafast') };
    if (setting.key === 'reasoningEffort' && config.provider === 'claude') return { ...setting, choices: setting.choices.filter(choice => choice.value === '' || choice.value && claudeEffort(choice.value)) };
    return setting;
  }) }));
}

function fieldWidth(width: number): number { return Math.min(62, width); }

function fieldText(edit: FieldEdit, text = edit.value.text): string {
  if (edit.secret) return text.replace(/[^\n]/g, '•');
  const boundary = edit.maskAfter ? text.indexOf(edit.maskAfter) : -1;
  return boundary < 0 ? terminalText(text) : terminalText(text.slice(0, boundary + 1)) + '•'.repeat(text.length - boundary - 1);
}

export function editField(edit: FieldEdit, text: string, key: EditorKey, width: number, height: number): FieldEdit {
  if (edit.multiline && (key.upArrow || key.downArrow)) {
    const displayed = fieldText(edit);
    if (edit.secret || displayed === edit.value.text) {
      const size = fieldWidth(width);
      const inner = size - (size >= 22 && height >= 6 ? 2 : 0) - (size >= 12 ? 2 : 0);
      return { ...edit, value: { ...edit.value, cursor: moveVisualCursor(displayed, edit.value.cursor, inner, key.upArrow ? -1 : 1) } };
    }
  }
  const value = editInput(edit.value, edit.multiline ? text : text.replace(/[\r\n\t]+/g, ' '), key);
  return { ...edit, value, error: value.text === edit.value.text ? edit.error : '' };
}

export function settingInput(setting: ValueSetting, config: EditableSettings): string {
  const value = config[setting.key];
  if (setting.key === 'speedMode') return activeModes(config).speedMode;
  if (setting.key === 'persistentReasoning' && nativePersistent(config)) return 'native';
  if (setting.kind === 'choice' && setting.key === 'reasoningEffort' && config.provider === 'claude' && !setting.choices.some(choice => choice.value === value)) return '';
  if (setting.key === 'uiAssistantName' && value === defaultAssistantName || setting.key === 'uiUserName' && value === defaultUserName) return '';
  if (setting.key === 'promptCacheBreakpoints' && value === 'on') return 'explicit';
  if (value == null) return '';
  return setting.kind === 'seconds' ? String(Number(value) / 1000) : String(value);
}

export function settingChanges(setting: ValueSetting, input: string): Partial<EditableSettings> {
  const value = input.trim();
  switch (setting.kind) {
    case 'text':
      if (setting.key === 'uiAssistantName') return { uiAssistantName: value || defaultAssistantName };
      if (setting.key === 'uiUserName') return { uiUserName: value || defaultUserName };
      if (!value) throw new Error(tr('请输入值。'));
      return { [setting.key]: value };
    case 'environment':
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(tr('请输入环境变量名，例如 OPENAI_API_KEY。'));
      return { apiKeyEnv: value };
    case 'choice':
      if (setting.key === 'persistentReasoning') return { persistentReasoning: value !== 'false', persistentBackend: value === 'native' ? 'native' : 'cli' };
      return setting.key === 'streamRetries' ? { streamRetries: Number(value) } : { [setting.key]: value };
    case 'threshold':
      return { compressionThreshold: parseCompressionThreshold(value || '80%') };
    case 'seconds': {
      const milliseconds = Math.round(Number(value) * 1000);
      if (!/^\d+(?:\.\d{1,3})?$/.test(value) || !Number.isSafeInteger(milliseconds)) throw new Error(tr('请输入秒数，最多三位小数。'));
      return { [setting.key]: milliseconds };
    }
    case 'tokens':
      if (!value && ['modelContextTokens', 'maxContextTokens', 'maxOutputTokens', 'maxRunInputTokens'].includes(setting.key)) return { [setting.key]: null };
      if (setting.key === 'contextReserveTokens' && value === '0') return { contextReserveTokens: 0 };
      return { [setting.key]: parseTokenAmount(value) };
    case 'integer': {
      if (setting.key === 'uiMaxWidth' && !value) return { uiMaxWidth: null };
      const integer = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(integer)) throw new Error(tr('请输入整数。'));
      return { [setting.key]: integer };
    }
  }
}

function settingDisplay(setting: Setting, config: Config, interfaceName: string | undefined, scopeLabel: string): string {
  if (setting.kind === 'navigate') return setting.key === 'interfaces' ? interfaceName ? oneLine(interfaceName) : tr('工作区配置')
    : setting.key === 'scope' ? scopeLabel : '';
  const value = config[setting.key];
  if (setting.key === 'uiAssistantName' && value === defaultAssistantName) return tr('助手');
  if (setting.key === 'uiUserName' && value === defaultUserName) return tr('你');
  if (setting.kind === 'switch') return value ? tr('● 开启') : tr('○ 关闭');
  if (setting.kind === 'choice') return choiceLabel(setting.choices, settingInput(setting, config));
  if (setting.kind === 'threshold') {
    const actual = budgetBounds(config).softLimitTokens;
    const formatted = actual.toLocaleString('en-US');
    return typeof value === 'string' ? `${value} · ${formatted}` : value === actual ? formatted : `${Number(value).toLocaleString('en-US')} → ${formatted}`;
  }
  if (setting.key === 'maxRunInputTokens' && value === null) return tr('不限');
  if (setting.key === 'maxOutputTokens' && value === null) return config.provider === 'claude' ? tr('自动 · {0}', outputReserve(config).toLocaleString('en-US')) : tr('跟随服务端');
  if (setting.key === 'modelContextTokens' && value === null) return tr('默认 · {0}', defaultModelContextTokens.toLocaleString('en-US'));
  if (setting.key === 'maxContextTokens' || setting.key === 'minContextTokens' || setting.key === 'softContextTokens') {
    const ceiling = budgetBounds(config).effectiveMaxTokens;
    if (value === null) return tr('自动 · {0}', ceiling.toLocaleString('en-US'));
    if (typeof value === 'number' && value > ceiling) return `${value.toLocaleString('en-US')} → ${ceiling.toLocaleString('en-US')}`;
  }
  if (value === null) return setting.key === 'uiMaxWidth' ? tr('随窗口') : tr('自动');
  if (setting.kind === 'seconds') return tr('{0} 秒', settingInput(setting, config));
  if (setting.kind === 'integer' && setting.unit) return `${value} ${setting.unit}`;
  if (typeof value === 'number') return value.toLocaleString('en-US');
  return value ? oneLine(String(value)) : tr('待设置');
}

export function choiceLabel(options: readonly ChoiceOption[], value: string): string {
  return options.find(option => option.value === value)?.label ?? oneLine(value);
}

export function controlRow(label: string, display: string, key: string, item: number, selected: boolean, width: number,
  valueTone: Tone = 'info', marker = ''): DisplayLine {
  const prefix = width >= 8 ? (selected ? '▏ ' : '  ') : '';
  const suffix = marker && width >= 24 ? `  ${marker}` : '';
  const available = width - stringWidth(prefix + suffix);
  const reserve = Math.min(stringWidth(display), 6, Math.max(0, Math.floor((available - 2) / 2)));
  const title = truncateCells(label, available - (reserve ? reserve + 2 : 0));
  const space = available - stringWidth(title);
  const value = truncateCells(display, space - 2);
  const gap = value || suffix ? ' '.repeat(space - stringWidth(value)) : '';
  return { text: prefix + title + gap + value + suffix, tone: 'normal', item, selected, anchor: { key, offset: 0 },
    spans: [{ text: prefix, tone: 'accent' }, { text: title, bold: selected },
      { text: gap }, { text: value, tone: valueTone }, { text: suffix, tone: selected ? 'accent' : 'muted' }] };
}

export function settingsLines(config: Config, items: Setting[], interfaceName: string | undefined,
  width: number, selection: number, scopeLabel = ''): DisplayLine[] {
  const rows = items.map((setting, item) => {
    const tone = setting.kind === 'switch' ? config[setting.key] ? 'success' : 'muted'
      : setting.key === 'permissionMode' && config.permissionMode === 'full-access' ? 'warning'
      : setting.key === 'uiUserName' ? 'userTitle' : setting.key === 'uiAssistantName' ? 'assistantTitle' : 'info';
    return controlRow(setting.label, settingDisplay(setting, config, interfaceName, scopeLabel), `setting:${setting.key}`, item,
      item === selection, width, tone, setting.kind === 'switch' ? ' ' : setting.kind === 'choice' ? '▾' : '›');
  });
  const permission = items.find(setting => setting.key === 'permissionMode');
  if (permission?.kind === 'choice') {
    const description = permission.choices.find(option => option.value === config.permissionMode)?.detail;
    if (description) rows.push(...lines(tr('当前工作区：{0}', description), width, 'muted', 'permission:mode'));
  }
  return rows;
}

const navigationSize = localized(() => {
  const categoryWidths = groups().map(group => stringWidth(group.label) + 2);
  const categoryWidth = categoryWidths.reduce((total, cells) => total + cells, 0);
  const split = Math.ceil(categoryWidths.length / 2);
  const splitCategoryWidth = Math.max(...[categoryWidths.slice(0, split), categoryWidths.slice(split)]
    .map(row => row.reduce((total, cells) => total + cells, 0)));
  return { categoryWidths, categoryWidth, splitCategoryWidth, split };
});

export function settingsNavigationRows(width: number, height: number): number {
  if (height < 2) return 0;
  const { categoryWidth, splitCategoryWidth } = navigationSize();
  return width >= splitCategoryWidth && width < categoryWidth && height >= 4 ? 2 : 1;
}

export function SettingsNavigation({ width, rows, active, onSelect, onBrowse }: {
  width: number; rows: number; active: number; onSelect: (index: number) => void; onBrowse: () => void;
}) {
  if (!rows) return null;
  const { categoryWidth, categoryWidths, split } = navigationSize();
  if (rows === 1 && width < categoryWidth) return <Action label={`${groups()[active]!.label} ▾`}
    width={Math.min(width, categoryWidths[active]! + 2)} ariaLabel={tr('选择设置分类')} selected onPress={onBrowse} />;
  const row = (start: number, end: number) => <Box height={1} width={width} flexShrink={0} overflow="hidden">
    {groups().slice(start, end).map(({ label }, offset) => {
      const index = start + offset;
      return <Action key={label} label={label} width={categoryWidths[index]!} selected={index === active}
        {...(index === active ? { backgroundColor: colors.selected } : {})} onPress={() => onSelect(index)} />;
    })}
  </Box>;
  return <Box flexDirection="column" flexShrink={0}>
    {rows === 1 ? row(0, groups().length) : <>{row(0, split)}{row(split, groups().length)}</>}
  </Box>;
}

export interface PreferenceAction {
  label: string; short?: string; onPress: () => void; primary?: boolean; leading?: boolean; disabled?: boolean;
}

export function PreferenceToolbar({ actions, width, selection }: { actions: PreferenceAction[]; width: number; selection: number }) {
  const compact = actions.reduce((total, action) => total + stringWidth(action.label) + 2, 0) > width;
  const labels = actions.map(action => compact ? action.short ?? action.label : action.label);
  const sizes = labels.map(label => stringWidth(label) + 2);
  const scale = Math.min(1, width / sizes.reduce((total, cells) => total + cells, 0));
  return <Box width={width} height={1} justifyContent="flex-end" flexShrink={0} overflow="hidden">
    {actions.map(({ label, onPress, primary, leading, disabled }, index) => <React.Fragment key={label}>
      <Action label={labels[index]!} ariaLabel={label} width={Math.max(1, Math.floor(sizes[index]! * scale))}
        primary={primary ?? false} disabled={disabled ?? false} selected={index === selection}
        {...(primary || index === selection ? { backgroundColor: colors.selected } : {})} onPress={onPress} />
      {leading && <Box flexGrow={1} />}
    </React.Fragment>)}
  </Box>;
}

export function ChoiceDialog({ edit, width, height, onSelect, onCancel }: {
  edit: ChoiceEdit; width: number; height: number; onSelect: (index: number) => void; onCancel: () => void;
}) {
  if (!height) return null;
  const dialogWidth = Math.min(54, width);
  const framed = dialogWidth >= 22 && height >= 6;
  const border = Number(framed);
  const padding = dialogWidth >= 12 ? 1 : 0;
  const inner = dialogWidth - 2 * (border + padding);
  const available = height - 2 * border;
  const showTitle = available >= 2;
  const location = edit.error ? undefined : edit.location;
  const message = edit.error || location || (available > edit.options.length + Number(showTitle) ? edit.hint : undefined);
  const showMessage = available >= 3 && Boolean(message);
  const showKeys = inner >= 25 && available >= edit.options.length + Number(showTitle) + Number(showMessage) + 1;
  const optionRows = Math.min(edit.options.length, available - Number(showTitle) - Number(showMessage) - Number(showKeys));
  const rows = optionRows + 2 * border + Number(showTitle) + Number(showMessage) + Number(showKeys);
  const start = Math.max(0, Math.min(edit.index - Math.floor(optionRows / 2), edit.options.length - optionRows));
  const cancelWidth = inner >= 16 ? stringWidth(tr('取消')) + 2 : inner >= 5 ? 3 : 0;
  return <Box position="absolute" top={Math.floor((height - rows) / 2)} left={Math.floor((width - dialogWidth) / 2)}
    width={dialogWidth} height={rows} flexDirection="column" overflow="hidden" paddingX={padding}
    borderStyle={framed ? 'round' : undefined} borderColor={edit.error ? palette.error : palette.accent}>
    {showTitle && <Box width={inner} height={1} justifyContent="space-between" flexShrink={0} overflow="hidden">
      <Text color={palette.heading} bold wrap="truncate-end">{truncateCells(edit.label, inner - cancelWidth)}</Text>
      {cancelWidth > 0 && <Action label={cancelWidth > 3 ? tr('取消') : '×'} ariaLabel={tr('取消选择')} width={cancelWidth} onPress={onCancel} />}
    </Box>}
    {showMessage && <Text color={edit.error ? palette.error : palette.muted} wrap="truncate-end">
      {truncateCells(message ?? '', inner, location ? 'start' : 'end')}
    </Text>}
    {edit.options.slice(start, start + optionRows).map((option, offset) => {
      const index = start + offset;
      const current = index === edit.current;
      const selected = index === edit.index;
      const check = current ? '✓' : '';
      const detail = [option.detail, check].filter(Boolean).join('  ');
      const suffix = stringWidth(option.label) + stringWidth(detail) + 6 <= inner ? detail : inner >= 10 ? check : '';
      return <Action key={index} label={option.label} ariaLabel={current ? tr('{0}，当前选项', option.label) : option.label}
        width={inner} selected={selected} align="left" indicator={inner >= 8} suffix={suffix}
        {...(selected ? { backgroundColor: colors.selected } : {})} onPress={() => onSelect(index)} />;
    })}
    {showKeys && <Text color={palette.muted} wrap="truncate-end">{tr('↑↓ 移动  Enter 确认')}</Text>}
  </Box>;
}

export function SettingsDialog({ edit, width, height, x, y, native, animated, onLocate, onSave, onCancel, onNewLine }: {
  edit: FieldEdit; width: number; height: number; x: number; y: number; native: boolean; animated: boolean;
  onLocate: (cursor: number) => void; onSave: () => void; onCancel: () => void; onNewLine?: () => void;
}) {
  if (!height) return null;
  const dialogWidth = fieldWidth(width);
  const framed = dialogWidth >= 22 && height >= 6;
  const border = Number(framed);
  const padding = dialogWidth >= 12 ? 1 : 0;
  const inner = dialogWidth - 2 * (border + padding);
  const available = height - 2 * border;
  const showTitle = available >= 2;
  const showActions = available >= 3 && inner >= 2;
  const saveLabel = edit.confirmLabel ?? tr('保存');
  const cancelWidth = stringWidth(tr('取消')) + 2;
  const saveWidth = stringWidth(saveLabel) + 2;
  const newlineWidth = stringWidth(tr('换行')) + 2;
  const fullLabels = inner >= cancelWidth + saveWidth;
  const smallWidth = inner >= 6 ? 3 : 1;
  const messageRows = Math.min(edit.multiline ? 1 : 2, available - 1 - Number(showTitle) - Number(showActions));
  const message = messageRows ? lines(edit.error || edit.hint, inner).slice(0, messageRows) : [];
  const chromeRows = Number(showTitle) + Number(showActions) + message.length;
  const inputRows = edit.multiline ? Math.max(1, Math.min(12, available - chromeRows)) : 1;
  const rows = 2 * border + inputRows + chromeRows;
  const left = Math.floor((width - dialogWidth) / 2);
  const top = Math.floor((height - rows) / 2);
  const text = fieldText(edit);
  const directOffsets = text.length === edit.value.text.length;
  const cursor = directOffsets ? edit.value.cursor : fieldText(edit, edit.value.text.slice(0, edit.value.cursor)).length;
  const editor = layoutEditor(text, cursor, inner, inputRows);
  return <Box position="absolute" top={top} left={left} width={dialogWidth} height={rows} flexDirection="column" overflow="hidden"
    borderStyle={framed ? 'round' : undefined} borderColor={edit.error ? palette.error : palette.accent}
    paddingX={padding}>
    <NativeCaret x={x + left + border + padding + Math.min(inner - 1, editor.cursorColumn)} y={y + top + border + Number(showTitle) + editor.cursorRow}
      active={native} blink={animated} />
    {showTitle && <Text color={palette.heading} bold wrap="truncate-end">{truncateCells(edit.label, inner)}</Text>}
    <MouseRegion width={inner} height={inputRows} flexDirection="column" flexShrink={0} overflow="hidden" backgroundColor={colors.selected}
      aria-role="textbox" aria-label={edit.label} onPress={({ x: column, y: row }) => {
        const line = editor.rows[row];
        onLocate(directOffsets && line ? editorIndexAt(line, column) : edit.value.text.length);
      }}>
      {editor.rows.map((line, row) => {
        if (native || row !== editor.cursorRow) return <Text key={row} color={colors.foreground} wrap="truncate-end">{line.text || ' '}</Text>;
        const before = line.text.slice(0, editor.cursorOffset);
        const remainder = line.text.slice(editor.cursorOffset);
        const character = graphemes.segment(remainder).containing(0)?.segment ?? '';
        return <Text key={row} color={colors.foreground} wrap="truncate-end">{before}
          <CursorCell character={character} blink={animated} position={cursor} />{remainder.slice(character.length)}
        </Text>;
      })}
    </MouseRegion>
    {message.map((row, index) => <Text key={index} color={edit.error ? palette.error : palette.muted} wrap="truncate-end">{row.text}</Text>)}
    {showActions && <Box width={inner} height={1} flexShrink={0} justifyContent="flex-end">
      {onNewLine && inner >= cancelWidth + saveWidth + newlineWidth + 1 && <><Action label={tr('换行')} width={newlineWidth} onPress={onNewLine} /><Box flexGrow={1} /></>}
      <Action label={fullLabels ? tr('取消') : '×'} ariaLabel={tr('取消编辑')} width={fullLabels ? cancelWidth : smallWidth} onPress={onCancel} />
      <Action label={fullLabels ? saveLabel : '✓'} ariaLabel={edit.confirmLabel ?? tr('保存设置')} width={fullLabels ? saveWidth : smallWidth}
        primary backgroundColor={colors.selected} onPress={onSave} />
    </Box>}
  </Box>;
}
