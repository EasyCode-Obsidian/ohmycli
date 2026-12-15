import { fork, type ChildProcess } from 'node:child_process';
import { locale } from '../i18n.js';
import { HarnessError } from '../types.js';
import { terminalText } from '../security.js';
import type { Rpc } from '../../packages/sdk/dist/index.js';

type Request = { operation: 'tool' | 'command' | 'action' | 'views' | 'describe'; name: string; input: Record<string, unknown> };
export type WorkerHooks = { rpc: Rpc; signal?: AbortSignal | undefined; notify?: (type: string, text: string) => void };
const worker = new URL('../../packages/sdk/dist/worker.js', import.meta.url);
const problem = (error: unknown) => terminalText(error instanceof Error ? error.message : String(error)).slice(0, 2000);
export class AddonProcess {
  private child?: ChildProcess | undefined;
  private serial = 0;
  private cancel?: ((error: Error) => void) | undefined;
  constructor(private code: string) {}
  private start() {
    const env = Object.fromEntries(['PATH','SystemRoot','TEMP','TMP','LANG','TZ'].map(name => [name, process.env[name]]));
    const child = fork(worker, [], { execArgv: ['--max-old-space-size=192'], windowsHide: true, env, silent: true });
    child.stdout?.resume(); child.stderr?.resume(); child.stdin?.end();
    const exit = () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.cancel?.(new HarnessError('ADDON_EXIT','Addon process closed unexpectedly'));
    };
    child.on('exit', exit); child.on('error', exit);
    this.child = child;
    return child;
  }
  event(name: string, input: unknown) {
    if (this.child?.connected) this.child.send({kind:'event', name, input});
  }
  dispose() {
    const child = this.child;
    if (!child) return;
    if (this.cancel) { this.cancel(new HarnessError('ADDON_STOPPED','Addon unloaded')); return; }
    this.child = undefined;
    if (child.connected) child.send({kind:'dispose'});
    const force = setTimeout(() => child.kill(), 400);
    force.unref(); child.once('exit', () => clearTimeout(force));
  }
  async invoke(request: Request, settings: Record<string, unknown>, hooks: WorkerHooks): Promise<unknown> {
    hooks.signal?.throwIfAborted();
    if (this.cancel) throw new HarnessError('ADDON_BUSY', 'Addon already running');
    const fresh = !this.child;
    const child = this.child ?? this.start();
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      let outstanding = 0;
      let timer: NodeJS.Timeout;
      const arm = () => { timer = setTimeout(() => fail(new HarnessError('ADDON_TIMEOUT','Addon did not respond')), 60_000); };
      const cleanup = () => {
        clearTimeout(timer); hooks.signal?.removeEventListener('abort', abort);
        child.off('message', receive); this.cancel = undefined;
      };
      const fail = (error: Error) => {
        cleanup(); this.child = undefined;
        if (child.connected) child.send({kind:'cancel'});
        setTimeout(() => child.kill(), 100).unref(); reject(error);
      };
      const abort = () => fail(new HarnessError('ADDON_ABORTED', 'Addon call cancelled'));
      const receive = async (message: {kind:string; call:number; id:number; text:string; method:string; args:unknown; result:unknown; error?:string}) => {
        if (message?.call !== id || this.child !== child) return;
        if (message.kind === 'rpc') {
          if (outstanding) { child.send({kind:'response',id:message.id,error:'Host requests must be awaited sequentially'}); return; }
          clearTimeout(timer); outstanding++;
          let response;
          try { response = { result: await hooks.rpc(message.method, message.args) }; }
          catch (error) { response = {error:problem(error)}; }
          outstanding--;
          if (this.child === child && this.cancel === fail && child.connected) {
            arm(); child.send({kind:'response', id:message.id, ...response});
          }
        } else if (message.kind === 'done') {
          if (outstanding) { fail(new Error('Outstanding host request')); return; }
          cleanup();
          if (message.error !== undefined) reject(new HarnessError('ADDON_ERROR', problem(message.error)));
          else resolve(message.result);
        } else if (typeof message.text === 'string') hooks.notify?.(message.kind, problem(message.text));
      };
      this.cancel = fail; child.on('message', receive); arm();
      hooks.signal?.addEventListener('abort', abort, {once:true});
      child.send({kind:'run', id, ...request, settings, locale:locale(), ...(fresh ? {code:this.code} : {})});
    });
  }
}
