#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';
import { adjustInputCeiling, apiEndpoint, configSchema, endpointVariable, loadConfig, providerDefaults, providerSchema, saveWorkspaceSettings, switchedProviderDefaults, workspaceSettings, type Config } from './config.js';
import { permissionMode, savePermissions } from './permissions/policy.js';
import { textQuestions, emptyAnswer } from './interaction.js';
import { textApprover } from './permissions/approvals.js';
import { ModelInterfaces, configuredApiKey, withModelInterface, type ModelSettings } from './model-interfaces.js';
import { activeModes, inferenceLabel, modeCommand, nativePersistent, validateModes } from './model-modes.js';
import { goalReport, haltGoal, parseGoal, resumable, type GoalRun } from './goals.js';
import { Store } from './store.js';
import type { BackgroundTasks } from './background.js';
import { acquireWorkspaceLock } from './lock.js';
import { HarnessError, type BackgroundJob } from './types.js';
import { VERSION } from './version.js';
import { locale, setLanguage, tr } from './i18n.js';
import { buildPrompt } from './prompts.js';
import { redactSecrets, terminalText } from './security.js';
import { budgetBounds, parseCompressionThreshold, parseTokenAmount, planContextBudget, presentContextBudget } from './budget.js';
import { sessionEfficiency } from './metrics.js';
import { speedLabel } from './ui/speed.js';
import type { DisplayLine } from './ui/display.js';
import { parseScope, scopeLabels, scopePaths, stateDirectory } from './scopes.js';
import type { Extensions } from './extensions.js';

const help = () => `ohmycli ${VERSION} — ${tr('持久记忆与按需组装的工作上下文')}

${tr('用法：')}
  ohmycli                                      ${tr('打开终端界面')}
  ohmycli setup [-C path]                      ${tr('设置工作区提供商和权限')}
  ohmycli start [--session id]                  ${tr('打开终端界面（别名：tui）')}
  ohmycli init [--workspace path]               ${tr('初始化工作区配置和存储')}
  ohmycli resume [id|--last]                    ${tr('在终端界面中继续已保存的会话')}
  ohmycli exec "task" [--session id] [--model name]  ${tr('在界面外执行任务（别名：run）')}
  ohmycli chat [--session id] [--provider responses|chat|claude|gemini] [--model name]
  ohmycli continue --session id
  ohmycli goal "task" [--session id]           ${tr('持续推进目标，按验收结果自动续跑')}
  ohmycli goal status|pause|resume|stop --session id
  ohmycli sessions
  ohmycli jobs [job-id] [--session id]
  ohmycli inspect --session id
  ohmycli stats --session id
  ohmycli addon list|commands|info|install|trust|enable|disable|set|update|remove|doctor
  ohmycli addon create|dev|validate|build|pack
  ohmycli tools
  ohmycli doctor
  ohmycli prompt
  ohmycli config [set key value]
  ohmycli budget [minimum maximum]  ${tr('（示例：budget 64k 96k）')}
  ohmycli config set modelContextTokens 256k  ${tr('（null 恢复到 128k）')}
  ohmycli config set compressionThreshold 80%  ${tr('（或 80k）')}
  ohmycli archive|restore|export --session id
  ohmycli scope

${tr('选项：')}
  -C, --workspace path  ${tr('工作区根目录（默认当前目录）')}
  --lang auto|zh|en     ${tr('界面语言（默认跟随系统）')}
  --scope project|user  ${tr('会话存储位置或配置范围')}
  --provider name       ${tr('responses、chat、claude 或 gemini')}
  --model name          ${tr('接口支持的模型（或 OHMYCLI_MODEL）')}
  --base-url url        ${tr('所选协议的基础地址')}
  --permission-mode mode  ${tr('standard（默认）、readonly、full-access')}
  --no-stream           ${tr('关闭流式输出')}
  --speed auto|fast|ultrafast  ${tr('推理速度（加速可能额外收费）')}
  --fast, --ultrafast   ${tr('对应 --speed fast 或 --speed ultrafast')}
  --persistent, --no-persistent  ${tr('CLI 持久推理（最长 24 小时）')}
  --native-persistent   ${tr('GPT 原生持久推理（仅 Responses）')}
  --effort level        ${tr('选择模型支持的推理强度。')}
  --all                 ${tr('包含已归档会话')}
  -V, --version         ${tr('显示版本号')}
  -h, --help            ${tr('显示帮助')}

${tr('聊天命令：')}
  /help /state /context /metrics /stats /instructions /continue /exit
  /speed [auto|fast|ultrafast]    /persistent [on|off|native]
  /goal <task>    /goal status|pause|resume|stop
  /jobs [job-id]             ${tr('列出后台任务或查看其输出')}
  /stop <job-id>             ${tr('停止后台任务')}
  /scope                     ${tr('查看会话存储位置')}
  /checkpoint [reason]       ${tr('手动开启新阶段')}
  /replace <id> <new text>   ${tr('替换用户原始指令')}

${tr('在终端界面按 Ctrl+T 或输入 /settings 打开设置。')}
${tr('在「设置 → 存储与扩展」管理技能包、指令包和 MCP。')}
${tr('使用 /models 管理模型接口与密钥。')}
${tr('标准模式下，写入、命令和自定义外部工具需要审批。无交互终端时拒绝未经授权的操作。')}
${tr('联网搜索默认开启：查询词会发送给 Parallel 或 Exa，并可能访问公开来源。可在 /settings 中关闭。')}
${tr('配置：.ohmycli/config.json。接口：.ohmycli/model-interfaces.json。')}
${tr('查看本地会话和用量统计无需密钥。')}
`;

async function main(): Promise<void> {
  const parsed = parseArgs({ allowPositionals: true, options: {
    workspace: { type: 'string', short: 'C' }, scope: { type: 'string' }, session: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
    'base-url': { type: 'string' }, 'no-stream': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    'permission-mode': { type: 'string' }, lang: { type: 'string' },
    speed: { type: 'string' }, fast: { type: 'boolean' }, ultrafast: { type: 'boolean' }, effort: { type: 'string' },
    persistent: { type: 'boolean' }, 'no-persistent': { type: 'boolean' }, 'native-persistent': { type: 'boolean' },
    all: { type: 'boolean' }, last: { type: 'boolean' }, version: { type: 'boolean', short: 'V' },
  } });
  const requested = parsed.positionals[0] ?? 'tui';
  let command = requested === 'start' ? 'tui' : requested === 'exec' ? 'run' : requested;
  if (parsed.values.version) { stdout.write(VERSION + '\n'); return; }
  const language = parsed.values.lang || process.env.OHMYCLI_LANGUAGE || 'auto';
  if (language !== 'auto' && language !== 'zh' && language !== 'en') throw new HarnessError('INVALID_LANGUAGE', '--lang: auto | zh | en');
  setLanguage(language);
  if (parsed.values.help || command === 'help') {
    try { setLanguage(loadConfig(resolve(parsed.values.workspace ?? process.cwd()), parsed.values.lang ? { language } : {}).language); }
    catch { setLanguage(language); }
    stdout.write(help()); return;
  }
  if (!['setup', 'init', 'tui', 'resume', 'chat', 'run', 'continue', 'sessions', 'jobs', 'inspect', 'stats', 'tools', 'doctor', 'prompt', 'config', 'budget',
    'archive', 'restore', 'export', 'scope', 'addon', 'goal'].includes(command)) throw new HarnessError('UNKNOWN_COMMAND', tr('未知命令：{0}。请使用 --help。', command));
  let sessionId = parsed.values.session;
  const goalCommand = command === 'goal' ? parseGoal(parsed.positionals.slice(1).join(' ')) : undefined;
  if (goalCommand && goalCommand.action !== 'start' && !sessionId) throw new HarnessError('SESSION_REQUIRED', tr('请提供 --session 参数。'));
  if (command === 'resume') {
    const id = parsed.positionals[1];
    if (parsed.positionals.length > 2 || id && sessionId || parsed.values.last && (id || sessionId)) {
      throw new HarnessError('INVALID_COMMAND', tr('用法：ohmycli resume [会话 ID | --last]'));
    }
    sessionId = id ?? sessionId;
  } else if (parsed.values.last) throw new HarnessError('INVALID_COMMAND', tr('--last 用于 ohmycli resume。'));
  const paths = scopePaths(resolve(parsed.values.workspace ?? process.cwd()));
  const root = paths.workspace;
  const explicitScope = parsed.values.scope === undefined ? undefined : parseScope(parsed.values.scope);
  if (command === 'addon') {
    const { addonCLI } = await import('./addon-runtime/cli.js');
    await addonCLI(paths, explicitScope ?? 'project', parsed.positionals.slice(1));
    return;
  }
  if (command === 'setup' && explicitScope === 'user') throw new HarnessError('INVALID_SCOPE', tr('setup 仅保存到当前工作区，使用 -C 指定目录。'));
  const overrides: Record<string, unknown> = {};
  if (parsed.values.lang) overrides.language = parsed.values.lang;
  if (parsed.values.provider) overrides.provider = parsed.values.provider;
  if (parsed.values.model) overrides.model = parsed.values.model;
  if (parsed.values['base-url']) overrides.baseURL = parsed.values['base-url'];
  if (parsed.values['no-stream']) overrides.stream = false;
  const { speed, fast, ultrafast, effort, persistent, 'no-persistent': disablePersistent } = parsed.values;
  const native = parsed.values['native-persistent'];
  if ([speed, fast, ultrafast].filter(value => value !== undefined).length > 1 || [persistent, disablePersistent, native].filter(Boolean).length > 1) {
    throw new HarnessError('INVALID_MODE', tr('请勿同时指定多个速度档位或相反的持久推理选项。'));
  }
  if (speed !== undefined || fast || ultrafast) overrides.speedMode = fast ? 'fast' : ultrafast ? 'ultrafast' : speed;
  if (persistent || disablePersistent || native) {
    overrides.persistentReasoning = !disablePersistent;
    overrides.persistentBackend = native ? 'native' : 'cli';
  }
  if (effort) overrides.reasoningEffort = effort === 'auto' ? '' : effort;
  if (parsed.values['permission-mode']) overrides.permissionMode = permissionMode.parse(parsed.values['permission-mode']);
  const configured = explicitScope ? undefined : loadConfig(root, overrides, paths.user);
  if (configured) setLanguage(configured.language);
  const scope = explicitScope ?? configured!.storageScope;
  if (command === 'scope') {
    stdout.write(terminalText(tr('{0}  {1}\n项目级  {2}\n用户级  {3}\n', scopeLabels()[scope], stateDirectory(paths, scope), paths.project, paths.userData)));
    return;
  }
  let store = new Store(root, { scope, userDirectory: paths.user });
  const settingsDirectory = paths[explicitScope ?? 'project'];
  let extensions: Extensions | undefined;
  let unlock: (() => void) | undefined;
  try {
    if (goalCommand?.action === 'status') {
      stdout.write(goalReport(store.getSession(sessionId!)) + '\n');
      return;
    }
    if (command === 'sessions') { stdout.write(JSON.stringify(store.sessions(parsed.values.all), null, 2) + '\n'); return; }
    if (command === 'jobs') {
      const { BackgroundTasks } = await import('./background.js');
      writeJobs(new BackgroundTasks(store), parsed.positionals[1], parsed.values.session);
      return;
    }
    if (command === 'stats') {
      if (!parsed.values.session) throw new HarnessError('SESSION_REQUIRED', tr('请提供 --session 参数。'));
      store.getSession(parsed.values.session);
      stdout.write(JSON.stringify(sessionEfficiency(store.metrics(parsed.values.session)), null, 2) + '\n');
      return;
    }
    if (command === 'inspect') {
      if (!parsed.values.session) throw new HarnessError('SESSION_REQUIRED', tr('请提供 --session 参数。'));
      const session = store.getSession(parsed.values.session);
      stdout.write(redactSecrets(JSON.stringify({ id: session.id, title: session.title, status: session.status, promptVersion: session.promptVersion, state: session.state, goal: session.goal, instructions: session.instructions, memories: store.memories(session.id), working: session.working, epoch: session.frame.epoch, metrics: store.metrics(session.id), runs: store.runs(session.id), changes: store.changes(session.id) }, null, 2)) + '\n');
      return;
    }
    try { unlock = acquireWorkspaceLock(paths.project); }
    catch (error) {
      if (error instanceof HarnessError && error.code === 'WORKSPACE_LOCKED' && (goalCommand?.action === 'stop' || goalCommand?.action === 'pause')
        && store.requestGoalInterrupt(sessionId!, goalCommand.action)) {
        stdout.write(tr('已发送目标控制请求：{0}。请用 goal status 确认。', goalCommand.action) + '\n');
        return;
      }
      throw error;
    }
    if (goalCommand?.action === 'stop' || goalCommand?.action === 'pause') {
      store.recoverRuns();
      const session = store.getSession(sessionId!);
      haltGoal(session, goalCommand.action);
      store.saveSession(session);
      stdout.write(goalReport(session) + '\n');
      return;
    }
    let legacyConfig = configured ?? loadConfig(root, overrides, paths.user);
    setLanguage(legacyConfig.language);
    const interfaces = new ModelInterfaces(paths.project);
    const selectedOverrides = (): Partial<ModelSettings> => {
      const explicitProvider = parsed.values.provider || process.env.OHMYCLI_PROVIDER;
      const protocol = explicitProvider ? legacyConfig.provider : interfaces.active?.provider ?? legacyConfig.provider;
      const address = parsed.values['base-url'] || endpointVariable(protocol);
      return {
        ...(explicitProvider ? { provider: protocol } : {}),
        ...(parsed.values.model || process.env.OHMYCLI_MODEL ? { model: legacyConfig.model } : {}),
        ...(address ? { baseURL: address } : {}),
      };
    };
    const requiresKey = (config: Config) => apiEndpoint(config.baseURL).hostname === apiEndpoint(providerDefaults[config.provider].baseURL).hostname;
    const needsSetup = () => {
      const initial = withModelInterface(legacyConfig, interfaces.active, selectedOverrides());
      return !initial.model || (requiresKey(initial) && !configuredApiKey(initial, paths, interfaces.authentication(initial)));
    };
    if (command === 'setup' || (command === 'tui' && stdin.isTTY && stdout.isTTY && needsSetup())) {
      const { runSetup } = await import('./setup.js');
      if (!await runSetup(paths, legacyConfig, interfaces)) return;
      legacyConfig = loadConfig(root, overrides, paths.user);
      command = 'tui';
    }
    const activeInterface = interfaces.active;
    const modelOverrides = selectedOverrides();
    const config = withModelInterface(legacyConfig, activeInterface, modelOverrides);
    validateModes(config.provider, {
      ...(effort ? { reasoningEffort: config.reasoningEffort } : {}),
      ...(overrides.speedMode !== undefined || process.env.OHMYCLI_SPEED ? { speedMode: config.speedMode } : {}),
      ...(native ? { persistentBackend: 'native' } : {}),
    });
    if (command === 'budget') {
      const range = parsed.positionals.slice(1);
      if (range.length) {
        if (range.length !== 2) throw new HarnessError('INVALID_BUDGET', tr('用法：budget 64k 96k'));
        const settings = { minContextTokens: parseTokenAmount(range[0]!), maxContextTokens: parseTokenAmount(range[1]!), contextBudgetMode: 'adaptive' };
        const updated = configSchema.parse({ ...config, ...settings });
        budgetBounds(updated);
        saveWorkspaceSettings(settingsDirectory, settings);
        stdout.write(JSON.stringify({ ...planContextBudget(updated, { required: 0, evidence: 0 }), maxRunInputTokens: updated.maxRunInputTokens }, null, 2) + '\n');
      } else stdout.write(JSON.stringify({ ...planContextBudget(config, { required: 0, evidence: 0 }), maxRunInputTokens: config.maxRunInputTokens }, null, 2) + '\n');
      return;
    }
    if (command === 'prompt') {
      const { InstructionPacks } = await import('./instruction-packs.js');
      const prompt = buildPrompt('', new InstructionPacks(paths).compose());
      stdout.write(`Prompt ${prompt.version}\nSHA-256 ${prompt.hash}\n\n${prompt.text}\n`);
      return;
    }
    if (command === 'doctor') {
      const auth = interfaces.authentication(config);
      const credentialConfigured = Boolean(configuredApiKey(config, paths, auth));
      stdout.write(JSON.stringify({ version: VERSION, node: process.version, workspace: root, database: 'ready', storageScope: store.scope,
        dataDirectory: store.directory, language: config.language, locale: locale(), provider: config.provider, permissionMode: config.permissionMode, ...activeModes(config),
        model: config.model || tr('（未配置）'), baseURL: config.baseURL, modelInterface: auth ? activeInterface?.name : undefined,
        credentialConfigured, tty: Boolean(stdin.isTTY), next: !config.model || requiresKey(config) && !credentialConfigured
          ? tr('请运行 ohmycli setup 配置接口、模型和密钥') : tr('可以开始交互式对话') }, null, 2) + '\n'); return;
    }
    if (command === 'config') {
      const settings = workspaceSettings(config);
      if (parsed.positionals[1] === 'set') {
        const key = parsed.positionals[2]; const raw = parsed.positionals.slice(3).join(' ');
        if (!key || !raw || !Object.hasOwn(settings, key) && key !== 'reasoningEffort') throw new HarnessError('INVALID_CONFIG', tr('用法：config set <配置项> <值>'));
        let value: unknown; try { value = JSON.parse(raw); } catch { value = raw; }
        if (key === 'compressionThreshold' && typeof value === 'string') value = parseCompressionThreshold(value);
        if (typeof value === 'string' && ['modelContextTokens', 'maxContextTokens', 'minContextTokens', 'softContextTokens',
          'workingSetTokens', 'contextReserveTokens', 'maxOutputTokens', 'maxRunInputTokens'].includes(key)) value = parseTokenAmount(value);
        const defaults = key === 'provider' ? switchedProviderDefaults(config.provider, providerSchema.parse(value)) : {};
        const changes = adjustInputCeiling(config, { ...defaults, [key]: value });
        const updated = configSchema.parse({ ...config, ...changes });
        validateModes(updated.provider, changes);
        apiEndpoint(updated.baseURL);
        budgetBounds(updated);
        if (key === 'permissionMode' && explicitScope !== 'user') {
          savePermissions(paths, updated.permissionMode);
        } else if (explicitScope !== 'user' && activeInterface && (key === 'provider' || key === 'model' || key === 'baseURL')) {
          interfaces.save({ ...activeInterface, baseURL: updated.baseURL, [key]: updated[key] }, activeInterface.id, false, next => budgetBounds(withModelInterface(legacyConfig, next)));
        } else saveWorkspaceSettings(settingsDirectory, { ...changes, [key]: updated[key as keyof Config] });
        stdout.write(tr('已更新 {0}\n', key));
      } else stdout.write(JSON.stringify(settings, null, 2) + '\n');
      return;
    }
    if (['archive', 'restore', 'export'].includes(command)) {
      if (!parsed.values.session) throw new HarnessError('SESSION_REQUIRED', tr('请提供 --session 参数。'));
      const session = store.getSession(parsed.values.session);
      if (command === 'archive' || command === 'restore') { session.archived = command === 'archive'; if (session.archived) store.cancelQueue(session.id); }
      if (command === 'export') {
        const { AgentController } = await import('./controller.js');
        const controller = new AgentController(store, legacyConfig, () => ({ identity: session.providerIdentity, kind: config.provider, generate: async () => { throw new Error('Export does not call a model'); } }), session.id, { interfaces, modelOverrides });
        stdout.write(controller.exportSession() + '\n'); await controller.close();
      } else { store.saveSession(session); stdout.write(`${command}: ${session.id}\n`); }
      return;
    }
    if (command === 'init') {
      saveWorkspaceSettings(settingsDirectory, legacyConfig, true);
      stdout.write(tr('已初始化 {0}\n运行 ohmycli 开始对话。可在「设置」中管理模型接口。\n', root));
      return;
    }
    const { Extensions: RuntimeExtensions } = await import('./extensions.js');
    const runtimeExtensions = extensions = new RuntimeExtensions(paths);
    if (command === 'tools') {
      const [{ ToolRegistry }, { Workspace }, { TokenCounter }, { BackgroundTasks }] = await Promise.all([
        import('./tools.js'), import('./workspace.js'), import('./tokens.js'), import('./background.js'),
      ]);
      // Schema inspection does not create a model session.
      const session = Store.blankSession('schema-only');
      stdout.write(JSON.stringify(new ToolRegistry(store, new Workspace(root, store), session, new TokenCounter(config.encoding), config,
        new BackgroundTasks(store), runtimeExtensions, undefined, async () => emptyAnswer('unavailable')).definitions(), null, 2) + '\n');
      return;
    }
    if ((command === 'chat' || command === 'tui' || command === 'resume') && !stdin.isTTY) throw new HarnessError('TTY_REQUIRED', tr('交互式对话需要终端，脚本中请使用 ohmycli exec "任务"。'));
    if (command === 'tui' || command === 'resume') {
      const [{ AgentController }, { launchTerminal }] = await Promise.all([import('./controller.js'), import('./ui/app.js')]);
      let terminalConfig = legacyConfig;
      if (command === 'resume' && !sessionId) {
        const { providerIdentity } = await import('./provider.js');
        sessionId = store.latestSessionId(providerIdentity(config, interfaces.authentication(config)?.id));
        if (!sessionId) throw new HarnessError('SESSION_NOT_FOUND', tr('当前接口在此工作区没有可继续的会话。运行 ohmycli 开始新对话。'));
      }
      for (;;) {
        const controller = new AgentController(store, terminalConfig, undefined, sessionId, { interfaces, modelOverrides, extensions: runtimeExtensions });
        let next: Store | undefined;
        try {
          await launchTerminal(controller, target => { next = new Store(root, { scope: target, userDirectory: paths.user }); });
          if (!next) return;
          store.close();
          store = next;
          next = undefined;
          terminalConfig = loadConfig(root, overrides, paths.user);
          sessionId = undefined;
        } finally { next?.close(); }
      }
    }
    if (command === 'run' && !parsed.positionals.slice(1).join(' ').trim()) throw new HarnessError('EMPTY_INPUT', tr('请在 run 后提供引号包围的任务。'));
    const [{ createProvider }, { Harness }, { BackgroundTasks }] = await Promise.all([import('./provider.js'), import('./harness.js'), import('./background.js')]);
    const auth = interfaces.authentication(config);
    const provider = createProvider(config, configuredApiKey(config, paths, auth), auth?.id);
    if (command === 'continue' && !parsed.values.session) throw new HarnessError('SESSION_REQUIRED', tr('请提供 --session 参数。'));
    store.recoverRuns();
    store.recoverBackgroundJobs();
    const session = parsed.values.session ? store.getSession(parsed.values.session) : store.createSession(provider.identity);
    const background = new BackgroundTasks(store, (job, outputOnly) => {
      if (!outputOnly && command !== 'chat') stderr.write(`[background] ${job.id} ${job.status}${job.exitCode === null ? '' : ` (${job.exitCode})`}\n`);
    });
    let chatInput: ReturnType<typeof createInterface> | undefined;
    const readPrompt = async (prompt:string, signal?:AbortSignal) => {
      const reader = chatInput ?? createInterface({ input: stdin, output: stderr });
      try { return await reader.question(prompt, signal ? { signal } : {}); }
      finally { if (!chatInput) reader.close(); }
    };
    const interactive = stdin.isTTY && stderr.isTTY;
    const approve = interactive ? textApprover(readPrompt) : async () => {
      stderr.write(tr('\n[PERMISSION_DENIED] 当前没有交互终端，已拒绝需要审批的操作。请在终端中运行或使用 ohmycli setup 管理权限。\n'));
      return 'deny' as const;
    };
    const createHarness = () => new Harness(store, config, provider, session, background, runtimeExtensions, approve, interactive ? textQuestions(readPrompt) : undefined);
    let harness = createHarness();
    stderr.write(tr('会话 {0}\n工作区 {1}\n存储 {2}\n接口 {3} · 模型 {4}\n', session.id, root, scopeLabels()[store.scope], config.provider, config.model));
    let active: AbortController | null = null;
    const interrupt = (): void => {
      if (active) active.abort(new Error(tr('用户已中断，会话已保存。')));
      else if (command !== 'chat') { process.exitCode = 130; void background.close(); }
    };
    process.on('SIGINT', interrupt);
    const run = async (text: string | null, goal?: GoalRun['action']): Promise<void> => {
      active = new AbortController();
      try {
        const finalOnly = command !== 'chat' && (goal || text === null && resumable(session.goal) || config.persistentReasoning && !nativePersistent(config));
        const answer = await harness.run(text, {
          ...(goal ? { goal } : {}),
          signal: active.signal,
          onText: value => { if (!finalOnly) stdout.write(value); },
          onEvent: event => { if (event.type === 'review') stderr.write('\n[' + tr('目标验收') + ']\n'); },
          onTool: (name, ok) => stderr.write(`\n[${ok ? 'ok' : 'check'}] ${name}\n`),
          onMetrics: metric => {
            if (metric.inference) stderr.write('\n[' + tr('请求模式') + '] ' + terminalText(inferenceLabel(metric.inference)) + '\n');
            const trace = metric.contextBreakdown?.assembly;
            const mode = trace ? ` · ${trace.strategy}/${trace.phase}` : '';
            const cache = metric.reported && metric.cacheReadReported !== false ? metric.cachedTokens : tr('未返回');
            const writes = metric.reported && metric.cacheWriteReported !== false ? tr(' · 缓存写入 {0}', metric.cacheWriteTokens) : tr(' · 缓存写入未返回');
            stderr.write(tr('\n[上下文] ~{0} tokens{1} · 输入 {2} · 缓存读取 {3}{4} · {5}s\n', metric.estimatedInputTokens, mode, metric.reported ? metric.inputTokens : tr('未返回'), cache, writes, (metric.durationMs / 1000).toFixed(2)));
          },
        });
        if (finalOnly) stdout.write(answer);
        const stats = sessionEfficiency(store.metrics(session.id));
        if (stats.latestRun) stderr.write(tr('[本轮] {0} · [平均] {1}\n', speedLabel(stats.latestRun), speedLabel({ ttfsMs: stats.meanTtfsMs, tps: stats.meanTps })));
        stdout.write('\n');
      } finally { active = null; }
    };
    try {
      if (command === 'run' || command === 'continue' || goalCommand) {
        if (goalCommand && 'text' in goalCommand) await run(goalCommand.text, goalCommand.action);
        else await run(command === 'run' ? parsed.positionals.slice(1).join(' ') : null);
        if (background.count) {
          stderr.write(tr('等待 {0} 个后台任务完成，Ctrl+C 停止。\n', background.count));
          await background.waitForAll();
        }
        return;
      }
      if (!stdin.isTTY) throw new HarnessError('TTY_REQUIRED', tr('交互式对话需要终端，脚本中请使用 ohmycli run "任务"。'));
      const [{ backgroundDetailLines, backgroundLines, contextLines, efficiencyLines, instructionLines, requestLines, taskStateLines },
        { blank, lines, number, properties }, { openWindowTitle }] = await Promise.all([
        import('./ui/panels.js'), import('./ui/display.js'), import('./ui/window-title.js'),
      ]);
      const write = (rows: DisplayLine[]): void => { stdout.write(rows.map(row => row.text.trimEnd()).join('\n') + '\n'); };
      const jobDetails = (job: BackgroundJob, width: number): DisplayLine[] => {
        const title = store.sessions(true).find(session => session.id === job.sessionId)?.title || job.sessionId;
        return [...lines(job.label, width), ...backgroundDetailLines(job, background, title, width, Date.now(), Infinity)];
      };
      const { resolveCommand, runCommand, commandHelp, isDraft } = await import('./addon-runtime/commands.js');
      const addonCommands = config.permissionMode === 'readonly' ? [] : runtimeExtensions.addons.commands();
      const rl = chatInput = createInterface({ input: stdin, output: stdout });
      const windowTitle = openWindowTitle(root);
      rl.on('SIGINT', () => { if (active) interrupt(); else rl.close(); });
      stdout.write(tr('输入任务；/help 查看命令，/exit 退出。\n'));
      try {
        while (true) {
          windowTitle.update(session.title);
          const raw = await rl.question('\nohmycli> ');
          const input = raw.trim();
          if (!input) continue;
          if (input === '/exit') break;
          try {
            const width = stdout.columns || 80;
            const request = resolveCommand(addonCommands, raw.trimStart());
            if (request) {
              if (request.help) { stdout.write(terminalText(commandHelp(request.command)) + '\n'); continue; }
              active = new AbortController();
              try {
                const output = await runCommand(harness.tools, request, 'chat', active.signal);
                if (isDraft(output)) stdout.write((locale() === 'zh' ? '草稿（未发送）：\n' : 'Draft (not sent):\n') + terminalText(output.text) + '\n');
                else if (typeof output === 'string') stdout.write(terminalText(output) + '\n');
                else if (output != null) {
                  const { safeNode, addonLines } = await import('./ui/addon-lines.js');
                  const node = safeNode(output);
                  if (!node) throw new HarnessError('ADDON_INVALID', 'Invalid view');
                  write(addonLines(node, width));
                }
              } finally { active = null; }
            } else if (input === '/help') {
              stdout.write(help());
              for (const item of addonCommands) stdout.write('\n' + terminalText(commandHelp(item)) + '\n');
            } else if (/^\/(?:speed|persistent)(?:\s|$)/.test(input)) {
              const [name, ...args] = input.split(/\s+/);
              const { changes, notice } = modeCommand(config, name!, args.join(' '));
              if (changes) {
                saveWorkspaceSettings(paths.project, changes);
                Object.assign(config, changes);
                if (changes.persistentReasoning !== undefined) harness = createHarness();
              }
              stdout.write(notice + '\n');
            } else if (/^\/goal(?:\s|$)/.test(input)) {
              const command = parseGoal(input.slice(5));
              if ('text' in command) await run(command.text, command.action);
              else {
                if (command.action !== 'status') { haltGoal(session, command.action); store.saveSession(session); }
                stdout.write(goalReport(session) + '\n');
              }
            } else if (input === '/state') write(taskStateLines(session.state, width));
            else if (input === '/instructions') write(instructionLines(session.instructions, width));
            else if (input === '/scope') stdout.write(terminalText(`${scopeLabels()[store.scope]}  ${store.directory}\n`));
            else if (input === '/stats') {
              const metrics = store.metrics(session.id);
              write(efficiencyLines({ metrics, efficiency: sessionEfficiency(metrics) }, width));
            } else if (input === '/metrics') write(requestLines(store.metrics(session.id), width));
            else if (/^\/jobs(?:\s|$)/.test(input)) {
              const id = input.slice(5).trim();
              write(id ? jobDetails(background.get(id), width)
                : backgroundLines(background.list(), background.count, store.sessions(true), width, -1, Date.now()));
            } else if (input.startsWith('/stop ')) write(jobDetails(background.stop(input.slice(6).trim()), width));
            else if (input === '/context') {
              const context = harness.context.prepare(session, harness.tools.definitions());
              const snapshot = { ...session, frame: { ...session.frame, snapshot: context.request.snapshot } };
              write([...contextLines(snapshot, presentContextBudget(config, session.frame), undefined, width), blank, ...properties([
                [tr('完整历史估算'), number(context.fullHistoryEstimate)], [tr('阶段内消息'), String(session.frame.items.length)],
              ], width, 'context:history')]);
            } else if (/^\/checkpoint(?:\s|$)/.test(input)) { harness.checkpoint(input.slice(11).trim() || 'User requested checkpoint'); stdout.write(tr('已切换到阶段 {0}。\n', session.frame.epoch)); }
            else if (input.startsWith('/replace ')) {
              const match = /^\/replace\s+(\S+)\s+([\s\S]+)$/.exec(input);
              if (!match) throw new HarnessError('INVALID_COMMAND', tr('用法：/replace <指令 ID> <新内容>'));
              harness.replaceInstruction(match[1]!, match[2]!);
              stdout.write(tr('指令已更新；/continue 继续执行。\n'));
            } else if (input === '/continue') await run(null);
            else if (input.startsWith('/')) throw new HarnessError('UNKNOWN_COMMAND', tr('未知命令，请使用 /help。'));
            else await run(input);
          } catch (error) { stderr.write(`\n${formatError(error)}\n`); }
        }
      } finally { rl.close(); windowTitle.restore(); }
    } finally {
      try { await background.close(); }
      finally { process.off('SIGINT', interrupt); }
    }
  } finally {
    try { await extensions?.close(); }
    finally { try { store.close(); } finally { unlock?.(); } }
  }
}

function writeJobs(background: BackgroundTasks, id?: string, sessionId?: string): void {
  if (!id) { stdout.write(JSON.stringify(background.list(sessionId), null, 2) + '\n'); return; }
  const job = background.get(id, sessionId);
  stdout.write(JSON.stringify({ ...job, stdout: background.output(job, 'stdout', 2000), stderr: background.output(job, 'stderr', 2000) }, null, 2) + '\n');
}

function formatError(error: unknown): string {
  return redactSecrets(error instanceof HarnessError ? `[${error.code}] ${error.message}` : error instanceof Error ? error.message : String(error));
}

main().catch(error => { stderr.write(formatError(error) + '\n'); process.exitCode = 1; });
