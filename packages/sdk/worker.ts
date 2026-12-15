import { registerHooks } from 'node:module';
import { describeCommand, describeTool, parseCommandArguments, type Addon, type Context, type Answers, type CommandSource } from './index.js';

const modules = new Map([
  ['@ohmycli/sdk', './index.js'], ['@ohmycli/ui', '../../ui/dist/index.js'], ['@ohmycli/ui/jsx-runtime', '../../ui/dist/jsx-runtime.js'],
]);
registerHooks({resolve(specifier, context, resolve) {
  const local = modules.get(specifier);
  return local ? { url: new URL(local, import.meta.url).href, shortCircuit: true } : resolve(specifier, context);
}});
let addon: Addon | undefined;
let activated = false;
let serial = 0;
let active = 0;
let aborter = new AbortController();
const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
const listeners = new Map<string, Set<(value: unknown) => void>>();
function send(value: unknown) {
  if (process.connected) process.send?.(value as object);
}
function rpc<Result>(method: string, args: unknown): Promise<Result> {
  if (!active) return Promise.reject(new Error('No active host call'));
  const id = ++serial;
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve: value => resolve(value as Result), reject});
    send({ kind: 'rpc', call: active, id, method, args });
  });
}
type Message = { kind: string; id: number; code: string; name: string; operation: string; input: Record<string, unknown>;
  result: unknown; error?: string; locale: 'en' | 'zh'; settings: Record<string, unknown> };
function createContext(message: Message): Context {
  const report = (kind: string, text: string) => send({kind, call: active, text});
  return {
    signal: aborter.signal, settings: Object.freeze(message.settings),
    i18n: {locale: message.locale, t: (zh, en) => message.locale === 'zh' ? zh : en},
    progress: text => report('progress', text), logger: {info: text => report('log', text), error: text => report('errorLog', text)},
    askUserQuestion: input => rpc('interaction', input),
    ui: {
      async select({ title, options }) {
        const result = await rpc<Answers>('interaction', {questions: [{id:'choice', type:'single', question:title, options:options.map(label => ({label})), allowCustom:false}]});
        return typeof result.answers.choice === 'string' ? result.answers.choice : null;
      },
      toast: text => rpc('ui.toast', {text}), show: (slot, node) => rpc('ui.show', {slot, node}),
    },
    workspace: {read: path => rpc('workspace.read', {path}), write: (path, content, expectedHash) => rpc('workspace.write', {path, content, expectedHash})},
    network: {get: url => rpc('network', {url})},
    session: {current: () => rpc('session.read', {})},
    commands: {list: () => rpc('commands.list', {})},
    instructions: {
      active: () => rpc('instructions.active', {}), packs: () => rpc('instructions.packs', {}),
      readPack: name => rpc('instructions.readPack', {name}),
    },
    artifacts: {save: (name, data) => rpc('artifacts.save', {name, data}), read: id => rpc('artifacts.read', {id})},
    context: {add: (label, text) => rpc('context.write', {label, text})},
    memory: {search: query => rpc('memory.read', {query}), save: text => rpc('memory.write', {text})},
    tools: {call: (name, input) => rpc('tools.call', {name, input})},
    permissions: {request: (capability, reason) => rpc('permissions', {capability, reason})},
    storage: {get: key => rpc('storage.get', {key}), set: (key, value) => rpc('storage.set', {key, value})},
    events: {on(event, callback) {
      const handlers = listeners.get(event) ?? new Set();
      handlers.add(callback); listeners.set(event, handlers);
      return () => {handlers.delete(callback);};
    }},
  };
}
async function run(message: Message) {
  if (!addon) addon = (await import('data:text/javascript;base64,' + Buffer.from(message.code).toString('base64'))).default as Addon;
  if (!addon?.id) throw new Error('Expected default export defineAddon(...)');
  if (message.operation === 'describe') return {
    id: addon.id, tools: addon.tools?.map(describeTool) ?? [], commands: addon.commands?.map(describeCommand) ?? [],
    views: Object.keys(addon.views ?? {}), theme: addon.theme, settings: addon.settings, keybindings: addon.keybindings,
  };
  if (addon.id !== message.input.addonId) throw new Error('Addon id does not match manifest');
  const context = createContext(message);
  if (!activated) { await addon.activate?.(context); activated = true; }
  if (message.operation === 'views') return addon.views ?? {};
  if (message.operation === 'action') {
    if (!addon.onAction) throw new Error('Missing onAction');
    return addon.onAction(message.name, message.input.values as Record<string, unknown>, context);
  }
  if (message.operation === 'command') {
    const command = addon.commands?.find(candidate => candidate.name === message.name);
    if (!command) throw new Error('Unknown command');
    const argument = String(message.input.argument ?? '');
    return command.execute(argument, context, {
      ...parseCommandArguments(argument), name: command.name, invokedAs: String(message.input.invokedAs ?? command.name),
      source: (message.input.source ?? 'tui') as CommandSource,
    });
  }
  const tool = addon.tools?.find(candidate => candidate.name === message.name);
  if (!tool) throw new Error('Unknown tool');
  const result = await tool.execute(await tool.input.parseAsync(message.input.args) as never, context);
  if (result && typeof result === 'object' && 'model' in result && 'display' in result) {
    const display = result.display as {component?: string; props?: Record<string,unknown>} | null;
    if (display?.component) {
      const renderer = addon.renderers?.[display.component];
      if (typeof renderer !== 'function') throw new Error('Unknown renderer');
      result.display = renderer(display.props ?? {});
    }
  }
  return result ?? null;
}
process.on('message', async (message: Message) => {
  if (message.kind === 'cancel') { aborter.abort(); return; }
  if (message.kind === 'response') {
    const callbacks = pending.get(message.id); pending.delete(message.id);
    if (message.error) callbacks?.reject(new Error(message.error)); else callbacks?.resolve(message.result);
    return;
  }
  if (message.kind === 'dispose') {
    try { await addon?.deactivate?.(); } finally { process.exit(0); }
  }
  if (message.kind === 'event') {
    for (const handler of listeners.get(message.name) ?? []) await handler(message.input);
    return;
  }
  if (message.kind !== 'run') return;
  aborter = new AbortController(); active = message.id;
  try { send({kind:'done', call: active, result: await run(message)}); }
  catch (error) { send({kind:'done', call:active, error:error instanceof Error ? error.message : String(error)}); }
  finally { active = 0; }
});
process.on('disconnect', () => process.exit(0));
