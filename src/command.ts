import { spawn } from 'node:child_process';

export interface CommandResult { exitCode: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; outputLimitReached: boolean }
export type CommandStream = 'stdout' | 'stderr';
const outputLimit = 8 * 1024 * 1024;

export function runCommand(executable: string, args: string[], cwd: string, timeout: number, signal?: AbortSignal,
  onOutput?: (stream: CommandStream, chunk: Buffer) => void): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const child = spawn(executable, args, { cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let cause: 'timeout' | 'abort' | 'output_limit' | undefined;
    let pipeDeadline: NodeJS.Timeout | undefined;
    let treeStop: Promise<void> | undefined;
    const stop = (reason: NonNullable<typeof cause>): void => {
      if (cause) return;
      cause = reason;
      // Windows child.kill() does not terminate descendants. taskkill receives only our numeric PID.
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        treeStop = new Promise<void>(done => {
          killer.once('error', () => child.kill('SIGKILL'));
          killer.once('close', code => { if (code !== 0) child.kill('SIGKILL'); done(); });
        });
      } else if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
      // An exited process can leave pipes open in descendants. Drain pending
      // output briefly, then release the pipes so a timeout can settle.
      pipeDeadline = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 1500);
    };
    const onAbort = (): void => stop('abort');
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeout);
    const collect = (stream: CommandStream, target: Buffer[], data: Buffer): void => {
      const remaining = outputLimit - bytes;
      if (remaining > 0) {
        const chunk = data.subarray(0, remaining);
        target.push(chunk);
        onOutput?.(stream, chunk);
      }
      bytes += data.length;
      if (bytes > outputLimit) stop('output_limit');
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      clearTimeout(pipeDeadline);
      signal?.removeEventListener('abort', onAbort);
    };
    child.stdout.on('data', (data: Buffer) => collect('stdout', stdout, data));
    child.stderr.on('data', (data: Buffer) => collect('stderr', stderr, data));
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', async (exitCode, exitSignal) => {
      cleanup();
      await treeStop;
      resolve({ exitCode, signal: exitSignal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'),
        timedOut: cause === 'timeout', aborted: cause === 'abort', outputLimitReached: cause === 'output_limit' });
    });
  });
}
