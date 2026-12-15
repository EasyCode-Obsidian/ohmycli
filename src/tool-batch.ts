import { WORKSPACE_WRITE_TOOLS } from './prompts.js';
import type { Config } from './config.js';
import { HarnessError, type ToolCall } from './types.js';

const parallelReads = new Set([
  'file_read', 'path_stat', 'directory_list', 'file_search',
  'memory_search', 'memory_read', 'artifact_read', 'history_read',
  'changes_list', 'change_read', 'git_status', 'git_diff', 'background_list', 'background_status', 'skill_list', 'skill_read',
]);

export function validateNewCalls(calls: ToolCall[], alreadyUsed: (id: string) => boolean): void {
  const ids = new Set<string>();
  for (const call of calls) {
    if (typeof call.id !== 'string' || !call.id.trim() || ids.has(call.id)) {
      throw new HarnessError('INVALID_TOOL_CALL', 'Response contains duplicate or empty tool IDs');
    }
    if (typeof call.name !== 'string' || !call.name.trim() || typeof call.arguments !== 'string') {
      throw new HarnessError('INVALID_TOOL_CALL', 'Response contains an incomplete tool call');
    }
    if (alreadyUsed(call.id)) throw new HarnessError('DUPLICATE_TOOL_ID', 'Provider reused a previous tool ID. No operations in this batch were started.');
    ids.add(call.id);
  }
}

function signature(call: ToolCall): string {
  return `${call.name}:${call.arguments}`;
}

export class ToolFailures {
  private readonly byCall = new Map<string, number>();
  private readonly byName = new Map<string, number>();

  constructor(private readonly config: Pick<Config, 'repeatedFailureLimit'>) {}

  clear(): void {
    this.byCall.clear();
    this.byName.clear();
  }

  blocked(call: ToolCall, pendingIdentical = 0, pendingForName = 0): boolean {
    const failures = (this.byName.get(call.name) ?? 0) + pendingForName;
    const limit = this.config.repeatedFailureLimit;
    const threshold = failures >= limit * 2 ? 1 : limit;
    return (this.byCall.get(signature(call)) ?? 0) + pendingIdentical >= threshold;
  }

  canParallelize(calls: ToolCall[]): boolean {
    if (calls.length < 2) return false;
    const pendingByCall = new Map<string, number>();
    const pendingByName = new Map<string, number>();
    for (const call of calls) {
      if (!parallelReads.has(call.name)) return false;
      const key = signature(call);
      const identical = pendingByCall.get(key) ?? 0;
      const named = pendingByName.get(call.name) ?? 0;
      if (this.blocked(call, identical, named)) return false;
      pendingByCall.set(key, identical + 1);
      pendingByName.set(call.name, named + 1);
    }
    return true;
  }

  record(call: ToolCall, ok: boolean): void {
    const key = signature(call);
    if (ok) {
      if (WORKSPACE_WRITE_TOOLS.has(call.name)) this.clear();
      this.byCall.delete(key);
      this.byName.delete(call.name);
    } else {
      this.byCall.set(key, (this.byCall.get(key) ?? 0) + 1);
      this.byName.set(call.name, (this.byName.get(call.name) ?? 0) + 1);
    }
  }
}
