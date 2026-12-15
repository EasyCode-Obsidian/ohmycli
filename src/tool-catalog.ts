import { initialToolNames } from './prompts.js';
import type { Session, ToolDefinition } from './types.js';
import type { Workspace } from './workspace.js';

type SchemaBranch = { type?: string; properties?: Record<string, unknown>; anyOf?: SchemaBranch[] };
type EditBranch = { type: 'null' } | { type: 'array'; items: SchemaBranch };
type ApplyProperties = {
  task_state: { anyOf: SchemaBranch[] };
  files: { items: { properties: { edits: { anyOf: EditBranch[]; description?: string } } } };
};

function applySchema(tool: ToolDefinition, compactPlan: boolean, rangeEdits: boolean): ToolDefinition {
  const parameters = structuredClone(tool.parameters);
  const { task_state: state, files } = parameters.properties as ApplyProperties;
  state.anyOf = state.anyOf.flatMap(branch => branch.anyOf ?? [branch])
    .filter(branch => branch.type === 'null' || Boolean(branch.properties?.phase) !== compactPlan);
  if (!rangeEdits) {
    const edits = files.items.properties.edits;
    const array = edits.anyOf.find(branch => branch.type === 'array');
    if (array?.items.anyOf?.[0]) {
      array.items = array.items.anyOf[0];
      delete edits.description;
    }
  }
  return { ...tool, parameters };
}

export function loaderParameters(tool: ToolDefinition, include: (name: string) => boolean) {
  const parameters = structuredClone(tool.parameters);
  const { names } = parameters.properties as { names: { items: { enum: string[] }; maxItems: number } };
  names.items.enum = names.items.enum.filter(include);
  names.maxItems = names.items.enum.length;
  return names.maxItems ? parameters : null;
}

function loaderSchema(tool: ToolDefinition, enabled: Set<string>, available: Map<string, ToolDefinition>): ToolDefinition[] {
  const parameters = loaderParameters(tool, name => !enabled.has(name) && available.has(name));
  if (!parameters) return [];
  return [{ ...tool, description: 'Enable only tools listed here that are not yet available. Tools already present in this request can be called directly, including across checkpoints. Batch loading with independent reads.', parameters }];
}

function needsRangeEdits(session: Session): boolean {
  const task = session.instructions.findLast(instruction => instruction.active)?.text ?? '';
  return session.working.some(entry => !entry.stale && entry.excerpt.length >= 1000
    && entry.dependencies.some(dependency => /\.(?:[cm]?[jt]sx?|py)$/.test(dependency.path) || task.includes(dependency.path))
    && entry.excerpt.split('\n', 16).length >= 16);
}

export class ToolCatalog {
  private previous?: { tools: ToolDefinition[]; key: string; selected: ToolDefinition[] };

  project(session: Session, tools: ToolDefinition[], workspace: Workspace): ToolDefinition[] {
    const { frame, state } = session;
    if (!frame.rangeEditsEnabled && needsRangeEdits(session)) frame.rangeEditsEnabled = true;
    const available = new Map(tools.map(tool => [tool.name, tool]));
    const enabled = new Set(frame.toolNames?.filter(name => available.has(name)) ?? initialToolNames([...available.keys()], workspace.isGitRepository()));
    for (const name of ['workspace_apply', 'command_run', 'skill_list', 'mcp_tools']) {
      if (!frame.toolProfile && available.has(name)) enabled.add(name);
    }
    frame.toolNames = [...enabled];
    const compactPlan = state.phase === 'start' && !!state.focus && !state.handoff && !state.openQuestions.length;
    const rangeEdits = Boolean(frame.rangeEditsEnabled);
    const key = `${frame.toolNames.join('\0')}:${rangeEdits}:${compactPlan}`;
    if (this.previous?.tools === tools && this.previous.key === key) return this.previous.selected;
    const selected: ToolDefinition[] = [];
    for (const name of enabled) {
      const tool = available.get(name);
      if (!tool) continue;
      if (name === 'workspace_apply') selected.push(applySchema(tool, compactPlan, rangeEdits));
      else if (name === 'tools_enable') selected.push(...loaderSchema(tool, enabled, available));
      else selected.push(tool);
    }
    this.previous = { tools, key, selected };
    return selected;
  }
}
