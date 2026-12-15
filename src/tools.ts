import { z } from 'zod';
import type { QuestionRequest } from '../packages/sdk/dist/index.js';
import { bundled } from './addons/index.js';
import { checkCommandsSchema, type taskStateSchema } from './addons/arguments.js';
import { emptyAnswer, type AskUser } from './interaction.js';
import { invokeAddon, splitResult } from './addon-runtime/bridge.js';
import type { ExternalTool } from './addon-runtime/manager.js';
import { Store, newId } from './store.js';
import { Workspace } from './workspace.js';
import { TokenCounter } from './tokens.js';
import { HarnessError, type FileDependency, type Session, type ToolDefinition } from './types.js';
import type { Config } from './config.js';
import { toolPreviewTokens } from './budget.js';
import type { BackgroundTasks } from './background.js';
import { ChangeJournal } from './changes.js';
import { initialToolNames, WORKSPACE_WRITE_TOOLS, CORE_TOOLS, GIT_TOOLS } from './prompts.js';
import { folderDocuments, requestedArtifact, taskProfile } from './task-profile.js';
import { toolOutput } from './tool-output.js';
import { loaderParameters } from './tool-catalog.js';
import type { Extensions } from './extensions.js';
import { redactToolData } from './security.js';
import { PermissionManager, type Approver, type Risk } from './permissions/manager.js';
import { classify, needsPermission } from './permissions/risk.js';
import { WebSearch } from './web/search.js';
import { publicUrl, webIntent, webTools } from './web/policy.js';
import type { ToolCall } from './types.js';

type Handler = (args: never, signal?: AbortSignal) => unknown | Promise<unknown>;
interface RegisteredTool { definition: ToolDefinition; schema: z.ZodType; handler: Handler }
export class ToolRegistry {
  private tools = new Map<string, RegisteredTool>();
  private readonly requested = new Set<string>();
  private definitionCache = new Map<string, ToolDefinition[]>();
  readonly changes: ChangeJournal;
  private readonly permissions: PermissionManager;
  readonly web = new WebSearch();
  readonly external = new Map<string, ExternalTool>();
  waitingMs = 0;
  private readonly dismissed = new Map<string, 'cancelled' | 'skipped'>();
  constructor(readonly store: Store, readonly workspace: Workspace, readonly session: Session, readonly tokens: TokenCounter, readonly config: Config,
    readonly background?: BackgroundTasks, readonly extensions?: Extensions, ask?: Approver, private readonly askUser?: AskUser) {
    this.permissions = new PermissionManager(config, store.locations, session.id, ask);
    this.changes = new ChangeJournal(store, workspace, session.id);
    this.refreshAddons();
  }
  refreshAddons() {
    this.tools.clear();
    this.definitionCache.clear();
    this.requested.clear();
    this.external.clear();
    if (this.config.permissionMode !== 'readonly' && this.extensions) {
      for (const [name, tool] of this.extensions.addons.tools()) this.external.set(name,tool);
    }
    for (const addon of bundled) {
      if (!this.enabled(addon.id)) continue;
      for (const { definition, input, handler } of addon.load(this).tools) {
        if (this.tools.has(definition.name)) throw new HarnessError('DUPLICATE_TOOL', definition.name);
        this.tools.set(definition.name, { definition, schema:input, handler });
      }
    }
    if (this.external.size) this.requestTools(this.session.instructions.findLast(item => item.active)?.text ?? '');
    for (const [name, {spec,owner}] of this.external) {
      const {description, parameters} = spec;
      this.tools.set(name, {definition:{name, description, parameters}, schema:z.record(z.string(), z.unknown()),
        handler: (args, signal) => this.invokeAddon(owner, 'tool', name, {args}, signal)});
    }
  }
  enabled(id: string) { return this.extensions?.addons.enabled('ohmycli.' + id) ?? true; }
  get commandsAllowed() { return this.config.allowCommands && this.enabled('terminal'); }
  nativeNames() { return [...this.tools.keys()].filter(name => !this.external.has(name) && (name !== 'askUserQuestion' || this.askUser)); }
  get hasDiscoverableTools() {
    return [...this.external.values()].some(({spec}) => spec.activation === 'auto' || spec.activation === 'lazy');
  }
  private requestTools(text: string) {
    for (const name of text.match(/[a-zA-Z0-9_-]+/g) ?? []) {
      if (this.external.has(name) && !this.requested.has(name)) {
        this.requested.add(name);
        this.definitionCache.clear();
      }
    }
  }
  private available(name: string) {
    return this.external.get(name)?.spec.activation !== 'manual' || this.requested.has(name);
  }
  async question(request: QuestionRequest, signal?: AbortSignal, source = 'model') {
    if (!this.askUser || !this.enabled('interaction')) return emptyAnswer('unavailable');
    const key = JSON.stringify(request);
    const previous = source === 'model' && this.dismissed.get(key);
    if (previous) return emptyAnswer(previous);
    const start = performance.now();
    try {
      const answer = await this.askUser(request, signal);
      signal?.throwIfAborted();
      if (source === 'model' && (answer.status === 'skipped' || answer.status === 'cancelled')) this.dismissed.set(key,answer.status);
      return answer;
    }
    finally { this.waitingMs += performance.now() - start; }
  }
  invokeAddon(owner:string, operation:'tool'|'command'|'views'|'action', name:string, input:Record<string,unknown>, signal?:AbortSignal) {
    return invokeAddon(this, this.permissions, owner, operation, name, input, signal);
  }
  discover(query:string, auto = false) {
    const normalized = query.toLowerCase();
    const words = new Set(normalized.split(/[^\p{L}\p{N}_-]+/u).filter(Boolean));
    const matches = [...this.external.values()].flatMap(({spec}) => {
      if (spec.activation === 'manual' || (auto && spec.activation !== 'auto')) return [];
      const fields = [...spec.capabilities, ...spec.keywords, ...(!auto ? [spec.description] : [])];
      const score = fields.reduce((total, field) => {
        const term = field.toLowerCase();
        if (/^[a-z0-9_-]+$/.test(term)) return total + (words.has(term) ? 4 : 0);
        if (normalized.includes(term)) return total + 4;
        return total + Number(!auto && [...words].some(word => word.length > 1 && term.includes(word)));
      }, words.has(spec.name.toLowerCase()) ? 1000 : 0);
      return score ? [{spec,score}] : [];
    }).sort((first,second) => second.score - first.score).slice(0, auto ? 4 : 8);
    this.enable(matches.map(match => match.spec.name));
    return matches.map(({spec}) => ({name:spec.name, description:spec.description.slice(0,240)}));
  }
  get webMode() {
    if (!this.enabled('web') || !this.config.webSearch || this.config.permissionMode === 'readonly') return 'off';
    return webIntent(this.session.instructions.findLast(item => item.active)?.text ?? '');
  }
  /** Tools advertised at the start of a session: core tools, minus Git tools outside a repository. */
  enable(names: string[]): string[] {
    const enabled = new Set(this.session.frame.toolNames ?? initialToolNames(this.definitions().map(t => t.name), this.workspace.isGitRepository()));
    const added = [...new Set(names)].filter(name => this.tools.has(name) && this.available(name) && !enabled.has(name));
    // Appending keeps earlier non-loader definitions byte-identical.
    if (added.length) this.session.frame.toolNames = [...enabled, ...added];
    return added;
  }
  /** Advertising a named capability does not execute it or grant new permissions. */
  primeUserTools(text: string): void {
    this.dismissed.clear();
    const intent = webIntent(text);
    if (intent === 'fresh' || intent === 'research') this.web.resetPages();
    if (this.external.size) this.requestTools(text);
    if (!this.config.lazyTools) return;
    const { frame } = this.session;
    if (this.config.contextAssembly === 'hybrid' && (!frame.toolNames || frame.toolProfile)) {
      const profile = taskProfile(text, frame.toolProfile);
      if (profile === 'workspace') {
        if (frame.toolProfile) {
          this.enable(initialToolNames(this.definitions().map(tool => tool.name), this.workspace.isGitRepository()));
          delete frame.toolProfile;
        }
      } else {
        frame.toolNames ??= ['tools_enable', ...(this.workspace.isGitRepository() ? GIT_TOOLS : [])];
        frame.toolProfile ??= profile;
        if (profile === 'reading') {
          frame.toolProfile = profile;
          this.enable(['file_read', 'file_search', 'artifact_read']);
          if (folderDocuments(text)) this.enable(['directory_list']);
        }
      }
    }
    const mentioned = new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    if (this.askUser) mentioned.add('askUserQuestion');
    if (this.external.size) {
      if (this.hasDiscoverableTools) mentioned.add('tools_discover');
      for (const [name,{spec}] of this.external) if (spec.activation === 'always' || this.requested.has(name)) mentioned.add(name);
      this.discover(text, true);
    }
    if (intent && intent !== 'off' && this.webMode !== 'off') {
      for (const name of webTools) mentioned.add(name);
      mentioned.add('artifact_read');
    }
    if (requestedArtifact(text.trim()) === 'web') mentioned.add('file_create');
    const available = new Set(this.definitions().map(tool => tool.name));
    const names = [...mentioned].filter(name => available.has(name) && (!GIT_TOOLS.has(name) || this.workspace.isGitRepository()));
    if (!names.length) return;
    if (names.some(name => name === 'memory_save' || name === 'task_update')) {
      for (const name of ['memory_save', 'task_update']) if (available.has(name) && !names.includes(name)) names.push(name);
    }
    this.enable(names);
  }
  definitions(tier: 'core' | 'full' = 'full'): ToolDefinition[] {
    const offline = this.webMode === 'off';
    const key = offline ? tier + ':offline' : tier;
    const existing = this.definitionCache.get(key);
    if (existing) return existing;
    const definitions = [...this.tools.values()].map(t => t.definition)
      .filter(tool => this.available(tool.name) && (tier === 'full' || CORE_TOOLS.has(tool.name)) && !(offline && webTools.has(tool.name)) && (tool.name !== 'askUserQuestion' || this.askUser))
      .flatMap(tool => {
        if (!offline || tool.name !== 'tools_enable') return [tool];
        const parameters = loaderParameters(tool, name => !webTools.has(name));
        return parameters ? [{ ...tool, parameters }] : [];
      });
    this.definitionCache.set(key, definitions);
    return definitions;
  }
  rememberWorking(label: string, text: string, dependencies: FileDependency[]): string {
    const artifact = this.store.artifact(this.session.id, label, text);
    const entry = { id: newId('working'), artifactId: artifact.id, label, excerpt: this.tokens.clip(text, 1000), dependencies, stale: false };
    const previous = this.session.working.findIndex(w => w.label === label);
    if (previous >= 0) this.session.working.splice(previous, 1);
    this.session.working.push(entry);
    return artifact.id;
  }
  resolveVersion(path: string, version: string): string {
    if (!version.startsWith('v:')) return version;
    const relative = this.workspace.relative(path);
    const prefix = version.slice(2);
    const matches = new Set(this.session.working.flatMap(entry => entry.dependencies)
      .filter(dep => dep.path === relative && dep.hash.startsWith(prefix)).map(dep => dep.hash));
    // The archived receipt records the observed post-check version, even when
    // the write is no longer visible or a check changed the written file.
    if (matches.size < 2) for (const hash of this.store.applyReceiptHashes(this.session.id, relative, prefix)) matches.add(hash);
    if (matches.size !== 1) throw new HarnessError('UNKNOWN_VERSION', 'Version reference is absent or ambiguous for this path. Read the file again or use its full observed SHA-256.');
    return [...matches][0]!;
  }
  checks(value: string) {
    const saved = this.store.getArtifact(this.session.id, value);
    if (saved.label !== 'verification commands') throw new HarnessError('INVALID_CHECK_REFERENCE','Reference must identify a verification command suite from this session');
    return checkCommandsSchema.parse(JSON.parse(saved.text));
  }
  private risk(name: string, args: Record<string, unknown>): Risk {
    const plugin = this.external.get(name);
    if (plugin) return {name, scope:{owner:plugin.owner, hash:plugin.fingerprint, args}, exact:args,
      preview: () => ({title:plugin.owner + ' · ' + name, detail:JSON.stringify(args,null,2)})};
    const checks = name === 'workspace_apply' && typeof args.checks === 'string' ? this.checks(args.checks) : args.checks;
    const server = typeof args.server === 'string' ? this.extensions?.mcp.permissionTarget(args.server) : undefined;
    return classify(this.workspace, name, { ...args, checks }, server);
  }
  clearSessionApprovals(): void { this.permissions.clearSessionApprovals(); }
  private needsApproval(name: string, args: Record<string, unknown>): boolean {
    if (!webTools.has(name)) return needsPermission(name);
    if (this.webMode === 'off') return false;
    if (name === 'web_search') return !this.webMode;
    const url = publicUrl(String(args.url));
    if (!url || (this.webMode && this.web.knows(url))) return false;
    const user = this.session.instructions.findLast(item => item.active)?.text ?? '';
    return !(user.match(/https:\/\/[^\s<>"'，。；！？）)\]]+/gi) ?? []).some(link => publicUrl(link) === url);
  }
  withApprovals(calls: ToolCall[], signal: AbortSignal | undefined, run: () => Promise<void>) {
    if (this.config.permissionMode !== 'standard' || calls.some(call => this.external.has(call.name) || call.name === 'askUserQuestion')) return run();
    const risks: Risk[] = [];
    for (const call of calls) {
      if (!needsPermission(call.name)) continue;
      try {
        const args = this.tools.get(call.name)?.schema.parse(JSON.parse(call.arguments));
        if (args && this.needsApproval(call.name, args as Record<string, unknown>)) risks.push(this.risk(call.name, args as Record<string, unknown>));
      } catch { continue; }
    }
    return this.permissions.group(risks, signal, run);
  }
  execute(name: string, input: unknown, signal?: AbortSignal, persistSession = true) {
    return this.run(name, input, signal, { persistSession, advertise: true });
  }
  preload(name: 'memory_search' | 'file_search', input: unknown, signal?: AbortSignal) {
    return this.run(name, input, signal, { persistSession: true, advertise: false });
  }
  private async run(name: string, input: unknown, signal: AbortSignal | undefined, options: { persistSession: boolean; advertise: boolean }) {
    let display: unknown;
    const archive = (result: Record<string, unknown>, ok: boolean) => {
      const full = JSON.stringify(result);
      const artifact = this.store.artifact(this.session.id, `${name} result`, full);
      const inline = toolOutput(name, result, artifact.id, this.tokens, toolPreviewTokens(this.config), input, this.session.frame?.items ?? [], this.config.contextAssembly === 'hybrid');
      if (name === 'file_read' && ok) {
        const data = JSON.parse(inline).data;
        if (data?.encoding === 'consecutive-line-runs') {
          const entry = this.session.working.find(entry => entry.artifactId === data.artifactId);
          if (entry) entry.excerpt = JSON.stringify({encoding:data.encoding,runs:data.runs});
        }
      }
      if (options.persistSession) this.store.saveSession(this.session);
      return { inline, full, artifactId: artifact.id, ok, display };
    };
    let result: Record<string, unknown>;
    let ok = true;
    try {
      const tool = this.tools.get(name);
      if (!tool || !this.available(name)) throw new HarnessError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
      const args = tool.schema.parse(input);
      signal?.throwIfAborted();
      if (webTools.has(name) && this.webMode === 'off') throw new HarnessError('WEB_DISABLED', 'Web search is disabled. Do not use other tools to go online.');
      // A model may call a registered tool it learned about from tools_enable; advertise it from now on.
      if (options.advertise && this.config.lazyTools && name !== 'tools_enable') this.enable([name]);
      const values = args as Record<string, unknown>;
      if (this.config.permissionMode !== 'full-access' && this.needsApproval(name, values)) {
        await this.permissions.require(this.risk(name, values), signal);
        signal?.throwIfAborted();
      }
      const paths = name === 'skill_read' || this.external.has(name) ? [] : [values.path, values.destination,
        ...(Array.isArray(values.files) ? values.files.map((file: { path?: unknown }) => file.path) : [])]
        .filter((path): path is string => typeof path === 'string');
      const changedGuidance: string[] = [];
      this.session.guidance ??= [];
      for (const path of paths) for (const guidance of this.workspace.guidanceFor(path)) {
        let known = this.session.guidance.find(item => item.path === guidance.path);
        if (!known) { known = { ...guidance, acknowledgedHash: null }; this.session.guidance.push(known); }
        else if (known.hash !== guidance.hash) Object.assign(known, guidance);
        if (known.acknowledgedHash !== known.hash) changedGuidance.push(known.path);
      }
      if (WORKSPACE_WRITE_TOOLS.has(name) && changedGuidance.length) throw new HarnessError('PROJECT_GUIDANCE_CHANGED', `Read updated project guidance before modifying files: ${[...new Set(changedGuidance)].join(', ')}. It will be included in the next model request; no mutation was performed.`);
      if (name === 'file_read') {
        // This registered handler is synchronous. Commit both evidence artifacts
        // together without keeping a transaction open across an await.
        const working = [...this.session.working];
        try {
          return this.store.transaction(() => archive({ ok: true, data: tool.handler(args as never, signal) }, true));
        } catch (error) {
          this.session.working = working;
          throw error;
        }
      }
      const textMutations = new Set(['workspace_apply', 'file_create', 'file_write', 'file_edit', 'file_splice', 'file_move', 'file_copy', 'file_delete', 'file_apply_patch', 'file_batch_edit']);
      const trackedPaths = textMutations.has(name) ? (name === 'file_copy' ? [String(values.destination)] : paths) : [];
      const execution = await this.changes.perform(name, trackedPaths, () => tool.handler(args as never, signal));
      result = { ok: true, data: execution.value, ...(execution.changeId ? { changeId: execution.changeId } : {}) };
      if (this.external.has(name)) {
        const split = splitResult(this, name, execution.value);
        display = split.display;
        result = split.result;
      }
      if (name === 'mcp_call' && (execution.value as { isError?: boolean }).isError) {
        ok = false;
        result.ok = false;
        result.error = { code: 'MCP_TOOL_FAILED', message: 'MCP 工具返回错误，详情见结果。' };
      }
      if (['command_run', 'git_status', 'git_diff', 'workspace_apply'].includes(name)) {
        type Command = { exitCode: number | null; timedOut: boolean; aborted: boolean; outputLimitReached: boolean };
        const commands = name === 'workspace_apply' ? (execution.value as { checks: Command[] }).checks : [execution.value as Command];
        const command = commands.find(command => command.exitCode !== 0 || command.timedOut || command.aborted || command.outputLimitReached);
        if (command) {
          ok = false;
          result.ok = false;
          result.error = { code: command.aborted ? 'COMMAND_ABORTED' : command.timedOut ? 'COMMAND_TIMEOUT' : command.outputLimitReached ? 'OUTPUT_LIMIT' : 'COMMAND_FAILED', message: `Command exited with ${command.exitCode}. Inspect stdout/stderr in data; no success is implied.` };
        }
      }
    } catch (error) {
      ok = false;
      result = { ok: false, error: { code: error instanceof HarnessError ? error.code : error instanceof z.ZodError ? 'INVALID_ARGUMENTS' : (error as NodeJS.ErrnoException).code ?? 'TOOL_ERROR', message: error instanceof Error ? error.message : String(error) } };
    }
    if (this.external.has(name) || name === 'askUserQuestion' || webTools.has(name) || name === 'mcp_call' || name === 'mcp_tools' || name === 'skill_read' || name === 'skill_list') {
      result = redactToolData(result) as Record<string, unknown>;
    }
    return archive(result, ok);
  }
  validateTaskState(a: z.infer<typeof taskStateSchema>): void {
      const ids = new Set(a.plan.map(item => item.id));
      if (ids.size !== a.plan.length) throw new HarnessError('DUPLICATE_PLAN_ID', 'Plan item IDs must be unique');
      for (const item of this.session.state.plan) {
        if (item.status !== 'done' && item.status !== 'cancelled' && !ids.has(item.id)) throw new HarnessError('UNFINISHED_WORK', `Unfinished plan item ${item.id} cannot disappear. Retain it or explicitly mark it done/cancelled with the outcome in handoff.`);
      }
  }
  saveTaskState(a: z.infer<typeof taskStateSchema>) {
      this.session.state = { phase: a.phase, focus: a.focus, handoff: a.handoff, plan: a.plan, openQuestions: a.open_questions };
      this.store.event(this.session.id, 'task_state', this.session.state);
      if (a.handoff.trim() && this.session.frame.items.length > 12) this.session.frame.phaseCheckpointHint = true;
      return this.session.state;
  }
}
