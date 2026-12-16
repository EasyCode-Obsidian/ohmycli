import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Artifact, BackgroundJob, ChangeSet, Memory, Metrics, QueuedMessage, RunRecord, Session, TurnItem } from './types.js';
import { HarnessError } from './types.js';
import { DATABASE_VERSION } from './version.js';
import { searchTerms, relevance, searchExcerpt } from './retrieval.js';
import { ensureScopeDirectory, scopePaths, stateDirectory, type ScopePaths, type StorageScope } from './scopes.js';

export const digest = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
export const initialSessionTitle = (text: string): string => Array.from(text.replace(/\s+/g, ' ')).slice(0, 60).join('');
// Preserve all UUID bits while reducing repeated model-visible reference text.
export const newId = (prefix: string): string => `${prefix}_${Buffer.from(randomUUID().replaceAll('-', ''), 'hex').toString('base64url')}`;
const now = (): string => new Date().toISOString();

export interface Event { id: number; kind: string; data: unknown; createdAt: string }
export interface ConversationEvent extends Event { estimatedTokens?: number; modelDurationMs?: number; runDurationMs?: number; runToolCalls?: number; turnSpeed?: Metrics['turnSpeed'] }
export interface BtwTurn { question: string; answer: string }
interface SearchHit { type: string; id: string; label: string; excerpt: string }
type SearchSource = Omit<SearchHit, 'excerpt'> & { text: string };

export class Store {
  readonly db: DatabaseSync;
  readonly root: string;
  readonly directory: string;
  readonly locations: ScopePaths;
  readonly scope: StorageScope;
  constructor(root: string, options: { scope?: StorageScope; userDirectory?: string } = {}) {
    this.locations = scopePaths(root, options.userDirectory);
    this.root = this.locations.workspace;
    this.scope = options.scope ?? 'project';
    this.directory = stateDirectory(this.locations, this.scope);
    // Both scopes mutate the same workspace and share its writer lock and settings.
    ensureScopeDirectory(this.locations.project);
    if (this.scope === 'user') {
      ensureScopeDirectory(this.locations.user);
      ensureScopeDirectory(dirname(this.directory));
      ensureScopeDirectory(this.directory);
    }
    const dbPath = join(this.directory, 'state.db');
    const dbFile = lstatSync(dbPath, { throwIfNoEntry: false });
    if (dbFile && !dbFile.isFile()) throw new HarnessError('UNSAFE_STATE_PATH', 'Database must be a regular file');
    this.db = new DatabaseSync(dbPath);
    const existingVersion = Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
    if (existingVersion > DATABASE_VERSION) { this.db.close(); throw new HarnessError('DATABASE_TOO_NEW', 'This workspace was opened by a newer ohmycli version'); }
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id),
        kind TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, estimated_tokens INTEGER NOT NULL DEFAULT 0,
        metric_id INTEGER REFERENCES metrics(id)
      );
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id, id);
      CREATE TABLE IF NOT EXISTS addon_views (event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS btw_turns (
        id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        question TEXT NOT NULL, answer TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS btw_session ON btw_turns(session_id, id);
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), label TEXT NOT NULL,
        text TEXT NOT NULL, hash TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifacts_session ON artifacts(session_id);
      CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS memories_session ON memories(session_id);
      CREATE TABLE IF NOT EXISTS tool_runs (
        session_id TEXT NOT NULL REFERENCES sessions(id), call_id TEXT NOT NULL, status TEXT NOT NULL,
        name TEXT NOT NULL, arguments TEXT NOT NULL, result TEXT, PRIMARY KEY(session_id, call_id)
      );
      CREATE TABLE IF NOT EXISTS metrics (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS message_queue (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), text TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS queue_session ON message_queue(session_id,status);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS goal_interrupts (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, action TEXT NOT NULL CHECK(action IN ('pause', 'stop'))
      );
      CREATE TABLE IF NOT EXISTS background_jobs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS background_jobs_session ON background_jobs(session_id);
      CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS changes_session ON changes(session_id);
    `);
    const columns = this.db.prepare('PRAGMA table_info(events)').all();
    if (!columns.some(column => column.name === 'estimated_tokens')) this.db.exec('ALTER TABLE events ADD COLUMN estimated_tokens INTEGER NOT NULL DEFAULT 0');
    if (!columns.some(column => column.name === 'metric_id')) this.db.exec('ALTER TABLE events ADD COLUMN metric_id INTEGER REFERENCES metrics(id)');
    // Per-request history totals need only this small covering index, not event bodies.
    // Create after the legacy-column migration so existing workspaces can open.
    this.db.exec('CREATE INDEX IF NOT EXISTS events_session_tokens ON events(session_id, estimated_tokens)');
    this.db.exec(`PRAGMA user_version=${DATABASE_VERSION}`);
  }
  close(): void { this.db.close(); }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) {
      // SQLite can end a failed transaction itself; keep the original cause.
      try { if (this.db.isTransaction) this.db.exec('ROLLBACK'); }
      catch (rollbackError) { throw new AggregateError([error,rollbackError], 'Operation failed and transaction rollback also failed', {cause:error}); }
      throw error;
    }
  }
  static blankSession(identity: string): Session {
    return {
      id: newId('session'), createdAt: now(), providerIdentity: identity,
      title: '新会话', archived: false, status: 'idle', promptVersion: '', guidance: [],
      state: { phase: 'start', focus: '', handoff: '', plan: [], openQuestions: [] }, instructions: [], working: [],
      frame: { epoch: 0, snapshot: '', items: [], checkpointRequested: false, checkpointReason: '', seenInvalidations: [] },
    };
  }
  createSession(identity: string): Session {
    const session = Store.blankSession(identity);
    this.saveSession(session);
    return session;
  }
  saveSession(session: Session): void {
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
      .run(session.id, JSON.stringify(session), now());
  }
  getSession(id: string): Session {
    const row = this.db.prepare('SELECT data FROM sessions WHERE id=?').get(id);
    if (!row) throw new HarnessError('SESSION_NOT_FOUND', `Unknown session: ${id}`);
    return this.normalizeSession(JSON.parse(row.data as string) as Session);
  }
  private normalizeSession(session: Session): Session {
    session.title ??= session.state.focus.slice(0, 60) || '新会话';
    if (session.titleState?.mode !== 'automatic') delete session.titleState;
    session.archived ??= false;
    session.status ??= 'idle';
    delete (session as Session & { profile?: unknown }).profile;
    session.promptVersion ??= '';
    session.guidance ??= [];
    return session;
  }
  latestSessionId(identity: string): string | undefined {
    const row = this.db.prepare("SELECT id FROM sessions WHERE json_extract(data,'$.providerIdentity')=? AND COALESCE(json_extract(data,'$.archived'),0)=0 ORDER BY updated_at DESC LIMIT 1").get(identity);
    return row?.id as string | undefined;
  }
  sessions(includeArchived = false, identity?: string): Array<{ id: string; updatedAt: string; focus: string; title: string; archived: boolean; status: string }> {
    // Extract list fields without copying each full working set into JavaScript.
    return this.db.prepare(`SELECT id, updated_at,
      json_extract(data,'$.state.focus','$.title','$.archived','$.status') AS summary
      FROM sessions${identity === undefined ? '' : " WHERE json_extract(data,'$.providerIdentity')=?"} ORDER BY updated_at DESC`)
      .all(...(identity === undefined ? [] : [identity])).map(row => {
      const [focus,title,archived,status] = JSON.parse(row.summary as string);
      return {id:row.id as string,updatedAt:row.updated_at as string,focus:focus as string,
        title:(title ?? (focus.slice(0,60)||'新会话')) as string,archived:(archived ?? false) as boolean,
        status:(status ?? 'idle') as string};
    }).filter(session => includeArchived || !session.archived);
  }
  deleteSession(id: string): void {
    const remove = () => {
      for (const table of ['events', 'artifacts', 'memories', 'tool_runs', 'metrics', 'message_queue', 'runs', 'changes']) {
        this.db.prepare(`DELETE FROM ${table} WHERE session_id=?`).run(id);
      }
      if (!this.db.prepare('DELETE FROM sessions WHERE id=?').run(id).changes) {
        throw new HarnessError('SESSION_NOT_FOUND', `Unknown session: ${id}`);
      }
    };
    if (this.db.isTransaction) remove();
    else this.transaction(remove);
  }
  event(sessionId: string, kind: string, data: unknown, estimatedTokens = 0, metricId: number | null = null): number {
    const result = this.db.prepare('INSERT INTO events(session_id, kind, data, created_at, estimated_tokens, metric_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sessionId, kind, JSON.stringify(data), now(), estimatedTokens, metricId);
    return Number(result.lastInsertRowid);
  }
  events(sessionId: string, after = 0, limit = 100): Event[] {
    return this.db.prepare('SELECT * FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT ?').all(sessionId, after, limit).map(row => ({
      id: row.id as number, kind: row.kind as string, data: JSON.parse(row.data as string), createdAt: row.created_at as string,
    }));
  }
  saveDisplay(eventId:number, display:unknown) {
    this.db.prepare('INSERT INTO addon_views (event_id,data) VALUES (?,?)').run(eventId,JSON.stringify(display));
  }
  recentEvents(sessionId: string, limit = 150): ConversationEvent[] {
    return this.db.prepare(`SELECT e.id, e.kind, e.data, e.created_at, e.estimated_tokens, views.data AS display,
      json_extract(m.data, '$.durationMs') AS model_ms,
      json_extract(m.data, '$.turnSpeed') AS turn_speed,
      json_extract(r.data, '$.durationMs') AS run_ms,
      json_extract(r.data, '$.toolCalls') AS run_tools
      FROM (SELECT * FROM events WHERE session_id=? ORDER BY id DESC LIMIT ?) e
      LEFT JOIN addon_views views ON views.event_id = e.id
      LEFT JOIN metrics m ON m.id = e.metric_id
      LEFT JOIN runs r ON r.id = json_extract(m.data, '$.runId') AND json_extract(r.data, '$.replyEventId') = e.id
      ORDER BY e.id`).all(sessionId, limit).map(row => ({
      id: row.id as number, kind: row.kind as string, data: row.display ? {...JSON.parse(row.data as string), display:JSON.parse(row.display as string)} : JSON.parse(row.data as string), createdAt: row.created_at as string,
      ...(typeof row.estimated_tokens === 'number' && row.estimated_tokens > 0 ? { estimatedTokens: row.estimated_tokens } : {}),
      ...(typeof row.model_ms === 'number' ? { modelDurationMs: row.model_ms } : {}),
      ...(typeof row.turn_speed === 'string' ? { turnSpeed: JSON.parse(row.turn_speed) } : {}),
      ...(typeof row.run_ms === 'number' ? { runDurationMs: row.run_ms } : {}),
      ...(typeof row.run_tools === 'number' ? { runToolCalls: row.run_tools } : {}),
    }));
  }
  getEvent(sessionId: string, id: number): Event {
    const row = this.db.prepare('SELECT * FROM events WHERE session_id=? AND id=?').get(sessionId, id);
    if (!row) throw new HarnessError('EVENT_NOT_FOUND', `Unknown event: ${id}`);
    return { id, kind: row.kind as string, data: JSON.parse(row.data as string), createdAt: row.created_at as string };
  }
  artifact(sessionId: string, label: string, text: string, id = newId('artifact')): Artifact {
    const result: Artifact = { id, sessionId, label, text, hash: digest(text), createdAt: now() };
    this.db.prepare('INSERT INTO artifacts VALUES (?, ?, ?, ?, ?, ?)').run(result.id, sessionId, label, text, result.hash, result.createdAt);
    return result;
  }
  getArtifact(sessionId: string, id: string): Artifact {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE session_id=? AND id=?').get(sessionId, id);
    if (!row) throw new HarnessError('ARTIFACT_NOT_FOUND', `Unknown artifact: ${id}`);
    return { id, sessionId, label: row.label as string, text: row.text as string, hash: row.hash as string, createdAt: row.created_at as string };
  }
  artifactTail(sessionId: string, id: string, limit: number): { text: string; truncated: boolean } {
    const row = this.db.prepare('SELECT substr(text,-?) AS text, length(text)>? AS truncated FROM artifacts WHERE session_id=? AND id=?')
      .get(limit, limit, sessionId, id);
    if (!row) throw new HarnessError('ARTIFACT_NOT_FOUND', `Unknown artifact: ${id}`);
    return { text: row.text as string, truncated: Boolean(row.truncated) };
  }
  artifactPage(sessionId: string, id: string, offset: number, limit: number): { text: string; total: number } {
    const row = this.db.prepare('SELECT substr(text,?,?) AS text, length(text) AS total FROM artifacts WHERE session_id=? AND id=?')
      .get(offset + 1, limit, sessionId, id);
    if (!row) throw new HarnessError('ARTIFACT_NOT_FOUND', `Unknown artifact: ${id}`);
    return { text: row.text as string, total: Number(row.total) };
  }
  artifactIndex(sessionId: string, limit = 30): Array<{ id: string; label: string }> {
    return this.db.prepare('SELECT id,label FROM artifacts WHERE session_id=? ORDER BY rowid DESC LIMIT ?').all(sessionId, limit)
      .map(row => ({ id: row.id as string, label: row.label as string }));
  }
  private boundedArtifactQuery?: ReturnType<DatabaseSync['prepare']>;
  boundedArtifactText(sessionId: string, id: string, maxCharacters: number): string | null {
    this.boundedArtifactQuery ??= this.db.prepare('SELECT text FROM artifacts WHERE session_id=? AND id=? AND length(text)<=?');
    const row = this.boundedArtifactQuery.get(sessionId, id, maxCharacters);
    return row ? row.text as string : null;
  }
  saveMemory(memory: Memory): void {
    this.db.prepare('INSERT INTO memories VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(memory.id, memory.sessionId, JSON.stringify(memory));
  }
  memories(sessionId: string): Memory[] {
    return this.db.prepare('SELECT data FROM memories WHERE session_id=? ORDER BY rowid').all(sessionId)
      .map(row => JSON.parse(row.data as string) as Memory);
  }
  activeMemories(sessionId: string, includeStale = true): Memory[] {
    return this.db.prepare('SELECT data FROM memories WHERE session_id=? AND json_extract(data,\'$.active\')=1'
      + (includeStale ? '' : ' AND COALESCE(json_extract(data,\'$.stale\'),0)=0') + ' ORDER BY rowid').all(sessionId)
      .map(row => JSON.parse(row.data as string) as Memory);
  }
  getMemory(sessionId: string, id: string): Memory {
    const row = this.db.prepare('SELECT data FROM memories WHERE id=? AND session_id=?').get(id, sessionId);
    if (!row) throw new HarnessError('MEMORY_NOT_FOUND', `Unknown memory: ${id}`);
    return JSON.parse(row.data as string) as Memory;
  }
  search(sessionId: string, query: string, limit = 20, excerptSource?: (source: SearchSource) => string): SearchHit[] {
    if (!query.trim()) throw new HarnessError('EMPTY_QUERY', 'Provide a search term');
    const trimmed = query.trim();
    const terms = trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 2
      ? [trimmed.slice(1, -1).toLowerCase()] : searchTerms(query);
    if (!terms.length) terms.push(query.toLowerCase());
    const where = terms.map(() => '(instr(lower(text), ?) > 0 OR instr(lower(label), ?) > 0)').join(' OR ');
    const rows = this.db.prepare(`SELECT 'artifact' AS type, id, label, text FROM artifacts WHERE session_id=? AND (${where}) ORDER BY rowid DESC LIMIT ?`)
      .all(sessionId, ...terms.flatMap(term => [term, term]), Math.max(100, limit * 5));
    const eventWhere = terms.map(() => 'instr(lower(data), ?) > 0').join(' OR ');
    rows.push(...this.db.prepare(`SELECT 'event' AS type, id, kind AS label, data AS text FROM events WHERE session_id=? AND (${eventWhere}) ORDER BY id DESC LIMIT ?`)
      .all(sessionId, ...terms, Math.max(100, limit * 5)));
    const memories = this.memories(sessionId).filter(m => terms.some(t => m.text.toLowerCase().includes(t))).map(m => ({
      type: 'memory', id: m.id, label: `${m.kind}${m.active ? '' : ' (superseded)'}${m.stale ? ' (stale)' : ''}`, text: m.text,
    }));
    const candidates = [...memories, ...rows].map(row => {
      const text = row.text as string;
      const score = relevance(row.type === 'artifact' ? row.label + ' ' + text : text, terms) + (row.type === 'memory' ? 2 : 0);
      return { type: row.type as string, id: String(row.id), label: row.label as string, text, score };
    });
    return candidates.sort((a, b) => b.score - a.score).slice(0, limit)
      .map(({ score: _, text, ...item }) => ({ ...item, excerpt: searchExcerpt(excerptSource ? excerptSource({ ...item, text }) : text, terms) }));
  }
  startTool(sessionId: string, callId: string, name: string, args: string): void {
    this.db.prepare('INSERT INTO tool_runs(session_id,call_id,status,name,arguments) VALUES (?,?,?,?,?)').run(sessionId, callId, 'started', name, args);
  }
  toolRun(sessionId: string, callId: string): { status: string; result: string | null; name: string; arguments: string } | null {
    const row = this.db.prepare('SELECT status,result,name,arguments FROM tool_runs WHERE session_id=? AND call_id=?').get(sessionId, callId);
    return row ? { status: row.status as string, result: row.result as string | null, name: row.name as string, arguments: row.arguments as string } : null;
  }
  finishTool(sessionId: string, callId: string, result: string): void {
    this.db.prepare("UPDATE tool_runs SET status='finished', result=? WHERE session_id=? AND call_id=?").run(result, sessionId, callId);
  }
  metric(metrics: Metrics): number {
    const result = this.db.prepare('INSERT INTO metrics(session_id,data) VALUES (?,?)').run(metrics.sessionId, JSON.stringify(metrics));
    return Number(result.lastInsertRowid);
  }
  metrics(sessionId: string): Metrics[] {
    return this.db.prepare('SELECT data FROM metrics WHERE session_id=? ORDER BY id').all(sessionId).map(row => JSON.parse(row.data as string) as Metrics);
  }
  btwTurns(sessionId: string): BtwTurn[] {
    return this.db.prepare('SELECT question, answer FROM btw_turns WHERE session_id=? ORDER BY id DESC LIMIT 30')
      .all(sessionId).reverse().map(row => ({ question: String(row.question), answer: String(row.answer) }));
  }
  saveBtwTurn(sessionId: string, turn: BtwTurn): void {
    this.db.prepare('INSERT INTO btw_turns(session_id, question, answer) VALUES (?,?,?)').run(sessionId, turn.question, turn.answer);
  }
  clearBtwTurns(sessionId: string): void {
    this.db.prepare('DELETE FROM btw_turns WHERE session_id=?').run(sessionId);
  }
  historyItems(sessionId: string): TurnItem[] {
    const rows = this.db.prepare("SELECT data FROM events WHERE session_id=? AND kind='turn_item' ORDER BY id").all(sessionId);
    return rows.map(row => JSON.parse(row.data as string) as TurnItem);
  }
  archivedAnswers(sessionId: string, firstOnly = false) {
    const rows = this.db.prepare(`SELECT id, substr(json_extract(data,'$.reply.text'),1,8192) AS text,
      (SELECT substr(json_extract(question.data,'$.text'),1,1024) FROM events AS question
       WHERE question.session_id=answer.session_id AND question.id<answer.id AND question.kind='turn_item'
       AND json_extract(question.data,'$.kind')='user' ORDER BY question.id DESC LIMIT 1) AS question
      FROM events AS answer WHERE session_id=? AND kind='turn_item'
      AND id < (SELECT max(id) FROM events WHERE session_id=? AND kind='checkpoint')
      AND json_extract(data,'$.kind')='assistant' AND json_array_length(data,'$.reply.calls')=0
      AND length(json_extract(data,'$.reply.text'))>0 ORDER BY id ${firstOnly ? 'ASC LIMIT 1' : 'DESC LIMIT 256'}`).all(sessionId, sessionId);
    return rows.map(row => ({ id: Number(row.id), text: String(row.text), question: String(row.question ?? '') }));
  }
  conversationExcerpts(sessionId: string): Array<{ role: 'user' | 'assistant'; text: string }> {
    const messages = `SELECT id, json_extract(data,'$.kind') AS role,
      substr(COALESCE(json_extract(data,'$.text'),json_extract(data,'$.reply.text')),1,1600) AS text
      FROM events WHERE session_id=? AND kind='turn_item' AND role IN ('user','assistant') AND trim(text)<>''`;
    return this.db.prepare(`WITH opening AS (${messages} ORDER BY id LIMIT 2),
        recent AS (${messages} ORDER BY id DESC LIMIT 5),
        latest_user AS (${messages} AND role='user' ORDER BY id DESC LIMIT 1)
      SELECT role,text FROM (SELECT * FROM opening UNION SELECT * FROM recent UNION SELECT * FROM latest_user) ORDER BY id`)
      .all(sessionId, sessionId, sessionId).map(row => ({ role: row.role as 'user' | 'assistant', text: row.text as string }));
  }
  historyTokenEstimate(sessionId: string): number {
    return Number(this.db.prepare('SELECT COALESCE(SUM(estimated_tokens),0) AS total FROM events WHERE session_id=?').get(sessionId)!.total);
  }
  enqueue(sessionId: string, text: string): QueuedMessage {
    if (!text.trim()) throw new HarnessError('EMPTY_INPUT', 'Message cannot be empty');
    const message: QueuedMessage = { id: newId('message'), sessionId, text, status: 'pending', createdAt: now() };
    this.db.prepare('INSERT INTO message_queue VALUES (?,?,?,?,?)').run(message.id, sessionId, text, 'pending', message.createdAt);
    return message;
  }
  queued(sessionId: string): QueuedMessage[] {
    return this.db.prepare("SELECT * FROM message_queue WHERE session_id=? AND status='pending' ORDER BY rowid").all(sessionId).map(row => ({ id: row.id as string, sessionId, text: row.text as string, status: 'pending', createdAt: row.created_at as string }));
  }
  consumeMessage(id: string): void { this.db.prepare("UPDATE message_queue SET status='consumed' WHERE id=? AND status='pending'").run(id); }
  cancelQueue(sessionId: string): void { this.db.prepare("UPDATE message_queue SET status='cancelled' WHERE session_id=? AND status='pending'").run(sessionId); }
  saveRun(run: RunRecord): void { this.db.prepare('INSERT INTO runs VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(run.id, run.sessionId, JSON.stringify(run)); }
  requestGoalInterrupt(sessionId: string, action: 'pause' | 'stop'): boolean {
    const result = this.db.prepare(`INSERT INTO goal_interrupts(run_id,action)
      SELECT runs.id, ? FROM runs JOIN sessions ON sessions.id=runs.session_id
      WHERE runs.session_id=? AND json_extract(runs.data,'$.status')='running' AND json_extract(sessions.data,'$.goal.status')='running'
      ORDER BY runs.rowid DESC LIMIT 1 ON CONFLICT(run_id) DO UPDATE SET action=excluded.action WHERE action!='stop'`).run(action, sessionId);
    return result.changes > 0;
  }
  goalInterrupt(runId: string): 'pause' | 'stop' | undefined {
    return this.db.prepare('SELECT action FROM goal_interrupts WHERE run_id=?').get(runId)?.action as 'pause' | 'stop' | undefined;
  }
  runs(sessionId: string): RunRecord[] { return this.db.prepare('SELECT data FROM runs WHERE session_id=? ORDER BY rowid DESC').all(sessionId).map(row => JSON.parse(row.data as string) as RunRecord); }
  saveBackgroundJob(job: BackgroundJob): void {
    this.db.prepare('INSERT INTO background_jobs VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(job.id, job.sessionId, JSON.stringify(job));
  }
  getBackgroundJob(id: string, sessionId?: string): BackgroundJob {
    const row = this.db.prepare('SELECT data FROM background_jobs WHERE id=?').get(id);
    const job = row ? JSON.parse(row.data as string) as BackgroundJob : null;
    if (!job || sessionId !== undefined && job.sessionId !== sessionId) throw new HarnessError('JOB_NOT_FOUND', `Unknown background job: ${id}`);
    return job;
  }
  backgroundJobs(sessionId: string | undefined, limit: number): BackgroundJob[] {
    const select = 'SELECT data FROM background_jobs';
    const rows = sessionId === undefined ? this.db.prepare(`${select} ORDER BY rowid DESC LIMIT ?`).all(limit)
      : this.db.prepare(`${select} WHERE session_id=? ORDER BY rowid DESC LIMIT ?`).all(sessionId, limit);
    return rows.map(row => JSON.parse(row.data as string) as BackgroundJob);
  }
  recoverBackgroundJobs(): void {
    this.db.prepare(`UPDATE background_jobs SET data=json_set(data,'$.status','interrupted','$.finishedAt',?,'$.error',?)
      WHERE json_extract(data,'$.status') IN ('running','stopping')`)
      .run(Date.now(), 'Previous ohmycli process exited before the background job finished');
  }
  saveChange(change: ChangeSet): void { this.db.prepare('INSERT INTO changes VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(change.id, change.sessionId, JSON.stringify(change)); }
  changes(sessionId: string, limit?: number): ChangeSet[] {
    const query = 'SELECT data FROM changes WHERE session_id=? ORDER BY rowid DESC';
    const rows = limit === undefined ? this.db.prepare(query).all(sessionId) : this.db.prepare(query+' LIMIT ?').all(sessionId, limit);
    return rows.map(row => JSON.parse(row.data as string) as ChangeSet);
  }
  applyReceiptHashes(sessionId: string, path: string, prefix: string): string[] {
    return this.db.prepare(`SELECT DISTINCT json_extract(file.value,'$.hash') AS hash
      FROM artifacts AS entry, json_each(entry.text,'$.data.files') AS file
      WHERE entry.session_id=? AND entry.label='workspace_apply result'
        AND json_extract(file.value,'$.path')=? AND substr(json_extract(file.value,'$.hash'),1,12)=?
      LIMIT 2`).all(sessionId, path, prefix).map(row => row.hash as string);
  }
  getChange(sessionId: string, id: string): ChangeSet {
    const row = this.db.prepare('SELECT data FROM changes WHERE id=? AND session_id=?').get(id, sessionId);
    if (!row) throw new HarnessError('CHANGE_NOT_FOUND', 'Unknown file change');
    return JSON.parse(row.data as string) as ChangeSet;
  }
  recoverRuns(): void {
    for (const row of this.db.prepare("SELECT data FROM runs WHERE json_extract(data,'$.status')='running' ORDER BY rowid").all()) {
      const run = JSON.parse(row.data as string) as RunRecord;
      if (run.status !== 'running') continue;
      run.status = 'interrupted'; run.finishedAt = now(); run.error = 'Previous process stopped before the run completed';
      this.saveRun(run);
      const session = this.getSession(run.sessionId);
      session.status = 'interrupted';
      if (session.goal?.status === 'running') session.goal.status = this.goalInterrupt(run.id) === 'stop' ? 'stopped' : 'paused';
      if (session.goal?.status === 'stopped') session.status = 'idle';
      this.saveSession(session);
    }
  }
}
