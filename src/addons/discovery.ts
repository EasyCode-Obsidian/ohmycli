import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';
import { GIT_TOOLS } from '../prompts.js';
import { webTools } from '../web/policy.js';

export const discovery = builtin('discovery', (host, add) => {
  if (host.hasDiscoverableTools) add('tools_discover', 'Find installed tools by task or keyword and enable matches. Does not execute them.', { query: z.string().trim().min(1).max(256) }, ({ query }) => host.discover(query));
  const git = host.workspace.isGitRepository();
  // Git tools only fail outside a repository, so they are not offered there.
  const optional = host.nativeNames().filter(name => !GIT_TOOLS.has(name) || git);
  if (!optional.length) return;
  const apply = optional.includes('workspace_apply') ? ' workspace_apply can save task_state with decided edits.' : '';
  add('tools_enable', 'Load optional tools by name for your next response. Batch this with independent reads when the need is known.' + apply + ' Load task_update for standalone planning, or memory tools and individual operations when needed. Enabled tools remain available.', {
    names: z.array(z.enum(optional as [string, ...string[]])).min(1).max(optional.length),
  }, a => {
    if (host.webMode === 'off' && a.names.some(name => webTools.has(name))) throw new HarnessError('WEB_DISABLED', 'Web search is disabled.');
    // Continuation commonly needs both a reusable memory and execution state.
    // Load their schemas together, preserving enabled tool order, without
    // executing either operation or loading every optional tool.
    const names = a.names.some(name => name === 'memory_save' || name === 'task_update')
      ? [...new Set([...a.names, 'memory_save', 'task_update'])] : a.names;
    return { enabled: host.enable(names), available: host.session.frame.toolNames };
  });
});
