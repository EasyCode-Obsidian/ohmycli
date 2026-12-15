import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';
import { toolPreviewTokens } from '../budget.js';
import type { Memory } from '../types.js';
import { newId } from '../store.js';
import { pageNumber, pathArg, versionArg } from './arguments.js';

export const memory = builtin('memory', (host, add) => {
  const memoryDefinition = add('memory_save', 'Save a factual claim, hypothesis, decision, or failed approach. Facts require evidence. File dependencies bind the claim to current hashes; stale claims stay visibly stale. User instructions cannot be removed here.', {
    kind: z.enum(['fact', 'hypothesis', 'decision', 'failure']), text: z.string().min(1).max(12000),
    handoff: z.union([z.string().max(16000), z.literal(true)]).nullable().prefault(null).describe('Use true when text already contains the complete handoff, including next action and pending verification; checkpoints reference the same visible pinned text once. Otherwise supply a distinct handoff, or null to preserve it. Preserves plan, focus and questions.'),
    evidence: z.array(z.string()).max(30).describe('Existing artifact_... IDs returned by tools, or event:<integer> from history_read. Never insert prose or file paths. Decisions/hypotheses may use [] when no evidence ID is available; original user directives are already preserved.'), files: z.array(z.object({ path: pathArg, hash: versionArg }).strict()).max(30), pinned: z.boolean(), replaces: z.string().nullable().prefault(null),
  }, a => {
    if (a.kind === 'fact' && !a.evidence.length) throw new HarnessError('EVIDENCE_REQUIRED', 'Facts require artifact or event evidence; otherwise save a hypothesis');
    for (const id of a.evidence) {
      if (id.startsWith('artifact_')) host.store.getArtifact(host.session.id, id);
      else if (/^event:\d+$/.test(id)) host.store.getEvent(host.session.id, Number(id.slice(6)));
      else throw new HarnessError('INVALID_EVIDENCE', `Unknown evidence reference: ${id}. Use an existing artifact_... ID returned by a tool, or event:<integer> from history_read. Do not use prose or paths. For a decision/hypothesis without evidence IDs, use []; original user directives are already preserved verbatim.`);
    }
    const dependencies = a.files.map(file => {
      const hash=host.resolveVersion(file.path,file.hash);
      host.workspace.checkHash(file.path, hash);
      return { path: host.workspace.relative(file.path), hash };
    });
    const memory: Memory = { id: newId('memory'), sessionId: host.session.id, kind: a.kind, text: a.text,
      evidence: a.evidence, dependencies, pinned: a.pinned, active: true, stale: false, createdAt: new Date().toISOString() };
    host.store.transaction(() => {
      if (a.replaces) { const old = host.store.getMemory(host.session.id, a.replaces); old.active = false; host.store.saveMemory(old); }
      host.store.saveMemory(memory);
      host.store.event(host.session.id, 'memory_saved', memory);
      if (a.handoff !== null) {
        host.session.state.handoff = a.handoff === true ? a.text : a.handoff;
        host.store.event(host.session.id, 'task_state', host.session.state);
        host.store.saveSession(host.session);
      }
    });
    return {...memory,...(a.handoff !== null ? {handoffSaved:true} : {})};
  });
  // New requests share the memory body; the executor still accepts explicit
  // string handoffs from saved older calls. Native replay remains untouched.
  (memoryDefinition.parameters.properties as Record<string, unknown>).handoff = {
    anyOf: [{type:'boolean',enum:[true]}, {type:'null'}],
    description: 'true: text is also the complete continuation handoff; include next action and pending verification in text. null: preserve the current handoff. Plan, focus and questions are preserved. No separate task_update is needed just to save this handoff.',
  };
  add('memory_read', 'Read a complete memory entry by ID, including provenance and stale/superseded flags.', { id: z.string() }, a => host.store.getMemory(host.session.id, a.id));
  add('memory_search', 'Rank archived memory, tool results and events by matching ANY query term. Use short identifiers; wrap the entire query in double quotes for a literal phrase. Results are excerpts unless marked complete; short exact-label artifacts may include full text.', { query: z.string().min(1), limit: pageNumber(1, 50) }, a => {
    const results = host.store.search(host.session.id, a.query, a.limit ?? 15);
    const query = a.query.trim();
    const label = query.startsWith('"') && query.endsWith('"') ? query.slice(1, -1) : query;
    const first = results[0];
    if (first?.type !== 'artifact' || first.label.toLowerCase() !== label.toLowerCase()) return results;
    const text = host.store.boundedArtifactText(host.session.id, first.id, 16000);
    if (text === null) return results;
    const { excerpt: _, ...entry } = first;
    const expanded = [{ ...entry, text, complete: true,
      ...(first.label === 'verification commands' ? { checksRef: first.id, reuse: 'Review coverage before passing checksRef as workspace_apply.checks; every command will execute again.' } : {}) }, ...results.slice(1)];
    return host.tokens.count({ok:true,data:expanded}) <= toolPreviewTokens(host.config) * 2 - 100 ? expanded : results;
  });
  add('memory_retire', 'Mark a model-written memory superseded. Does not remove original user instructions or delete evidence.', { id: z.string(), reason: z.string().min(1) }, a => {
    const memory = host.store.getMemory(host.session.id, a.id);
    memory.active = false;
    host.store.saveMemory(memory);
    host.store.event(host.session.id, 'memory_retired', { id: a.id, reason: a.reason });
    return memory;
  });
});
