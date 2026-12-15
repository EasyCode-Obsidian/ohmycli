import { tr, localized } from '../i18n.js';
import { providerSchema, switchedProviderDefaults } from '../config.js';
import { modelAddress, parseApiKey, type ModelInterface, type ModelInterfaceInput, type ModelSettings } from '../model-interfaces.js';
import { truncateCells } from './layout.js';
import { choiceLabel, controlRow, protocolOptions, type ChoiceOption } from './settings.js';
import { oneLine, type DisplayLine, type Tone } from './view.js';

export type InterfaceDraft = ModelInterfaceInput & { id: string | null; savedConnection?: Pick<ModelSettings, 'baseURL' | 'provider'> };
export type InterfaceField = keyof ModelInterfaceInput;

export const interfaceFields = localized((): Record<InterfaceField, { label: string; hint: string }> => ({
  name: { label: tr('接口名称'), hint: tr('给这组接口起个名字，留空时使用模型 ID。') },
  provider: { label: tr('接口协议'), hint: tr('选择接口支持的协议。') },
  baseURL: { label: tr('API 地址'), hint: tr('填写对应协议的 HTTP(S) 基础地址。更改地址时请重新填写密钥。') },
  model: { label: tr('模型 ID'), hint: tr('填写此接口支持的模型 ID。') },
  apiKey: { label: 'API Key', hint: tr('可直接粘贴密钥。留空保留当前值。') },
}));
const fields = Object.keys(interfaceFields()) as InterfaceField[];

export function interfaceDraft(entry: ModelInterface | null, fallback: ModelSettings): InterfaceDraft {
  if (!entry) return { id: null, name: '', provider: fallback.provider, baseURL: fallback.baseURL, model: fallback.model };
  return { id: entry.id, name: entry.name, provider: entry.provider, baseURL: entry.baseURL, model: entry.model,
    ...(entry.hasKey ? { savedConnection: { baseURL: entry.baseURL, provider: entry.provider } } : {}) };
}

export function interfaceFieldChange(draft: InterfaceDraft, field: InterfaceField, text: string): Partial<InterfaceDraft> {
  const value = text.trim();
  if (field === 'apiKey') return value ? { apiKey: parseApiKey(value) } : {};
  if (field === 'baseURL') return { baseURL: modelAddress(value) };
  if (field === 'provider') {
    const provider = providerSchema.parse(value);
    const { baseURL } = switchedProviderDefaults(draft.provider, provider);
    return { provider, ...(baseURL ? { baseURL } : {}) };
  }
  return { [field]: value };
}

interface InterfaceRow {
  key: string; label: string; value: string; detail?: string; tone?: Tone; marker?: string;
}

export function interfaceListRows(entries: ModelInterface[], active: string | undefined): InterfaceRow[] {
  return [
    { key: 'default', label: tr('工作区配置'), value: active ? '' : tr('● 使用中'), tone: active ? 'muted' : 'success' },
    ...entries.map((entry): InterfaceRow => ({ key: entry.id, label: oneLine(entry.name),
      value: entry.id === active ? tr('● 使用中') : entry.hasKey ? tr('已存密钥') : tr('未存密钥'),
      tone: entry.id === active ? 'success' : 'muted',
      detail: oneLine(`${choiceLabel(protocolOptions, entry.provider)} · ${entry.model} · ${entry.baseURL}`) })),
  ];
}

export function interfaceFormRows(draft: InterfaceDraft): (InterfaceRow & { key: InterfaceField })[] {
  const saved = draft.savedConnection;
  const sameEndpoint = saved?.baseURL === draft.baseURL && !switchedProviderDefaults(saved.provider, draft.provider).baseURL;
  const keyStatus = draft.apiKey ? tr('待保存') : draft.apiKey === null ? tr('待清除')
    : sameEndpoint ? tr('已保存') : saved ? tr('需重新填写') : tr('未设置');
  return fields.map(field => ({ key: field, label: interfaceFields()[field].label, marker: field === 'provider' ? '▾' : '›',
    value: field === 'apiKey' ? keyStatus : field === 'provider' ? choiceLabel(protocolOptions, draft.provider) : oneLine(draft[field]) || tr('待填写'),
    tone: field !== 'apiKey' ? 'info' : keyStatus === tr('已保存') ? 'success' : keyStatus === tr('需重新填写') ? 'warning' : 'muted' }));
}

export function interfaceMoreOptions(draft: InterfaceDraft): ChoiceOption[] {
  const options: ChoiceOption[] = [];
  if (draft.apiKey || draft.apiKey === undefined && draft.savedConnection) {
    options.push({ value: 'clearKey', label: tr('清除 API Key'), detail: tr('保存后生效') });
  }
  if (draft.id) options.push({ value: 'remove', label: tr('移除接口') });
  return options;
}

export function interfaceLines(rows: InterfaceRow[], width: number, selection: number): DisplayLine[] {
  return rows.flatMap((row, item) => {
    const key = `interface:${row.key}`;
    const selected = item === selection;
    const line = controlRow(row.label, row.value, key, item, selected, width, row.tone, row.marker);
    return row.detail && width >= 17 ? [line, { text: '    ' + truncateCells(row.detail, width - 4), tone: 'muted',
      anchor: { key, offset: 1 }, item, selected }] : [line];
  });
}
