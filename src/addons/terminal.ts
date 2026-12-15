import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';
import { runCommand } from '../command.js';
import { pathArg, nullableInt } from './arguments.js';

export const terminal = builtin('terminal', (host, add) => {
  const { session, workspace, store, background } = host;
  if (host.commandsAllowed) add('command_run', 'Run an executable with an argument array and workspace cwd. Processes have host user permissions. Output is archived.' +
    (background && host.enabled('background') ? ' For long commands load background_start and background_status.' : ''), {
    executable: z.string().min(1), args: z.array(z.string()).max(200), cwd: pathArg, timeout_ms: nullableInt(100, 120000),
    complete_plan_items: z.array(z.string()).max(100).nullable().prefault(null).describe('Existing plan IDs whose remaining acceptance criteria this command fully verifies. Mark done only on successful exit without timeout, cancellation or output overflow. null preserves plan.'),
  }, async (a, signal) => {
    const completionIds = [...new Set(a.complete_plan_items ?? [])];
    for (const id of completionIds) {
      const item = session.state.plan.find(item => item.id === id);
      if (!item || item.status === 'cancelled') throw new HarnessError('INVALID_PLAN_ITEM', `Plan item ${id} must exist and not be cancelled; command was not run`);
    }
    const result = await runCommand(a.executable, a.args, workspace.path(a.cwd, true), a.timeout_ms ?? 30000, signal);
    const completedPlanItems = result.exitCode === 0 && !result.timedOut && !result.aborted && !result.outputLimitReached ? completionIds : [];
    if (completedPlanItems.length) {
      for (const item of session.state.plan) if (completedPlanItems.includes(item.id)) item.status = 'done';
      store.event(session.id, 'task_state', session.state);
    }
    const receipt = {...result,...(completionIds.length ? {completedPlanItems} : {})};
    // A reusable suite is command-only: replay must not complete old plan IDs.
    const {complete_plan_items: _, ...command} = a;
    // Long reproduction commands can be rerun after an edit without decoding
    // the same arguments again. A reference never represents prior success.
    if (host.tokens.count([command]) <= 128) return receipt;
    const checksRef = host.store.artifact(host.session.id, 'verification commands', JSON.stringify([command])).id;
    return { ...receipt, checksRef, reuse: 'If this command covers the required verification, pass checksRef as workspace_apply.checks to execute it again after edits.' };
  });
});
