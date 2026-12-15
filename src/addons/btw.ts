import type { AgentController } from '../controller.js';
import { usageCost } from '../harness.js';
import { tr } from '../i18n.js';
import type { BtwTurn } from '../store.js';
import { HarnessError, type Provider } from '../types.js';
import { btwRequest, cleanText, mainActivity } from './btw-context.js';

export class BtwAddon {
  private sessionId: string | null = null;
  private current: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout> | undefined;
  turns: BtwTurn[] = [];
  question = '';
  answer = '';
  error = '';

  constructor(private readonly host: AgentController, private readonly provider: () => Provider,
    private readonly refresh: (dataChanged: boolean) => void) {}

  get enabled() { return this.host.extensions?.addons.enabled('ohmycli.btw') ?? true; }
  get isOpen() { return this.sessionId === this.host.selectedId && this.enabled; }
  get busy() { return this.current !== null; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getRevision = () => this.revision;
  private changed(immediate = true) {
    if (!immediate) {
      this.timer ??= setTimeout(() => this.changed(), 50);
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  open() {
    if (!this.enabled) throw new HarnessError('BTW_DISABLED', tr('BTW 已停用，请在 /addons 中启用。'));
    if (this.isOpen) return;
    this.close();
    const session = this.host.session();
    this.turns = this.host.store.btwTurns(session.id);
    this.sessionId = session.id;
    this.refresh(false);
  }
  private activeSession() {
    if (!this.isOpen) throw new HarnessError('BTW_CLOSED', tr('请重新打开 /btw。'));
    const session = this.host.session();
    if (session.archived) throw new HarnessError('SESSION_ARCHIVED', tr('先恢复此会话再发送消息'));
    return session;
  }
  notifyMain(text: string) {
    this.activeSession();
    const message = cleanText(text).trim();
    if (!message) throw new HarnessError('EMPTY_INPUT', tr('请输入通知内容。'));
    if (this.host.approvals.pending || this.host.questions.pending) throw new HarnessError('SESSION_BUSY', tr('请先处理主线程的确认请求。'));
    return this.host.submit('[BTW] ' + message);
  }
  async ask(text: string) {
    const session = this.activeSession();
    const question = cleanText(text).trim();
    if (!question) return;
    if (this.busy) throw new HarnessError('BTW_BUSY', tr('侧聊正在回复，Ctrl+C 停止。'));
    const { store, config, progress, liveText, liveSummary } = this.host;
    const epoch = session.frame.epoch;
    const aborter = this.current = new AbortController();
    this.question = question;
    this.answer = this.error = '';
    this.changed();
    try {
      const main = mainActivity(session, store.recentEvents(session.id, 48), progress.get(session.id), liveSummary.get(session.id), liveText.get(session.id));
      const { request, estimatedInputTokens } = btwRequest(config, session.id, question, this.turns, main);
      const provider = this.provider();
      const startedAt = performance.now();
      const signal = AbortSignal.any([aborter.signal, AbortSignal.timeout(config.requestTimeoutMs)]);
      const reply = await provider.generate(request, delta => {
        if (!delta || this.current !== aborter || signal.aborted) return;
        const first = !this.answer;
        this.answer += delta;
        this.changed(first);
      }, signal);
      signal.throwIfAborted();
      if (this.current !== aborter || !this.isOpen) return;
      store.metric({ ...reply.usage, purpose: 'btw', sessionId: session.id, epoch, estimatedInputTokens, fullHistoryEstimate: 0,
        durationMs: performance.now() - startedAt, firstTokenMs: reply.firstTokenMs, estimatedCost: usageCost(reply.usage, config.pricing) });
      this.refresh(true);
      const answer = cleanText(reply.text).trim();
      if (!answer || reply.calls.length) throw new HarnessError('BTW_REPLY', tr('侧聊需要纯文本回答，不会执行工具。'));
      const turn = { question, answer };
      store.saveBtwTurn(session.id, turn);
      this.turns = [...this.turns.slice(-29), turn];
      this.question = '';
    } catch (error) {
      if (this.current === aborter) this.error = cleanText(error instanceof Error ? error.message : String(error));
    } finally {
      if (this.current === aborter) {
        this.current = null;
        this.answer = '';
        this.changed();
      }
    }
  }
  cancel() {
    if (!this.current) return;
    this.current.abort();
    this.current = null;
    this.answer = '';
    this.error = tr('已取消');
    this.changed();
  }
  clear() {
    const session = this.activeSession();
    this.host.store.clearBtwTurns(session.id);
    this.reset();
  }
  close() {
    if (!this.sessionId) return;
    this.sessionId = null;
    this.reset();
    this.refresh(false);
  }
  private reset() {
    this.current?.abort();
    this.current = null;
    this.turns = [];
    this.question = this.answer = this.error = '';
    this.changed();
  }
}
