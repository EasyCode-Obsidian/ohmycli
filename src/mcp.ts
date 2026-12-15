import { tr } from './i18n.js';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { editScopeFile } from './config.js';
import { readScopeFile, type ScopePaths, type StorageScope } from './scopes.js';
import { redactSecrets, registerApiKey } from './security.js';
import { HarnessError } from './types.js';
import { VERSION } from './version.js';

const namedServer = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/, { error: () => tr('服务名称以字母或数字开头，最多 64 个字符。') });
const strings = z.record(z.string(), z.string());
export const defaultMcpTimeoutMs = 30000;
const base = {
  enabled: z.boolean().default(true), description: z.string().optional(),
  timeoutMs: z.number().int().min(100).max(600000).default(defaultMcpTimeoutMs),
};
const stdio = z.object({ ...base, type: z.literal('stdio').optional(), command: z.string().min(1), args: z.array(z.string()).default([]),
  cwd: z.string().optional(), env: strings.default({}) }).strict();
const http = z.object({ ...base, type: z.enum(['http', 'streamable-http']).optional(), url: z.string().refine(value => {
  const url = URL.parse(value);
  return url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.hash;
}, { error: () => tr('使用 HTTP(S) MCP 地址。') }), headers: strings.default({}) }).strict();
const server = z.union([stdio, http]);
const serverEntry = z.union([server, z.object({ enabled: z.boolean() }).strict()]);
const config = z.object({ mcpServers: z.record(namedServer, serverEntry).default({}) }).strict();

export type McpDefinition = z.infer<typeof server>;
type Server = McpDefinition;
type ServerEntry = z.infer<typeof serverEntry>;
type Settings = z.infer<typeof config>;
interface ResolvedServer { scope: StorageScope; spec: Server }
interface Connection {
  name: string; scope: StorageScope | undefined; spec: Server;
  abort: AbortController; ready: Promise<Client>; connected: boolean;
}
export interface McpEntry {
  name: string; scope: StorageScope; enabled: boolean; transport: 'stdio' | 'http' | 'override'; target: string;
  description?: string; timeoutMs?: number; connected: boolean;
}

function hasTransport(entry: ServerEntry): entry is Server { return 'command' in entry || 'url' in entry; }

function interpolate(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) => {
    const value = process.env[key];
    if (value === undefined) throw new HarnessError('MCP_ENV_MISSING', tr('MCP 需要环境变量 {0}。', key));
    return value;
  });
}

function expandSecrets(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => {
    const expanded = interpolate(value);
    if (/(?:authorization|cookie|api.?key|token|secret|password)/i.test(name)) registerApiKey(expanded.replace(/^Bearer\s+/i, ''));
    return [name, expanded];
  }));
}

export class McpServers {
  private layers: Record<StorageScope, Settings> = { user: { mcpServers: {} }, project: { mcpServers: {} } };
  private effective = new Map<string, ResolvedServer>();
  private connections = new Map<string, Connection>();
  readonly issues: string[] = [];

  constructor(readonly paths: ScopePaths) { this.load(); }

  get available(): boolean { return this.issues.length === 0 && [...this.effective.values()].some(({ spec }) => spec.enabled); }

  list(scope?: StorageScope): McpEntry[] {
    const entries: [string, StorageScope, ServerEntry][] = scope
      ? Object.entries(this.layers[scope].mcpServers).map(([name, entry]) => [name, scope, entry])
      : [...this.effective].map(([name, { scope, spec }]) => [name, scope, spec]);
    return entries.sort(([a], [b]) => a.localeCompare(b)).map(([name, scope, entry]) => {
      if (!hasTransport(entry)) return { name, scope, enabled: entry.enabled, transport: 'override', target: tr('继承用户级服务'), connected: false };
      const url = 'url' in entry ? new URL(entry.url) : undefined;
      return { name, scope, enabled: entry.enabled, transport: url ? 'http' : 'stdio',
        target: 'command' in entry ? entry.command : url!.origin + url!.pathname,
        ...(entry.description ? { description: entry.description } : {}), timeoutMs: entry.timeoutMs,
        connected: Boolean(this.connections.get(this.connectionKey(name, this.connectionScope(name, scope)))?.connected) };
    });
  }

  definition(scope: StorageScope, name: string): McpDefinition | undefined {
    const entries = this.layers[scope].mcpServers;
    const entry = Object.hasOwn(entries, name) ? entries[name] : undefined;
    return entry && hasTransport(entry) ? structuredClone(entry) : undefined;
  }

  async add(scope: StorageScope, name: string, value: unknown, replace = true): Promise<void> {
    const spec = server.parse(value);
    await this.save(scope, namedServer.parse(name), entry => {
      if (!replace && entry && hasTransport(entry)) throw new HarnessError('MCP_EXISTS', tr('此范围已有 MCP 服务：{0}', name));
      return spec;
    });
  }

  async setEnabled(scope: StorageScope, name: string, enabled: boolean): Promise<void> {
    await this.save(scope, namedServer.parse(name), entry => {
      if (!entry && (scope !== 'project' || !Object.hasOwn(this.read('user').mcpServers, name))) {
        throw new HarnessError('MCP_NOT_FOUND', tr('此范围没有 MCP 服务：{0}', name));
      }
      return { ...entry, enabled };
    });
  }

  async remove(scope: StorageScope, name: string): Promise<void> {
    await this.save(scope, name, entry => {
      if (!entry) throw new HarnessError('MCP_NOT_FOUND', tr('此范围没有配置项：{0}', name));
      return undefined;
    });
  }

  async reload(): Promise<void> { this.load(); await this.close(); }

  async listTools(name: string, cursor: string | undefined, tool: string | undefined, signal?: AbortSignal, scope?: StorageScope) {
    const spec = this.server(name, scope);
    const client = await this.client(name, spec, signal, this.connectionScope(name, scope));
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: spec.timeoutMs, ...(signal ? { signal } : {}) });
    return { server: name, tools: page.tools.filter(entry => !tool || entry.name === tool).map(entry => ({
      name: entry.name, description: entry.description,
      ...(tool ? { inputSchema: entry.inputSchema } : {}),
    })), nextCursor: page.nextCursor ?? null };
  }

  async call(name: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const spec = this.server(name);
    const client = await this.client(name, spec, signal);
    return await client.callTool({ name: tool, arguments: args }, undefined, { timeout: spec.timeoutMs, ...(signal ? { signal } : {}) });
  }

  async close(): Promise<void> { await this.disconnect(() => true); }

  private read(scope: StorageScope): Settings {
    return config.parse(readScopeFile(this.paths[scope], 'mcp.json') ?? {});
  }

  private load(): void {
    this.issues.length = 0;
    for (const scope of ['user', 'project'] as const) {
      try { this.layers[scope] = this.read(scope); }
      catch (error) {
        this.layers[scope] = { mcpServers: {} };
        const message = error instanceof z.ZodError ? error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('；')
          : error instanceof Error ? error.message : String(error);
        this.issues.push(`${join(this.paths[scope], 'mcp.json')}  ${message}`);
      }
    }
    this.effective.clear();
    for (const scope of ['user', 'project'] as const) {
      for (const [name, entry] of Object.entries(this.layers[scope].mcpServers)) {
        const inherited = this.effective.get(name);
        if (hasTransport(entry)) this.effective.set(name, { scope, spec: entry });
        else if (inherited) this.effective.set(name, { scope, spec: { ...inherited.spec, enabled: entry.enabled } });
      }
    }
  }

  private async save(scope: StorageScope, name: string, change: (entry: ServerEntry | undefined) => ServerEntry | undefined): Promise<void> {
    editScopeFile(this.paths[scope], 'mcp.json', current => {
      const saved = config.parse(current ?? {});
      const next = new Map(Object.entries(saved.mcpServers));
      const entry = change(next.get(name));
      if (entry) next.set(name, entry);
      else next.delete(name);
      return { mcpServers: Object.fromEntries(next) };
    });
    this.load();
    await this.disconnect(slot => this.issues.length > 0 || this.connectionScope(slot.name, slot.scope) !== slot.scope
      || !isDeepStrictEqual(this.spec(slot.name, slot.scope), slot.spec));
  }

  private spec(name: string, scope?: StorageScope): Server | undefined {
    const layer = scope && this.layers[scope].mcpServers;
    const local = layer && Object.hasOwn(layer, name) ? layer[name] : undefined;
    return scope === 'user' ? local && hasTransport(local) ? local : undefined
      : scope === 'project' && !local ? undefined : this.effective.get(name)?.spec;
  }

  permissionTarget(name: string) {
    const spec = this.server(name);
    const label = 'command' in spec ? tr('本地进程 {0} · {1}', JSON.stringify([spec.command, ...spec.args]), spec.cwd ?? '.') : tr('外部服务 {0}', new URL(spec.url).origin);
    return { label, fingerprint: createHash('sha256').update(JSON.stringify(spec)).digest('hex') };
  }

  private server(name: string, scope?: StorageScope): Server {
    if (this.issues[0]) throw new HarnessError('MCP_CONFIG', this.issues[0]);
    const spec = this.spec(name, scope);
    if (!spec?.enabled) throw new HarnessError('MCP_NOT_FOUND', tr('没有启用的 MCP 服务：{0}', name));
    return spec;
  }

  // A shadowed user entry can be checked explicitly without replacing the active connection.
  private connectionScope(name: string, scope?: StorageScope): StorageScope | undefined {
    return scope === 'user' && this.effective.get(name)?.scope !== 'user' ? scope : undefined;
  }

  private connectionKey(name: string, scope?: StorageScope): string { return scope ? `${scope}:${name}` : name; }

  private async client(name: string, spec: Server, signal?: AbortSignal, scope?: StorageScope): Promise<Client> {
    signal?.throwIfAborted();
    const key = this.connectionKey(name, scope);
    let slot = this.connections.get(key);
    if (!slot) {
      const abort = new AbortController();
      const remove = () => { if (this.connections.get(key)?.abort === abort) this.connections.delete(key); };
      const ready = this.connect(name, spec, signal ? AbortSignal.any([abort.signal, signal]) : abort.signal, remove);
      const created: Connection = { name, scope, spec, ready, abort, connected: false };
      ready.then(() => { created.connected = true; }, remove);
      this.connections.set(key, slot = created);
    }
    const client = await slot.ready;
    signal?.throwIfAborted();
    return client;
  }

  private async disconnect(shouldClose: (slot: Connection) => boolean): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [key, slot] of this.connections) {
      if (!shouldClose(slot)) continue;
      this.connections.delete(key);
      closing.push(this.closeConnection(slot));
    }
    await Promise.allSettled(closing);
  }

  private async closeConnection(slot: Connection): Promise<void> {
    slot.abort.abort();
    const client = await slot.ready;
    const transport = client.transport;
    try {
      if (transport && 'terminateSession' in transport && typeof transport.terminateSession === 'function') await transport.terminateSession();
    } finally { await client.close(); }
  }

  private async connect(name: string, spec: Server, signal: AbortSignal, onClose: () => void): Promise<Client> {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    let transport: Transport;
    let stderr = '';
    if ('command' in spec) {
      const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
      const stdio = new StdioClientTransport({ command: interpolate(spec.command), args: spec.args.map(interpolate),
        cwd: resolve(this.paths.workspace, interpolate(spec.cwd ?? '.')), env: expandSecrets(spec.env), stderr: 'pipe' });
      stdio.stderr?.on('data', (chunk: Buffer | string) => { stderr = (stderr + String(chunk)).slice(-2000); });
      transport = stdio;
    } else {
      const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
      transport = new StreamableHTTPClientTransport(new URL(spec.url), {
        requestInit: { headers: expandSecrets(spec.headers) },
        fetch: (input, init) => {
          // GET may be a long-lived event stream. Bound POSTs (including the handshake notification) and shutdown.
          if (init?.method === 'GET') return fetch(input, init);
          const timeout = AbortSignal.timeout(init?.method === 'DELETE' ? Math.min(1500, spec.timeoutMs) : spec.timeoutMs);
          return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
        },
      });
    }
    signal.throwIfAborted();
    const client = new Client({ name: 'ohmycli', version: VERSION });
    client.onclose = onClose;
    const abortConnect = () => { void client.close().catch(() => {}); };
    signal.addEventListener('abort', abortConnect, { once: true });
    try {
      await client.connect(transport, { signal, timeout: spec.timeoutMs });
      signal.throwIfAborted();
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      signal.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      throw new HarnessError('MCP_CONNECT', redactSecrets(tr('{0}：{1}{2}', name, message, stderr.trim() ? '\n' + stderr.trim() : '')));
    } finally { signal.removeEventListener('abort', abortConnect); }
  }
}
