import { tr } from '../i18n.js';
import { approvalChoices, approvalOptions, type Approval, type ApprovalChoice, type Approver } from './manager.js';
import { terminalText } from '../security.js';

export class Approvals {
  pending: Approval | undefined;
  private mounted = false;
  private answer: ((choice: ApprovalChoice) => void) | undefined;
  constructor(private notify: () => void) {}

  attach(): () => void {
    this.mounted = true;
    return () => { this.mounted = false; this.answer?.('deny'); };
  }

  request: Approver = (request, signal) => {
    signal?.throwIfAborted();
    if (!this.mounted || this.pending) return Promise.resolve('deny');
    return new Promise(resolve => {
      const abort = () => this.answer?.('deny');
      this.pending = request;
      this.answer = choice => {
        signal?.removeEventListener('abort', abort);
        this.answer = undefined;
        this.pending = undefined;
        resolve(choice);
        this.notify();
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.notify();
    });
  };

  decide(request: Approval, choice: ApprovalChoice): void {
    if (this.pending === request) this.answer?.(choice);
  }
}

export function approvalText(request: Approval): string {
  const titles = request.operations.map((operation, index) => `${index + 1}. ${operation.title}`);
  const details = request.operations.map((operation, index) => `── ${index + 1} · ${operation.title}\n${operation.detail}`);
  return terminalText([tr('工作区：{0}', request.workspace), tr('会话：{0}', request.sessionId), ...titles,
    tr('记住规则：相同操作与路径（含后续内容变化），命令及外部操作须参数一致。'), '', ...details].join('\n'));
}

export function textApprover(question: (text: string, signal?: AbortSignal) => Promise<string>): Approver {
  return async (request, signal) => {
    const options = approvalOptions().map((option, index) => `${index + 1}. ${option}`).join('   ');
    const answer = await question(tr('\n需要授权 · {0} 项操作\n{1}\n{2}\n选择 [4] › ', request.operations.length, approvalText(request), options), signal);
    return /^[1-4]$/.test(answer.trim()) ? approvalChoices[Number(answer.trim()) - 1]! : 'deny';
  };
}
