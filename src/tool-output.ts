import type { TokenCounter } from './tokens.js';
import type { TurnItem } from './types.js';
import { reuseOverlap } from './read-overlap.js';

type Result = Record<string, unknown>;

export function repeatedLineRuns(text: string): Array<[string, number]> {
  const runs: Array<[string, number]> = [];
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const last = runs.at(-1);
    if (last?.[0] === line) last[1]++;
    else runs.push([line, 1]);
  }
  return runs;
}
const object = (value: unknown): Result | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Result : null;

/** A character cursor must never skip half of a UTF-16 surrogate pair. */
export function prefix(text: string, length: number): string {
  const end = Math.min(text.length, length);
  return text.slice(0, end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!) ? end - 1 : end);
}

function verificationLog(text: string, failed: boolean): {text:string; omitted:number} {
  if (text.length <= 500) return {text,omitted:0};
  if (!failed) {
    let start = text.length - 500;
    if (/[\uDC00-\uDFFF]/.test(text[start]!) && /[\uD800-\uDBFF]/.test(text[start-1]!)) start++;
    return {text:text.slice(start),omitted:start};
  }
  const marker = '\n[... archived output omitted ...]\n';
  const retained = 500 - marker.length;
  const head = prefix(text,Math.ceil(retained / 2));
  let start = text.length - Math.floor(retained / 2);
  if (/[\uDC00-\uDFFF]/.test(text[start]!)) start++;
  const tail = text.slice(start);
  return {text:head+marker+tail,omitted:text.length-head.length-tail.length};
}

/** Preserve structured review evidence when a batch of diffs exceeds the inline budget. */
function fitApplyReceipt(view: Result, input: Result | null, tokens: TokenCounter, budget: number): Result | null {
  const data = object(view.data);
  if (!data || !Array.isArray(data.files) || data.files.length < 2 || !Array.isArray(data.checks)) return null;
  const requested = view.ok === true && data.verification === 'passed' ? input?.files : null;
  const files = (data.files as Result[]).map((file, index): Result => {
    const request = Array.isArray(requested) ? object(requested[index]) : null;
    if (file.matchesRequestedContent !== true || file.changedDuringChecks
      || typeof file.diff !== 'string' || !request) return file;
    const { diff: _, diffTruncated: __, ...receipt } = file;
    // The full replacement or exact edits are already in the parent call.
    // Keep the full diff in the result artifact for independent review.
    if (typeof request.content === 'string') return { ...receipt, contentFromCall: true, diffArchived: true };
    const edits = request.edits;
    return Array.isArray(edits) && edits.length && edits.every(edit => typeof object(edit)?.old_text === 'string')
      ? { ...receipt, diffFromEdits: true }
      : file;
  });
  const maxDiff = Math.min(budget * 8, Math.max(...files.map(file => typeof file.diff === 'string' ? file.diff.length : 0)));
  const withDiffs = (characters: number) => files.map(file => {
    if (typeof file.diff !== 'string' || file.diff.length <= characters) return file;
    const { diff, ...receipt } = file;
    return { ...receipt, ...(characters ? { diff: prefix(diff, characters) } : {}), diffTruncated: true };
  });
  const projected = fit(tokens, budget, maxDiff, characters => ({ ...view, data: { ...data, files: withDiffs(characters) } }));
  if (projected) return projected;

  // Keep check outcomes even when the diffs and log excerpts cannot fit.
  const checks = (data.checks as Result[]).map(({ stdout, stderr, logExcerpt, ...status }) => {
    return { ...status, ...(stdout || stderr || logExcerpt ? { logsArchived: true } : {}) };
  });
  const diagnosed = (data.checks as Result[]).map(({ stdout, stderr, ...check }, index) => {
    const status = checks[index]!;
    const failed = check.exitCode !== 0 || check.timedOut || check.aborted || check.outputLimitReached;
    const excerpt = typeof stderr === 'string' && stderr ? { stderr: prefix(stderr, 192) }
      : typeof stdout === 'string' && stdout ? { stdout: prefix(stdout, 192) } : {};
    return failed ? { ...status, ...excerpt } : status;
  });
  const summaries = withDiffs(0);
  const allFilesMatch = files.every(file => file.matchesRequestedContent === true && !file.changedDuringChecks);
  const summary = (checkStatus: typeof checks) => fit(tokens, budget, summaries.length, count => ({ ...view, data: {
    ...data, files: summaries.slice(0, count), checks: checkStatus, allFilesMatch,
    ...(count < summaries.length ? { filesOmitted: summaries.length - count } : {}),
  }, ...(count < summaries.length ? { truncated: true } : {}) }));
  const fullHashes = summary(diagnosed);
  if (fullHashes && !fullHashes.truncated) return fullHashes;
  // When a clean batch is tight on space, keep each file's outcome and short
  // version instead of omitting files. Full hashes remain in the result artifact.
  if (view.ok === true && data.verification === 'passed' && allFilesMatch && summaries.every(file => typeof file.versionRef === 'string')) {
    const compact = { ...view, data: { ...data,
      files: summaries.map(({hash: _, ...file}) => file), checks: diagnosed, allFilesMatch, hashesArchived: true,
    } };
    if (tokens.count(compact) <= budget) return compact;
  }
  return fullHashes ?? summary(checks);
}

export function fit<T extends Result>(tokens: TokenCounter, budget: number, maximum: number, make: (size: number) => T): T | null {
  let lowCount = tokens.count(make(0));
  if (lowCount > budget) return null;
  let low = 0, high = maximum;
  const upper = make(high);
  let highCount = tokens.count(upper);
  if (highCount <= budget) return upper;
  // A few density-guided probes locate the budget boundary without repeatedly
  // encoding half a page. Fall back to bisection for uneven token density.
  let probes = 0;
  while (low < high) {
    const middle = probes++ < 3 && highCount > lowCount
      ? Math.max(low + 1, Math.min(high, Math.round(low + (high - low) * (budget - lowCount) / (highCount - lowCount))))
      : Math.ceil((low + high) / 2);
    const count = tokens.count(make(middle));
    if (count <= budget) { low = middle; lowCount = count; }
    else { high = middle - 1; highCount = count; }
  }
  const result = make(low);
  return tokens.count(result) <= budget ? result : null;
}

export function matchesPreloadedText(entry: Result, text: string): boolean {
  if (typeof entry.content === 'string') return entry.content === text;
  if (entry.encoding !== 'consecutive-line-runs' || !Array.isArray(entry.runs)) return false;
  let offset = 0;
  for (const run of entry.runs) {
    if (!Array.isArray(run) || typeof run[0] !== 'string' || !run[0].length || !Number.isSafeInteger(run[1]) || run[1] < 1) return false;
    const length = run[0].length * run[1];
    if (length > text.length - offset || text.slice(offset, offset + length) !== run[0].repeat(run[1])) return false;
    offset += length;
  }
  return offset === text.length;
}

/** Only reference bytes that are still present in the current native conversation. */
function reuseRead(result: Result, items: TurnItem[], tokens: TokenCounter): Result {
  const data = object(result.data);
  if (!data || typeof data.content !== 'string' || !data.content) return result;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'notice' && item.text.startsWith('Harness file evidence')) {
      try {
        const entries = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1)) as Result[];
        const read = entries.find(entry => entry.complete === true && !entry.numericRows
          && entry.path === data.path && entry.hash === data.hash
          && data.startLine === 1 && data.endLine === data.totalLines && data.offset === 0 && data.nextOffset === null
          && matchesPreloadedText(entry, data.content as string));
        if (read) {
          const {content: _, ...metadata} = data;
          const reference = {...result,data:{...metadata,unchanged:true,contentFrom:{artifactId:read.artifactId,source:'Complete preloaded file evidence still visible in this conversation.'}}};
          if (tokens.count(reference) < tokens.count(result)) return reference;
        }
      } catch { /* Only complete structured preload evidence can supply bytes. */ }
      continue;
    }
    const automaticSearch = item.kind === 'notice' && item.text.startsWith('Harness search evidence.');
    if (item.kind !== 'tool' && !automaticSearch) continue;
    let previous: Result;
    try { previous = JSON.parse(automaticSearch ? item.text.slice(item.text.indexOf('\n') + 1) : item.text) as Result; } catch { continue; }
    const read = object(previous.data);
    const source = object(read?.source);
    if (previous.ok === true && !previous.truncated && !previous.archived && typeof previous.artifactId === 'string'
      && source?.complete === true && source.path === data.path && source.hash === data.hash && source.content === data.content
      && data.startLine === 1 && data.endLine === data.totalLines && data.offset === 0 && data.nextOffset === null) {
      const {content: _, ...metadata} = data;
      const reference = {...result,data:{...metadata,unchanged:true,contentFrom:{...(item.kind === 'tool' ? {callId:item.callId} : {}),artifactId:previous.artifactId,
        source:'Complete file_search source still visible in this conversation; current bytes rechecked.'}}};
      if (tokens.count(reference) < tokens.count(result)) return reference;
    }
    if (item.kind !== 'tool' || previous.ok !== true || !read || typeof read.content !== 'string' || !read.content || !data.content.startsWith(read.content)) continue;
    if ((read.requestedCharacters ?? read.content.length) !== data.content.length) continue;
    if (['path', 'hash', 'startLine', 'endLine', 'offset'].some(key => read[key] !== data[key])) continue;
    const { content: _, ...metadata } = data;
    const reference = { ...result, ...(previous.truncated ? { truncated: true } : {}), data: { ...metadata, nextOffset: read.nextOffset,
      unchanged: true, contentFrom: { callId: item.callId, artifactId: previous.artifactId } } };
    return tokens.count(reference) < tokens.count(result) ? reference : result;
  }
  return result;
}

/** Keep complete evidence in storage; give the model useful, valid JSON rather than a cut JSON string. */
export function toolOutput(name: string, result: Result, artifactId: string, tokens: TokenCounter, budget: number, input: unknown, items: TurnItem[], hybrid = true): string {
  const data = object(result.data);
  const envelope = (value: Result, truncated = false): Result => ({ ...result, data: value, artifactId, ...(truncated ? { truncated: true } : {}) });
  let view: Result = { ...result, artifactId };
  if (name === 'web_search' && data && Array.isArray(data.sources)) {
    const sources = data.sources as Result[];
    const visible = sources.slice(0, data.mode === 'research' ? 8 : 6).map(source => {
      if (source.origin) return { ...source, snippet: undefined };
      return { ...source, snippet: prefix(String(source.snippet ?? ''), 260) };
    });
    view = envelope({ ...data, sources: visible, ...(visible.length < sources.length
      ? { remaining: sources.length - visible.length, next: 'Use artifact_read for remaining index results.' } : {}) });
  }
  let applyInput: Result | null = null;
  // Search coverage is always freshly computed. Only its optional full source
  // can reference an unchanged complete source notice still in this frame.
  const source = object(data?.source);
  if (name === 'file_search' && result.ok === true && source?.complete === true && typeof source.content === 'string') {
    for (let i=items.length-1;i>=0;i--) {
      const item=items[i]!;
      if(item.kind==='notice'&&item.text.startsWith('Harness file evidence')) {
        try {
          const entries=JSON.parse(item.text.slice(item.text.indexOf(String.fromCharCode(10))+1)) as Result[];
          const old=entries.find(entry=>entry.complete===true&&typeof entry.artifactId==='string'
            &&entry.path===source.path&&entry.hash===source.hash&&matchesPreloadedText(entry,source.content as string));
          if(old) {
            const {content:_,...metadata}=source;
            const reference={...view,data:{...data,source:{...metadata,unchanged:true,contentFrom:{artifactId:old.artifactId,
              source:'Complete preloaded file evidence still visible in this conversation.'}}}};
            if(tokens.count(reference)<tokens.count(view))view=reference;
            break;
          }
        } catch { /* Partial or reference-only notices cannot supply bytes. */ }
        continue;
      }
      if(item.kind==='tool') {
        try {
          const previous=JSON.parse(item.text),old=previous.data;
          if(previous.ok===true&&!previous.truncated&&!previous.archived&&typeof previous.artifactId==='string'
            &&old?.path===source.path&&old.hash===source.hash&&old.content===source.content
            &&old.startLine===1&&old.endLine===old.totalLines&&old.offset===0&&old.nextOffset===null) {
            const {content:_,...metadata}=source;
            const reference={...view,data:{...data,source:{...metadata,unchanged:true,contentFrom:{callId:item.callId,artifactId:previous.artifactId,
              source:'Complete file_read source still visible in this conversation; current bytes rechecked.'}}}};
            if(tokens.count(reference)<tokens.count(view))view=reference;
            break;
          }
        } catch { /* Partial reads and reference-only receipts cannot supply source bytes. */ }
        continue;
      }
      if(item.kind!=='notice'||!item.text.startsWith('Harness search evidence.'))continue;
      try {
        const previous=JSON.parse(item.text.slice(item.text.indexOf('\n')+1)),old=previous.data?.source;
        if(previous.ok!==true||previous.truncated||previous.archived||typeof previous.artifactId!=='string'
          ||old?.complete!==true||old.path!==source.path||old.hash!==source.hash||old.content!==source.content)continue;
        const {content:_,...metadata}=source;
        const reference={...view,data:{...data,source:{...metadata,unchanged:true,contentFrom:{artifactId:previous.artifactId,
          source:'Complete automatic search source still visible in this conversation; current bytes rechecked.'}}}};
        if(tokens.count(reference)<tokens.count(view))view=reference;
        break;
      } catch { /* Only complete structured source can replace repeated bytes. */ }
    }
  }
  // Exact-label search can supply one complete short artifact without a second
  // model round. Never promote a clipped excerpt to complete evidence.
  if (name === 'memory_search' && result.ok === true && Array.isArray(result.data)
    && object(result.data[0])?.complete === true && typeof object(result.data[0])?.text === 'string'
    && tokens.count(view) <= budget * 2) budget *= 2;
  // Zod's message is already a JSON issue list. Avoid sending a second,
  // escaped JSON layer while preserving every issue field and full archive.
  const error = object(result.error);
  if (result.ok === false && error?.code === 'INVALID_ARGUMENTS' && typeof error.message === 'string') {
    try {
      const issues: unknown = JSON.parse(error.message);
      if (Array.isArray(issues) && issues.length && issues.every(issue => object(issue) && Array.isArray(issue.path) && typeof issue.message === 'string')) {
        const {message: _, ...metadata} = error;
        const paths = [...new Set(issues.map(issue => issue.path.length ? issue.path.join('.') : '(root)'))];
        const compact = {...view, error:{...metadata,message:'Invalid arguments at '+paths.join(', ')+'. See issues for constraints.',issues}};
        if (tokens.count(compact) < tokens.count(view)) view = compact;
      }
    } catch { /* Non-JSON errors keep their original message. */ }
  }
  // Complete source pages with line landmarks can avoid a second read before a
  // range edit. Keep ordinary documents at the normal budget.
  if (name === 'file_read' && result.ok === true && data?.offset === 0 && data.nextOffset === null
    && Array.isArray(data.lineLandmarks) && data.lineLandmarks.length > 0
    && typeof data.content === 'string' && data.content.length <= 20000
    && JSON.stringify(view).length <= budget * 16 && tokens.count(view) <= budget * 2) budget *= 2;
  // Avoid tokenizing megabytes of logs merely to decide to produce a small excerpt.
  const tooLarge = (value: Result): boolean => JSON.stringify(value).length > budget * 8 || tokens.count(value) > budget;
  if (name === 'file_read' && result.ok === true) {
    view = reuseRead(view, items, tokens);
    if (hybrid && !object(view.data)?.unchanged) view = reuseOverlap(view, items, tokens, budget);
  }
  // Complete repetitive logs can fit losslessly where a raw receipt is clipped.
  // Paged and scoped reads keep their original representation and cursor.
  if (name === 'file_read' && result.ok === true && !object(view.data)?.unchanged
    && typeof data?.path === 'string' && /[.](?:log|txt)$/i.test(data.path)
    && data.startLine === 1 && data.endLine === data.totalLines && data.offset === 0 && data.nextOffset === null
    && typeof data.content === 'string' && data.content.length >= 2048 && data.content.length <= 20000
    && (data.content.length > 6000 || tooLarge(view))) {
    const {content, ...metadata} = data;
    const encoded = envelope({...metadata,encoding:'consecutive-line-runs',runs:repeatedLineRuns(content),
      decoding:'Ordered [exact line including newline, count] pairs. Expand and concatenate to reconstruct the complete file; no lines omitted.'});
    const cost = tokens.count(encoded);
    if (cost <= budget && cost + 80 < tokens.count(view)) view = encoded;
  }
  // The arguments already contain these values verbatim in the native tool chain.
  if (result.ok === true && data) {
    if (name === 'task_update') view = envelope({ saved: true, phase: data.phase, planItems: Array.isArray(data.plan) ? data.plan.length : 0 });
    if (name === 'memory_save') view = envelope({ id: data.id, kind: data.kind, pinned: data.pinned, active: data.active, stale: data.stale, ...(data.handoffSaved ? {handoffSaved:true} : {}) });
    if (name === 'context_checkpoint') view = envelope({ checkpointScheduled: data.checkpointScheduled });
  }
  if (name === 'workspace_apply' && data && Array.isArray(data.checks)) {
    const parent = items.findLast(item => item.kind === 'assistant');
    if (parent?.kind === 'assistant') {
      const serialized = JSON.stringify(input);
      const visible = parent.reply.calls.some(call => {
        if (call.name !== name) return false;
        try { return call.arguments === serialized || JSON.stringify(JSON.parse(call.arguments)) === serialized; }
        catch { return false; }
      });
      if (visible) applyInput = object(input);
    }
    view = envelope({ ...data, ...(Array.isArray(applyInput?.checks) && data.checks.length ? {checksFromCall:true} : {}), checks: data.checks.map(value => {
      const check = object(value)!;
      const stdout = typeof check.stdout === 'string' ? check.stdout : '';
      const stderr = typeof check.stderr === 'string' ? check.stderr : '';
      const failed = check.exitCode !== 0 || !!check.timedOut || !!check.aborted || !!check.outputLimitReached;
      const out = verificationLog(stdout,failed), err = verificationLog(stderr,failed);
      return { ...check, stdout: out.text, stderr: err.text,
        ...(out.omitted || err.omitted ? { logExcerpt: { stdoutOmittedCharacters: out.omitted, stderrOmittedCharacters: err.omitted } } : {}) };
    }) });
  }
  if (tooLarge(view) && data && !object(view.data)?.unchanged) {
    if (name === 'workspace_apply' && Array.isArray(object(view.data)?.files)) {
      const current = object(view.data)!;
      const files = current.files as Result[];
      view = fitApplyReceipt(view, applyInput, tokens, budget) ?? envelope({ ...current, files: files.map(file => {
        if (typeof file.diff !== 'string') return file;
        const diff = tokens.clip(file.diff, Math.max(64, Math.floor(budget / (files.length + 3))));
        return { ...file, diff, diffTruncated: file.diffTruncated === true || diff !== file.diff };
      }) });
    }
    if ((name === 'file_read' || name === 'artifact_read') && typeof data[name === 'file_read' ? 'content' : 'text'] === 'string') {
      const key = name === 'file_read' ? 'content' : 'text';
      const text = data[key] as string;
      const offset = typeof data.offset === 'number' ? data.offset : 0;
      const projected = fit(tokens, budget, Math.min(text.length, budget * 8), size => {
        const content = prefix(text, size);
        return envelope({ ...data, [key]: content, ...(key === 'content' ? { requestedCharacters: text.length } : {}), nextOffset: content.length < text.length ? offset + content.length : data.nextOffset }, true);
      });
      if (projected && String(object(projected.data)?.[key] ?? '').length) view = projected;
    } else if (['command_run', 'git_status', 'git_diff'].includes(name) && typeof data.stdout === 'string' && typeof data.stderr === 'string') {
      const stdout = data.stdout, stderr = data.stderr;
      const excerpt = (text: string, size: number): string => {
        if (text.length <= size) return text;
        const head = prefix(text, Math.floor(size / 2));
        let start = Math.max(head.length, text.length - Math.floor(size / 2));
        if (start > 0 && /[\uD800-\uDBFF]/.test(text[start - 1]!)) start++;
        return head + '\n[... archived output omitted ...]\n' + text.slice(start);
      };
      const projected = fit(tokens, budget, budget * 8, size => {
        const errSize = Math.min(stderr.length, stdout ? Math.floor(size / 2) : size);
        return envelope({ ...data, stdout: excerpt(stdout, size - errSize), stderr: excerpt(stderr, errSize), stdoutCharacters: stdout.length, stderrCharacters: stderr.length }, true);
      });
      if (projected) view = projected;
    } else if (name === 'file_search' || name === 'directory_list') {
      const key = name === 'file_search' ? 'matches' : 'entries';
      const entries = data[key];
      if (Array.isArray(entries)) {
        const args = object(input);
        const offset = typeof args?.offset === 'number' ? args.offset : 0;
        const projected = fit(tokens, budget, entries.length, size => envelope({ ...data, [key]: entries.slice(0, size), nextOffset: size < entries.length ? offset + size : data.nextOffset }, true));
        if (projected && (object(projected.data)?.[key] as unknown[]).length) view = projected;
      }
    }
  }
  // A fitted excerpt may use many characters per token. Keep its structured
  // status/reference fields when it fits; bound the exact-count work first.
  if (JSON.stringify(view).length > budget * 16 || tokens.count(view) > budget) {
    const text = JSON.stringify(result);
    view = fit(tokens, budget, Math.min(text.length, budget * 8), size => ({ ok: result.ok, artifactId, truncated: true, characters: text.length,
      ...(result.error ? { error: result.error } : {}), preview: prefix(text, size), next: 'artifact_read returns the complete result.' }))
      ?? { ok: result.ok, artifactId, truncated: true, next: 'artifact_read returns the complete result, including any error.' };
  }
  return JSON.stringify(view);
}
