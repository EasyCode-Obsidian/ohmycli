import { basename, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { runCommand, type CommandResult, type CommandStream } from './command.js';
import { redactSecrets, terminalText } from './security.js';
import { newId, type Store } from './store.js';
import { HarnessError, type BackgroundJob } from './types.js';
import { Workspace } from './workspace.js';

const previewLimit = 4096;

interface JobSpec { executable: string; args: string[]; cwd: string; label: string | null; timeoutMs: number }
interface LogTail { text: string; truncated: boolean }
interface LiveLog extends LogTail { decoder: StringDecoder }
interface LiveJob {
  job: BackgroundJob;
  aborter: AbortController;
  stopStatus: 'cancelled' | 'interrupted';
  output: Record<CommandStream, LiveLog>;
}

const newLog = (): LiveLog => ({ text: '', truncated: false, decoder: new StringDecoder('utf8') });
const logRef = (job: BackgroundJob, stream: CommandStream): string | null => stream === 'stdout' ? job.stdoutRef : job.stderrRef;
const tail = (text: string, size: number): string => {
  const start = Math.max(0, text.length - size);
  return text.slice(start + Number(/[\uDC00-\uDFFF]/u.test(text[start] ?? '')));
};
export const jobElapsed = (job: BackgroundJob, now = Date.now()): number => Math.max(0, (job.finishedAt ?? now) - job.startedAt);

/** Jobs share the workspace lifecycle and keep their originating session for tool access. */
export class BackgroundTasks {
  revision = 0;
  outputRevision = 0;
  private workspace?: Workspace;
  private running = new Map<string, { live: LiveJob; completion: Promise<void> }>();
  private unsaved = new Map<string, BackgroundJob>();
  private closed = false;

  constructor(readonly store: Store, private readonly onChange?: (job: BackgroundJob, outputOnly: boolean) => void) {}

  get count(): number { return this.running.size; }
  hasRunning(sessionId: string): boolean { return [...this.running.values()].some(({ live }) => live.job.sessionId === sessionId); }

  start(sessionId: string, spec: JobSpec): BackgroundJob {
    if (this.closed) throw new HarnessError('JOBS_CLOSED', 'Background task runner is shutting down');
    this.workspace ??= new Workspace(this.store.root, this.store);
    const cwd = this.workspace.path(spec.cwd, true);
    const label = terminalText(spec.label?.trim() || basename(spec.executable)).replace(/\s+/g, ' ').slice(0, 100);
    const command = terminalText([spec.executable, ...spec.args.map(arg => JSON.stringify(arg))].join(' '));
    const job: BackgroundJob = {
      id: newId('job'), sessionId, label, command: command.length > 2000 ? command.slice(0, 1999) + '…' : command,
      cwd: relative(this.store.root, cwd).replaceAll('\\', '/') || '.',
      status: 'running', startedAt: Date.now(), finishedAt: null, timeoutMs: spec.timeoutMs,
      exitCode: null, signal: null, error: null, stdoutRef: null, stderrRef: null,
    };
    this.store.saveBackgroundJob(job);
    const live: LiveJob = { job, aborter: new AbortController(), stopStatus: 'cancelled', output: { stdout: newLog(), stderr: newLog() } };
    const completion = this.execute(live, spec, cwd);
    this.running.set(job.id, { live, completion });
    this.changed(job);
    return { ...job };
  }

  list(sessionId?: string, limit = 40): BackgroundJob[] {
    const visible = (job: BackgroundJob): boolean => sessionId === undefined || job.sessionId === sessionId;
    const active = [...this.running.values()].reverse().map(({ live }) => ({ ...live.job })).filter(visible);
    const recent = this.store.backgroundJobs(sessionId, limit).filter(job => !this.running.has(job.id))
      .map(job => this.unsaved.get(job.id) ?? job);
    return [...active, ...recent];
  }

  get(id: string, sessionId?: string): BackgroundJob {
    const job = this.running.get(id)?.live.job;
    if (job && (sessionId === undefined || job.sessionId === sessionId)) return { ...job };
    const saved = this.store.getBackgroundJob(id, sessionId);
    return { ...(this.unsaved.get(id) ?? saved) };
  }

  output(job: BackgroundJob, stream: CommandStream, limit: number): LogTail {
    if (!limit) return { text: '', truncated: false };
    const live = this.running.get(job.id)?.live.output[stream];
    if (live) {
      const text = redactSecrets(live.text);
      return { text: tail(text, limit), truncated: live.truncated || text.length > limit };
    }
    const ref = logRef(job, stream);
    return ref ? this.store.artifactTail(job.sessionId, ref, limit) : { text: '', truncated: false };
  }

  logPage(job: BackgroundJob, stream: CommandStream, offset: number, limit: number): { text: string; total: number } {
    const ref = logRef(job, stream);
    return ref ? this.store.artifactPage(job.sessionId, ref, offset, limit) : { text: '', total: 0 };
  }

  async wait(id: string, sessionId: string, waitMs: number, signal?: AbortSignal): Promise<BackgroundJob> {
    const job = this.get(id, sessionId);
    const active = this.running.get(id);
    if (!active || !waitMs) return job;
    const timer = new AbortController();
    const waitSignal = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;
    try { await Promise.race([active.completion, delay(waitMs, undefined, { signal: waitSignal })]); }
    finally { timer.abort(); }
    return this.get(id, sessionId);
  }

  stop(id: string, sessionId?: string): BackgroundJob {
    const job = this.get(id, sessionId);
    const active = this.running.get(id);
    if (active) this.requestStop(active.live, 'cancelled');
    return active ? { ...active.live.job } : job;
  }

  async waitForAll(): Promise<void> { await Promise.all([...this.running.values()].map(({ completion }) => completion)); }
  async close(): Promise<void> {
    this.closed = true;
    for (const { live } of this.running.values()) this.requestStop(live, 'interrupted');
    await this.waitForAll();
  }

  private requestStop(live: LiveJob, status: LiveJob['stopStatus']): void {
    if (live.job.status !== 'running') return;
    live.stopStatus = status;
    live.job.status = 'stopping';
    live.aborter.abort();
    this.changed(live.job);
  }

  private changed(job: BackgroundJob, outputOnly = false): void {
    if (outputOnly) this.outputRevision++;
    else this.revision++;
    this.onChange?.(job, outputOnly);
  }

  private async execute(live: LiveJob, spec: JobSpec, cwd: string): Promise<void> {
    const { job } = live;
    let result: CommandResult | undefined;
    try {
      result = await runCommand(spec.executable, spec.args, cwd, spec.timeoutMs, live.aborter.signal, (stream, chunk) => {
        const log = live.output[stream];
        const text = log.text + log.decoder.write(chunk);
        log.text = tail(text, previewLimit);
        log.truncated ||= text.length > previewLimit;
        this.changed(job, true);
      });
      job.exitCode = result.exitCode;
      job.signal = result.signal;
      if (result.timedOut) job.status = 'timed_out';
      else if (result.aborted) job.status = live.stopStatus;
      else if (result.outputLimitReached) job.status = 'output_limit';
      else job.status = result.exitCode === 0 ? 'completed' : 'failed';
    } catch (error) {
      job.status = 'failed';
      job.error = redactSecrets(error instanceof Error ? error.message : String(error));
    }
    job.finishedAt = Date.now();
    try {
      this.store.transaction(() => {
        const archive = (stream: CommandStream): string | null => {
          const text = result?.[stream];
          return text ? this.store.artifact(job.sessionId, `Background ${stream} ${job.id}`, redactSecrets(text.replaceAll('\0', '�'))).id : null;
        };
        job.stdoutRef = archive('stdout');
        job.stderrRef = archive('stderr');
        this.store.saveBackgroundJob(job);
      });
    } catch (error) {
      job.stdoutRef = null;
      job.stderrRef = null;
      job.error = redactSecrets(`Could not save background job ${job.status}: ${error instanceof Error ? error.message : String(error)}`);
      job.status = 'failed';
      this.unsaved.set(job.id, job);
    }
    this.running.delete(job.id);
    this.changed(job);
  }
}
