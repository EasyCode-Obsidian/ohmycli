export const providerKinds = ['responses', 'chat', 'claude', 'gemini'] as const;
export type ProviderKind = typeof providerKinds[number];
export type JsonObject = Record<string, unknown>;
export type SessionStatus = 'idle' | 'running' | 'interrupted' | 'failed';
export interface ScopedGuidance { path: string; hash: string; text: string; acknowledgedHash: string | null }

export interface ToolCall { id: string; name: string; arguments: string }
export interface Usage {
  reported: boolean;
  inputTokens: number;
  inputTokensComplete?: boolean;
  outputTokens: number;
  /** Subset of outputTokens, when explicitly reported by the provider. */
  reasoningTokens?: number | null;
  cachedTokens: number;
  cacheReadReported?: boolean;
  cacheWriteReported?: boolean;
  cacheWriteBreakdown?: { '5m': number; '1h': number };
  cacheWriteTokens: number;
}
export interface InferenceMode {
  speed?: 'fast' | 'ultrafast';
  served?: string | null;
  deadline?: string | null;
}
export type ReasoningDeadline = JsonObject & { type: 'reasoning_deadline'; id: string; reason: 'activated' | 'turn_start' | 'updated'; deadline: string };
export interface ModelReply {
  inference?: InferenceMode;
  text: string;
  reasoningSummary?: string;
  calls: ToolCall[];
  // Native response items are opaque. Keep phase/reasoning and tool call IDs intact.
  replay: JsonObject[];
  usage: Usage;
  firstTokenMs: number | null;
  /** Client-observed Responses stream milestones, relative to generate start. Not server compute time. */
  streamTimings?: { firstEventMs:number|null; firstTextMs:number|null; firstArgumentsMs:number|null; lastTextMs?:number|null; lastArgumentsMs?:number|null; lastContentMs:number|null; completedMs:number|null; streamEndMs:number|null;
    gaps?: {eventCount:number;contentDeltas:number;maxEventGapMs:number|null;maxContentGapMs:number|null} };
  cacheHints?: { breakpoints: 'enabled' | 'unsupported' | 'disabled'; keyEnabled: boolean; adapterAttempts: number; ttl?: '5m' | '1h' };
}
export type TurnItem =
  | { kind: 'user' | 'notice' | 'guidance'; text: string }
  | { kind: 'assistant'; reply: ModelReply }
  | { kind: 'tool'; callId: string; text: string };

export interface TaskState {
  phase: string;
  focus: string;
  handoff: string;
  plan: Array<{ id: string; text: string; status: 'todo' | 'doing' | 'done' | 'cancelled' }>;
  openQuestions: string[];
}
export interface Instruction { id: string; text: string; active: boolean; replaces: string | null }
export interface FileDependency { path: string; hash: string }
export interface Memory {
  id: string;
  sessionId: string;
  kind: 'fact' | 'hypothesis' | 'decision' | 'failure';
  text: string;
  evidence: string[];
  dependencies: FileDependency[];
  pinned: boolean;
  active: boolean;
  stale: boolean;
  createdAt: string;
}
export interface WorkingEntry {
  id: string;
  artifactId: string;
  label: string;
  excerpt: string;
  excerptOffset?: number;
  excerptComplete?: boolean;
  dependencies: FileDependency[];
  stale: boolean;
}
export interface Frame {
  reasoningDeadline?: ReasoningDeadline;
  epoch: number;
  snapshot: string;
  items: TurnItem[];
  checkpointRequested: boolean;
  checkpointReason: string;
  seenInvalidations: string[];
  budget?: ContextBudget;
  phaseCheckpointHint?: boolean;
  /** Enabled tool order is carried across checkpoints. The loader schema projects only remaining options. */
  toolNames?: string[];
  toolProfile?: 'dialogue' | 'reading';
  /** Once substantial source evidence is observed, retain the batch range schema. */
  rangeEditsEnabled?: boolean;
  /** Rules already appended to this phase; changes are new high-priority messages. */
  guidanceVersions?: Record<string, string>;
}
export interface GoalCheck { criterion: string; met: boolean; evidence: string }
export interface GoalState {
  mode: 'goal' | 'persistent';
  status: 'running' | 'paused' | 'blocked' | 'completed' | 'stopped';
  instructionIds: string[];
  deadline: string;
  steps: number;
  reviews: number;
  checks: GoalCheck[];
  reason: string;
  evidence: string[];
  tracksPlan?: boolean;
  pendingReview?: number;
  lastAttempts: string[];
  stagnant: number;
}
export interface Session {
  goal?: GoalState;
  id: string;
  title: string;
  titleState?: { mode: 'automatic'; instructionCount: number; focusHash: string };
  archived: boolean;
  status: SessionStatus;
  promptVersion: string;
  guidance: ScopedGuidance[];
  createdAt: string;
  providerIdentity: string;
  state: TaskState;
  instructions: Instruction[];
  working: WorkingEntry[];
  frame: Frame;
}
export interface Artifact {
  id: string;
  sessionId: string;
  label: string;
  text: string;
  hash: string;
  createdAt: string;
}
export interface ToolDefinition { name: string; description: string; parameters: JsonObject }
export interface ContextRequest {
  purpose?: 'review';
  reasoningDeadline?: ReasoningDeadline;
  system: string;
  snapshot: string;
  items: TurnItem[];
  tools: ToolDefinition[];
  /** Stable routing hint for provider prompt caching (session scoped). */
  cacheKey?: string;
}
export interface Provider {
  identity: string;
  kind: ProviderKind;
  generate(request: ContextRequest, onText?: (text: string) => void, signal?: AbortSignal, onSummary?: (summary: string) => void): Promise<ModelReply>;
}
export interface TurnSpeed {
  ttfsMs: number | null;
  tps: number | null;
}

export interface Metrics extends Usage {
  inference?: InferenceMode;
  runId?: string;
  turnSpeed?: TurnSpeed;
  requestedTools?: number;
  purpose?: 'title' | 'btw' | 'review';
  estimatedCost?: number | null;
  contextBreakdown?: ContextBreakdown;
  sessionId: string;
  epoch: number;
  estimatedInputTokens: number;
  fullHistoryEstimate: number;
  durationMs: number;
  firstTokenMs: number | null;
  preparationMs?: number;
  streamTimings?: ModelReply['streamTimings'];
  cache?: CacheTrace;
  cacheHints?: ModelReply['cacheHints'];
}

export interface CacheTrace {
  compared: boolean;
  systemChanged: boolean;
  toolsChanged: boolean;
  snapshotChanged: boolean;
  appendOnly: boolean;
  reusableInputTokensEstimate: number;
}

export interface ContextBreakdown {
  system: number; tools: number; required: number; working: number; history: number; total: number; softLimit: number; hardLimit: number;
  budget?: ContextBudget;
  assembly?: AssemblyTrace;
}
export type WorkPhase = 'inspect' | 'edit' | 'verify' | 'report';
export interface EvidenceDecision {
  choice: 'direct' | 'focused' | 'reuse' | 'onDemand';
  direct: number;
  focused: number | null;
  reuse: number | null;
  onDemand: number;
  budget: number;
}
export interface AssemblyTrace {
  strategy: 'classic' | 'direct' | 'focused' | 'survey' | 'on-demand' | 'dialogue' | 'document' | 'table';
  phase: WorkPhase;
  indexed: number;
  partial: boolean;
  files: number;
  references: number;
  archived: number;
  stale: number;
  decisions?: EvidenceDecision[];
}
export interface ContextBudget {
  mode: 'adaptive' | 'fixed'; minTokens: number; userMaxTokens: number;
  modelWindowTokens: number | null; modelWindowSource: 'configured' | 'default' | 'reference' | 'unknown';
  reservedTokens: number; effectiveMaxTokens: number; targetTokens: number; autoCompact: boolean; softLimitTokens: number;
  workingSetTokens: number; demandTokens: number; reason: string;
}
export interface QueuedMessage { id: string; sessionId: string; text: string; createdAt: string; status: 'pending' | 'consumed' | 'cancelled' }
export interface RunRecord {
  id: string; sessionId: string; startedAt: string; finishedAt: string | null;
  status: 'running' | 'completed' | 'interrupted' | 'failed'; error: string | null;
  inputTokens: number; outputTokens: number; toolCalls: number; durationMs: number;
  replyEventId?: number;
}
export type BackgroundStatus = 'running' | 'stopping' | 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'output_limit' | 'interrupted';
export interface BackgroundJob {
  id: string; sessionId: string; label: string; command: string; cwd: string;
  status: BackgroundStatus; startedAt: number; finishedAt: number | null; timeoutMs: number;
  exitCode: number | null; signal: string | null; error: string | null;
  stdoutRef: string | null; stderrRef: string | null;
}
export interface FileSnapshot { path: string; beforeArtifact: string | null; afterArtifact: string | null; beforeHash: string | null; afterHash: string | null }
export interface ChangeSet { id: string; sessionId: string; operation: string; files: FileSnapshot[]; createdAt: string; status: 'pending' | 'applied' | 'undone' | 'failed' | 'unchanged'; undoOf: string | null }
export type RunEvent =
  | { type: 'review'; sessionId: string }
  | { type: 'status'; sessionId: string; status: SessionStatus; message: string }
  | { type: 'user'; sessionId: string; text: string }
  | { type: 'model_start'; sessionId: string; round: number; context: ContextBreakdown }
  | { type: 'text'; sessionId: string; text: string }
  | { type: 'summary'; sessionId: string; text: string }
  | { type: 'model_end'; sessionId: string; text: string; toolCalls: number }
  | { type: 'tool_start'; sessionId: string; callId: string; name: string; arguments: string }
  | { type: 'tool_end'; sessionId: string; callId: string; name: string; ok: boolean; result: string; durationMs: number }
  | { type: 'metrics'; sessionId: string; metrics: Metrics }
  | { type: 'checkpoint'; sessionId: string; epoch: number }
  | { type: 'queued'; sessionId: string; id: string; text: string }
  | { type: 'error'; sessionId: string; message: string };

export class HarnessError extends Error {
  /** retryable: the request produced no usable output and can be re-sent unchanged (e.g. a truncated stream). */
  constructor(public code: string, message: string, public retryable = false) { super(message); this.name = 'HarnessError'; }
}
