import { tr, localized } from '../i18n.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import { terminalText } from '../security.js';
import { HarnessError } from '../types.js';
import type { ScopePaths } from '../scopes.js';
import { readPermissions, savePermissions } from './policy.js';

export const approvalOptions = localized(() => [tr('允许本次'), tr('本会话允许相同操作'), tr('此工作区记住相同操作'), tr('拒绝')] as const);
export type ApprovalChoice = 'once' | 'session' | 'workspace' | 'deny';
export const approvalChoices: ApprovalChoice[] = ['once', 'session', 'workspace', 'deny'];
export type Approval = { workspace: string; sessionId: string; operations: { title: string; detail: string }[] };
export type Approver = (request: Approval, signal?: AbortSignal) => Promise<ApprovalChoice>;
export type Risk = { name: string; scope: unknown; exact: unknown; preview: () => { title: string; detail: string } };
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const exact = (risk: Risk) => hash([risk.name, risk.scope, risk.exact]);
const rule = (risk: Risk) => hash([risk.name, risk.scope]);

export class PermissionManager {
  private session = new Set<string>();
  private batch = new AsyncLocalStorage<Map<string, boolean>>();
  constructor(private config: Config, private paths: ScopePaths, private sessionId: string, private ask?: Approver) {}

  clearSessionApprovals(): void { this.session.clear(); }

  private async decide(risks: Risk[], signal?: AbortSignal): Promise<Map<string, boolean>> {
    const decisions = new Map<string, boolean>();
    const saved = readPermissions(this.paths);
    const grants = new Set(saved?.mode === 'standard' ? saved.grants : []);
    const pending = risks.filter(risk => {
      if (!this.session.has(rule(risk)) && !grants.has(rule(risk))) return true;
      decisions.set(exact(risk), true);
      return false;
    });
    if (!pending.length) return decisions;
    signal?.throwIfAborted();
    const choice = this.ask ? await this.ask({ workspace: this.paths.workspace, sessionId: this.sessionId,
      operations: pending.map(risk => {
        const { title, detail } = risk.preview();
        return { title: terminalText(title), detail: terminalText(detail) };
      }),
    }, signal) : 'deny';
    signal?.throwIfAborted();
    for (const risk of pending) {
      if (choice === 'session') this.session.add(rule(risk));
      if (choice === 'workspace') grants.add(rule(risk));
      decisions.set(exact(risk), choice === 'once' || choice === 'session' || choice === 'workspace');
    }
    if (choice === 'workspace') savePermissions(this.paths, 'standard', [...grants]);
    return decisions;
  }

  async group(risks: Risk[], signal: AbortSignal | undefined, run: () => Promise<void>): Promise<void> {
    if (this.config.permissionMode !== 'standard' || !risks.length) return run();
    const decisions = await this.decide(risks, signal);
    signal?.throwIfAborted();
    return this.batch.run(decisions, run);
  }

  async require(risk: Risk, signal?: AbortSignal): Promise<void> {
    if (this.config.permissionMode === 'full-access') return;
    if (this.config.permissionMode === 'readonly') throw new HarnessError('PERMISSION_DENIED', tr('只读模式不允许此操作。请使用只读方法或向用户说明限制。'));
    const decisions = this.batch.getStore() ?? await this.decide([risk], signal);
    if (!decisions.get(exact(risk))) throw new HarnessError('PERMISSION_DENIED', tr('操作未获授权，未执行。不要自动重试或换用其他工具执行同一操作。'));
  }
}
