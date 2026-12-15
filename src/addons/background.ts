import { builtin } from './native.js';
import { z } from 'zod';
import { jobElapsed } from '../background.js';
import type { BackgroundJob } from '../types.js';
import { maxBackgroundTimeoutMs } from '../config.js';
import { pathArg, nullableInt } from './arguments.js';

export const background = builtin('background', (host, add) => {
  const { background } = host;
  if (!background || !host.commandsAllowed) return;
  const sessionId = host.session.id;
  const summary = (job: BackgroundJob) => ({ id: job.id, label: job.label, status: job.status,
    elapsedMs: jobElapsed(job), timeoutMs: job.timeoutMs, exitCode: job.exitCode });

  add('background_start', 'Start a local command with an argument array and return its job ID immediately. The job continues across turns. Use background_status to check the final exit before reporting success.', {
    executable: z.string().min(1), args: z.array(z.string()).max(200), cwd: pathArg,
    label: z.string().min(1).max(100).nullable().prefault(null).describe('Short name for the Running panel, or null to use the executable name.'),
    timeout_ms: nullableInt(100, maxBackgroundTimeoutMs).prefault(null).describe('Total runtime limit. null uses the workspace default.'),
  }, a => {
    const { timeout_ms, ...spec } = a;
    const job = background.start(sessionId, { ...spec, timeoutMs: timeout_ms ?? host.config.backgroundTimeoutMs });
    return { id: job.id, status: job.status, timeoutMs: job.timeoutMs };
  });
  add('background_list', 'List active and recent background jobs started by this session, with status and elapsed time.', {
    limit: nullableInt(1, 40).prefault(null),
  }, a => background.list(sessionId, a.limit ?? 12).slice(0, a.limit ?? 12).map(summary));
  add('background_status', 'Check a same-session job. Optionally wait for it to finish. Output is a bounded tail; read completed stdoutRef or stderrRef with artifact_read.', {
    id: z.string().min(1), wait_ms: nullableInt(0, 30000).prefault(null).describe('Maximum wait for this query. null returns immediately.'),
    tail_chars: nullableInt(0, 1200).prefault(null).describe('Characters per stream. null uses 400; 0 omits output.'),
  }, async (a, signal) => {
    const job = await background.wait(a.id, sessionId, a.wait_ms ?? 0, signal);
    const stdout = background.output(job, 'stdout', a.tail_chars ?? 400);
    const stderr = background.output(job, 'stderr', a.tail_chars ?? 400);
    return { ...summary(job), ...(job.signal ? { signal: job.signal } : {}), ...(job.error ? { error: job.error } : {}),
      ...(stdout.text ? { stdout: stdout.text, stdoutTruncated: stdout.truncated } : {}),
      ...(stderr.text ? { stderr: stderr.text, stderrTruncated: stderr.truncated } : {}),
      ...(job.stdoutRef ? { stdoutRef: job.stdoutRef } : {}), ...(job.stderrRef ? { stderrRef: job.stderrRef } : {}) };
  });
  add('background_stop', 'Request cancellation of a same-session background job. Use background_status to confirm it has stopped.', {
    id: z.string().min(1),
  }, a => summary(background.stop(a.id, sessionId)));
});
