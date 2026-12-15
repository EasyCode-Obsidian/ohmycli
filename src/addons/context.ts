import { builtin } from './native.js';
import { z } from 'zod';
import { toolPreviewTokens } from '../budget.js';
import { textPage, pageNumber } from './arguments.js';

export const context = builtin('context', (host, add) => {
  add('artifact_read', 'Read archived evidence by character offset. Use returned nextOffset to recover an entire result.', {
    id: z.string(), offset: pageNumber(0, 100000000), limit: pageNumber(1, 16000),
  }, a => {
    const artifact = host.store.getArtifact(host.session.id, a.id);
    const page = textPage(artifact.text,a.offset ?? 0,a.limit ?? 4000);
    const offset = page.offset;
    // Fit the actual receipt in toolOutput; a fixed reserve can split a
    // complete command suite even when its full page fits the same budget.
    const text = page.text;
    const source = host.session.working.find(entry => entry.artifactId === artifact.id && entry.dependencies.length === 1);
    const range = source && /[.]py:(\d+)-(\d+)$/.exec(artifact.label);
    const lineLandmarks: Array<{line:number;text:string}> = [];
    if (range && source!.dependencies[0]!.path.endsWith('.py') && artifact.text.length <= 20000) {
      const lines = artifact.text.split('\n');
      const allowance = Math.min(200, Math.floor(toolPreviewTokens(host.config) / 5));
      for (let index = 0; index < lines.length; index++) {
        if (!/^(?:async[ \t]+)?(?:def|class)[ \t]+/.test(lines[index]!)) continue;
        // Exact declaration and following line, not a parsed block boundary.
        for (const at of [index,index+1]) {
          const value = lines[at];
          if (value === undefined || value.length > 160) continue;
          const next = {line:Number(range[1])+at,text:value};
          if (lineLandmarks.some(mark=>mark.line===next.line)) continue;
          if (lineLandmarks.length >= 12 || host.tokens.count([...lineLandmarks,next]) > allowance) break;
          lineLandmarks.push(next);
        }
        if (lineLandmarks.length >= 12) break;
      }
    }
    return { id: artifact.id, label: artifact.label, hash: artifact.hash, text, offset, totalCharacters: artifact.text.length, nextOffset: offset + text.length < artifact.text.length ? offset + text.length : null,
      ...(lineLandmarks.length ? {lineLandmarks,landmarkScope:'Partial verbatim file-line index of this archived version, independent of character pagination; not parsed block boundaries or current-file evidence.'} : {}),
      ...(artifact.label === 'verification commands' ? { checksRef: artifact.id, reuse: 'After reviewing coverage, pass checksRef as workspace_apply.checks to rerun this exact suite against current files.' } : {}) };
  });
  add('history_read', 'Read original events. id=null lists events after the cursor; use returned IDs to read exact records.', {
    id: pageNumber(1, Number.MAX_SAFE_INTEGER), after: pageNumber(0, Number.MAX_SAFE_INTEGER), limit: pageNumber(1, 50),
  }, a => a.id !== null ? host.store.getEvent(host.session.id, a.id) : host.store.events(host.session.id, a.after ?? 0, a.limit ?? 20));
  add('context_checkpoint', 'Finish a reasoning phase and rebuild a smaller context AFTER all current tool calls complete. Save important decisions/failures first. Native reasoning from the old phase is archived; handoff must be sufficient to continue.', {
    reason: z.string().min(1).max(1000), handoff: z.string().min(1).max(16000),
  }, a => {
    host.session.state.handoff = a.handoff;
    host.session.frame.checkpointRequested = true;
    host.session.frame.checkpointReason = a.reason;
    return { checkpointScheduled: true, handoff: a.handoff };
  });
  add('context_release', 'Release working material from the next phase. Current transcript stays intact; archived evidence remains readable.', { working_ids: z.array(z.string()).min(1).max(100) }, a => {
    const ids = new Set(a.working_ids);
    const released = host.session.working.filter(w => ids.has(w.id)).map(w => w.id);
    host.session.working = host.session.working.filter(w => !ids.has(w.id));
    return { released };
  });
});
