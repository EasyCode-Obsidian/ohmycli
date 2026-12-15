import { builtin } from './native.js';
import { z } from 'zod';
import { runCommand } from '../command.js';
import { pathArg } from './arguments.js';

export const git = builtin('git', (host, add) => {
  const w = host.workspace;
  add('git_status', 'Inspect Git status without modifying the index. Returns an error if the workspace is not a Git repository.', {}, (_a, signal) => runCommand('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--short', '--branch'], w.root, 15000, signal));
  add('git_diff', 'Read Git changes with external diff drivers and text conversion disabled.', { path: pathArg.nullable(), staged: z.boolean() }, (a, signal) => {
    const paths = a.path ? [w.relative(a.path)] : [];
    return runCommand('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'diff', '--no-ext-diff', '--no-textconv', ...(a.staged ? ['--cached'] : []), '--', ...paths], w.root, 15000, signal);
  });
});
