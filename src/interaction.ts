import { terminalText } from './security.js';
import { locale } from './i18n.js';
import type { Answers, QuestionRequest } from '../packages/sdk/dist/index.js';
export type AskUser = (request: QuestionRequest, signal?: AbortSignal) => Promise<Answers>;
export const emptyAnswer = (status: Answers['status']): Answers => ({status, answers: {}});
export class Questions {
  pending?: QuestionRequest | undefined;
  private connected = false;
  private finish?: ((answers: Answers) => void) | undefined;
  constructor(private notify: () => void) {}
  attach() {
    this.connected = true;
    return () => { this.connected = false; this.finish?.(emptyAnswer('cancelled')); };
  }
  request: AskUser = (request, signal) => {
    signal?.throwIfAborted();
    if (!this.connected || this.pending) return Promise.resolve(emptyAnswer('unavailable'));
    return new Promise(resolve => {
      this.pending = request;
      const abort = () => this.finish?.(emptyAnswer('cancelled'));
      this.finish = result => {
        signal?.removeEventListener('abort', abort);
        this.pending = undefined;
        this.finish = undefined;
        resolve(result);
        this.notify();
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.notify();
    });
  };
  answer(request: QuestionRequest, result: Answers) {
    if (this.pending === request) this.finish?.(result);
  }
}
export function textQuestions(read: (prompt: string, signal?: AbortSignal) => Promise<string>): AskUser {
  return async ({ questions }, signal) => {
    const answers: Answers['answers'] = Object.create(null);
    const zh = locale() === 'zh';
    for (const question of questions) {
      const options = question.options.map((option, index) => (index + 1) + '. ' + option.label + (option.recommended ? ' ★' : '') + (option.description ? ' · ' + option.description : ''));
      const help = question.type === 'text' ? zh ? '直接输入，留空跳过，/cancel 取消' : 'Type an answer, blank to skip, /cancel to cancel'
        : zh ? '选择编号（多选用逗号），留空跳过，/cancel 取消' : 'Choose by number (comma-separated for multiple), blank to skip, /cancel to cancel';
      const custom = question.allowCustom && question.type !== 'text' ? zh ? '，或直接输入' : ', or type an answer' : '';
      const prompt = terminalText(['', question.question, ...options, help + custom + ' › '].join('\n'));
      for (;;) {
        const input = (await read(prompt, signal)).trim();
        if (input === '/cancel') return emptyAnswer('cancelled');
        if (!input) break;
        if (question.type === 'text') { answers[question.id] = input; break; }
        const values = question.type === 'multiple' ? input.split(/[,，]/).map(value => value.trim()) : [input];
        const selected = values.map(value => /^\d+$/.test(value) ? question.options[Number(value) - 1]?.label : question.allowCustom ? value : undefined);
        if (selected.some(value => !value)) continue;
        answers[question.id] = question.type === 'multiple' ? [...new Set(selected as string[])] : selected[0]!;
        break;
      }
    }
    return {status: Object.keys(answers).length ? 'answered' : 'skipped', answers};
  };
}
