import { tr } from './i18n.js';
import { stdin, stdout } from 'node:process';
import { createInterface, emitKeypressEvents, type Key } from 'node:readline';
import { budgetBounds, parseCompressionThreshold, parseTokenAmount } from './budget.js';
import { discoverModels } from './model-discovery.js';
import { configSchema, endpointVariable, providerDefaults, saveWorkspaceSettings, type Config } from './config.js';
import { configuredApiKey, modelAddress, ModelInterfaces, parseApiKey, type ModelInterface, withModelInterface } from './model-interfaces.js';
import { permissionMode, readPermissions, savePermissions, type PermissionMode } from './permissions/policy.js';
import { registerApiKey, terminalText } from './security.js';
import { type ScopePaths } from './scopes.js';
import { HarnessError, providerKinds } from './types.js';
import { auxiliaryModes } from './model-modes.js';
import { truncateCells } from './ui/layout.js';

type Option = { value: string; label: string };
type Prompt = (label: string, initial?: string, options?: Option[], secret?: boolean) => Promise<string>;
const print = (text: string) => stdout.write(terminalText(text) + '\n');
const cancel = () => new HarnessError('SETUP_CANCELLED', tr('已取消配置。'));
const back = Symbol('back');

function interactivePrompt(label: string, initial = '', options: Option[] = [], secret = false): Promise<string> {
  const previous = Boolean(stdin.isRaw);
  let selected = Math.max(0, options.findIndex(option => option.value === initial));
  let value = '';
  const display = () => {
    const prefix = `› ${label}${initial && !options.length && !secret ? ` [${initial}]` : ''}  `;
    const input = secret ? '•'.repeat(value.length) : value || options[selected]?.label || '';
    const width = Math.max(1, (stdout.columns || 80) - 1);
    const line = terminalText(prefix + input);
    stdout.write('\r\x1b[2K' + truncateCells(line, width, value ? 'start' : 'end'));
  };
  return new Promise((resolve, reject) => {
    const stop = () => {
      stdin.off('keypress', press);
      stdin.off('end', closed);
      stdin.setRawMode(previous);
      stdin.pause();
      stdout.write('\n');
    };
    const closed = () => { stop(); reject(cancel()); };
    const press = (text: string, key: Key) => {
      if (key.ctrl && ['c', 'd'].includes(key.name ?? '')) return closed();
      if (key.name === 'escape') { stop(); reject(back); return; }
      if (key.name === 'return' || key.name === 'enter') {
        stop(); resolve(value.trim() || options[selected]?.value || initial); return;
      }
      if (options.length && (key.name === 'down' || key.name === 'up')) {
        selected = (selected + (key.name === 'down' ? 1 : -1) + options.length) % options.length;
        value = '';
      } else if (key.name === 'backspace') value = Array.from(value).slice(0, -1).join('');
      else if (key.ctrl && key.name === 'u') value = '';
      else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) value += text;
      display();
    };
    stdin.setRawMode(true);
    stdin.on('keypress', press);
    stdin.once('end', closed);
    stdin.resume();
    display();
  });
}

async function verify(config: Config, key: string | null): Promise<void> {
  const { createProvider } = await import('./provider.js');
  const provider = createProvider({ ...config, ...auxiliaryModes, stream: false, streamRetries: 0, requestTimeoutMs: Math.min(config.requestTimeoutMs, 30000) }, key);
  const answer = await provider.generate({ system: 'Reply with OK.', snapshot: '{}', items: [{ kind: 'user', text: 'OK?' }], tools: [] });
  if (!answer.text.trim()) throw new HarnessError('SETUP_TEST', tr('模型没有返回正文。'));
  print(tr('✓ 模型连接成功'));
}

async function pickModel(ask: Prompt, current: string, config: Config, key: string | null, interactive: boolean): Promise<string> {
  const initial = current || (interactive ? '/models' : '');
  const input = (await ask(tr('模型 ID（输入 /models 获取列表，或直接手填）'), initial)).trim();
  if (input !== '/models') return input;
  print(tr('正在获取模型列表…'));
  const models = await discoverModels(config, key).catch(() => null);
  if (!models?.length) {
    print(models ? tr('接口没有返回可用模型，请手动输入。') : tr('无法获取模型列表，请检查地址和密钥，或手动输入。'));
    return (await ask(tr('模型 ID'), current)).trim();
  }
  const size = Math.min(12, Math.max(3, (stdout.rows || 24) - 8));
  const pages = Math.ceil(models.length / size);
  let page = Math.max(0, Math.floor(models.indexOf(current) / size));
  for (;;) {
    const choices = models.slice(page * size, (page + 1) * size).map(model => ({ value: model, label: model }));
    if (pages > 1) choices.push({ value: '/next', label: tr('下一页') }, { value: '/prev', label: tr('上一页') });
    choices.push({ value: '/manual', label: tr('手动输入模型 ID') });
    print(choices.map((option, index) => '  ' + (index + 1) + '. ' + option.label).join('\n'));
    const selected = choices.find(option => option.value === current) ?? choices[0]!;
    const answer = (await ask(tr('选择模型（{0}/{1} 页，可直接手填）', page + 1, pages), selected.value, choices)).trim();
    const value = choices.find(option => option.value === answer || option.label === answer)?.value
      ?? (/^\d+$/.test(answer) ? choices[Number(answer) - 1]?.value : answer);
    if (value === '/manual') return (await ask(tr('模型 ID'), current)).trim();
    if (value === '/next' || value === '/prev') page = (page + (value === '/next' ? 1 : -1) + pages) % pages;
    else if (value) return value;
    else print(tr('请选择有效编号或手动输入模型 ID。'));
  }
}

export async function setupWorkspace(paths: ScopePaths, config: Config, interfaces: ModelInterfaces, ask: Prompt, interactive = false): Promise<boolean> {
  const choose = async (label: string, choices: Option[], initial = choices[0]!.value): Promise<string> => {
    print(choices.map((choice, index) => `  ${index + 1}. ${choice.label}`).join('\n'));
    for (;;) {
      const input = (await ask(label, initial, choices)).trim() || initial;
      const option = choices.find(item => item.value === input || item.label === input) ?? choices[Number(input) - 1];
      if (option) return option.value;
      print(tr('请输入选项编号或名称。'));
    }
  };
  const yes = async (label: string, initial = 'n') => /^(y|yes|是)$/i.test((await ask(label + ' (y/n)', initial)) || initial);
  const select = (label: string, values: readonly string[], initial?: string) => choose(label, values.map(value => ({ value, label: value })), initial);
  const permissions = async (): Promise<PermissionMode> => {
    const mode = permissionMode.parse(await choose(tr('权限模式'), [
      { value: 'standard', label: tr('标准 · 修改、命令和自定义工具需要审批') },
      { value: 'readonly', label: tr('只读 · 禁止修改和外部操作') },
      { value: 'full-access', label: tr('完全访问 · 自动批准所有可用工具') },
    ], readPermissions(paths)?.mode ?? 'standard'));
    if (mode === 'full-access' && !await yes(tr('命令将以当前系统用户权限执行，确认免审批？'))) throw cancel();
    return mode;
  };
  print(tr('\nohmycli  /  工作区设置\n{0}\n输入选项编号或上下键选择，Enter 确认，Esc 返回，Ctrl+C 取消。', paths.workspace));
  const entries = interfaces.list();
  let previous: ModelInterface | undefined;
  if (entries.length) {
    const action = await choose(tr('管理工作区'), [
      { value: 'add', label: tr('添加模型提供商') }, { value: 'edit', label: tr('编辑已有提供商') },
      { value: 'switch', label: tr('切换默认提供商') }, { value: 'test', label: tr('测试模型连接（会发起一次请求）') },
      { value: 'permissions', label: tr('调整权限并清除已记住的规则') }, { value: 'reset', label: tr('重新设置（保留历史和原接口）') },
    ]);
    if (action === 'permissions') {
      const mode = await permissions();
      if (await yes(tr('保存权限设置并清除已有规则？'))) savePermissions(paths, mode);
      return false;
    }
    if (['edit', 'switch', 'test'].includes(action)) {
      const id = await choose(tr('选择接口'), entries.map(entry => ({ value: entry.id, label: `${entry.name} · ${entry.model} · ${entry.baseURL}` })), interfaces.active?.id);
      previous = entries.find(entry => entry.id === id)!;
      if (action === 'switch') {
        interfaces.select(id, entry => budgetBounds(withModelInterface(config, entry)));
        print(tr('✓ 已切换至 {0}', previous.name)); return false;
      }
      if (action === 'test') {
        const selected = withModelInterface(config, previous);
        const saved = interfaces.credential(id);
        await verify(selected, saved.apiKey ?? configuredApiKey(selected, paths, saved));
        return false;
      }
    }
  }
  let provider = previous?.provider ?? config.provider;
  let name = previous?.name ?? '';
  let baseURL = previous?.baseURL ?? config.baseURL;
  let model = previous?.model ?? config.model;
  let key: string | null | undefined;
  const connection = () => ({ ...config, ...parameters, provider, baseURL, model, apiKeyEnv: providerDefaults[provider].apiKeyEnv });
  const credential = () => {
    const saved = key === undefined && previous && previous.baseURL === baseURL && previous.provider === provider
      ? interfaces.credential(previous.id) : { apiKey: key ?? null };
    return saved.apiKey ?? configuredApiKey(connection(), paths, saved);
  };
  let parameters: Partial<Config> = {};
  let mode: PermissionMode = 'standard';
  let step = 1;
  while (step <= 5) {
    try {
      if (step === 1) {
        print(tr('\n01 / 05   模型提供商'));
        const protocol = await choose(tr('接口协议'), providerKinds.map((value, index) => ({ value, label: ['OpenAI Responses', 'OpenAI Chat Completions', 'Anthropic Messages', 'Google Gemini'][index]! })), provider);
        if (protocol !== provider) {
          provider = providerKinds.find(value => value === protocol)!;
          baseURL = endpointVariable(provider) || providerDefaults[provider].baseURL; model = ''; key = undefined;
        }
      } else if (step === 2) {
        print(tr('\n02 / 05   接口配置'));
        name = await ask(tr('接口名称（留空用模型名）'), name);
        baseURL = modelAddress(await ask('API Base URL', baseURL));
        const keep = previous?.baseURL === baseURL && previous.provider === provider && previous.hasKey;
        const secret = await ask(keep ? tr('API Key（留空保留，- 清除）') : tr('API Key（本地服务可留空）'), '', [], true);
        key = secret === '-' ? null : !secret && keep ? undefined : parseApiKey(secret);
        if (key) registerApiKey(key);
        model = await pickModel(ask, model, connection(), credential(), interactive);
        if (!model) throw new HarnessError('MODEL_REQUIRED', tr('模型不能为空。'));
      } else if (step === 3) {
        print(tr('\n03 / 05   模型参数'));
        parameters = {};
        if (await yes(tr('当前窗口 {0} · 压缩 {1} · 缓存 {2}，手动调整？', config.modelContextTokens ?? 128000, config.compressionThreshold, config.promptCacheBreakpoints))) {
          parameters.modelContextTokens = parseTokenAmount(await ask(tr('上下文窗口'), String(config.modelContextTokens ?? '128k')));
          parameters.autoCompact = await yes(tr('自动压缩？'), config.autoCompact ? 'y' : 'n');
          if (parameters.autoCompact) parameters.compressionThreshold = parseCompressionThreshold(await ask(tr('压缩阈值'), String(config.compressionThreshold)));
          const cacheMode = config.promptCacheBreakpoints === 'on' ? 'explicit' : config.promptCacheBreakpoints;
          parameters.promptCacheBreakpoints = await select(tr('缓存策略'), ['auto', 'explicit', 'off'], cacheMode) as Config['promptCacheBreakpoints'];
          if (provider === 'claude' && parameters.promptCacheBreakpoints !== 'off') parameters.promptCacheTTL = await select(tr('缓存时长'), ['5m', '1h'], config.promptCacheTTL) as Config['promptCacheTTL'];
          parameters.stream = await yes(tr('流式回复？'), config.stream ? 'y' : 'n');
        }
        budgetBounds(configSchema.parse({ ...config, ...parameters }));
      } else if (step === 4) {
        print(tr('\n04 / 05   权限'));
        mode = await permissions();
        if (mode !== 'readonly') print(tr('联网搜索默认开启：查询词会发送给 Parallel 或 Exa，并可能访问公开来源。可在 /settings 中关闭。'));
      } else {
        print(tr('\n05 / 05   检查并保存\n{0} · {1} · {2}\n{3}\n权限：{4}', name || model, provider, model, baseURL, mode));
        const selected = configSchema.parse(connection());
        if (await yes(tr('测试连接（会发起一次模型请求）？'))) {
          try { await verify(selected, credential()); }
          catch (error) {
            print(tr('连接失败，尚未保存：{0}', error instanceof Error ? error.message : tr('请检查接口与密钥。')));
            if (!await yes(tr('返回修改接口？'), 'y')) throw cancel();
            step = 2;
            continue;
          }
        }
        if (!await yes(tr('保存并激活该接口？'), 'y')) throw cancel();
        try {
          interfaces.save({ name, baseURL, model, provider, ...(key !== undefined ? { apiKey: key } : {}) }, previous?.id ?? null, true);
          saveWorkspaceSettings(paths.project, parameters);
          if (readPermissions(paths)?.mode !== mode) savePermissions(paths, mode);
        } catch (error) {
          const reason = error instanceof HarnessError ? error.message : tr('请检查目录权限、磁盘空间或工作区锁。');
          throw new HarnessError('SETUP_SAVE_FAILED', tr('未能完整保存设置：{0} 可用 ohmycli doctor 核对当前配置。', reason));
        }
        print(tr('✓ 已保存到 {0}，可运行 ohmycli 开始对话。', paths.project));
        return true;
      }
      step++;
    } catch (error) {
      if (error === back && step > 1) { step--; continue; }
      if (step === 5 || !(error instanceof Error) || error instanceof HarnessError && error.code === 'SETUP_CANCELLED') throw error;
      print(tr('请重新输入：{0}', error.message));
    }
  }
  return false;
}

export async function runSetup(paths: ScopePaths, config: Config, interfaces: ModelInterfaces): Promise<boolean> {
  const interactive = stdin.isTTY && stdout.isTTY;
  if (interactive) emitKeypressEvents(stdin);
  const reader = interactive ? undefined : createInterface({ input: stdin, terminal: false });
  const input = reader?.[Symbol.asyncIterator]();
  const ask: Prompt = !input ? interactivePrompt : async (label, initial = '') => {
    print(label);
    const line = await input.next();
    if (line.done) throw cancel();
    return line.value.trim() || initial;
  };
  try {
    const saved = await setupWorkspace(paths, config, interfaces, ask, Boolean(interactive));
    return Boolean(saved && interactive && /^(y|yes|是)$/i.test(await ask(tr('立即进入聊天？ (y/n)'), 'y')));
  } catch (error) {
    if (error === back || error instanceof HarnessError && error.code === 'SETUP_CANCELLED') { print(tr('已退出设置。')); return false; }
    throw error;
  } finally { reader?.close(); }
}
