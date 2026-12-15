import { StringDecoder } from 'node:string_decoder';

interface MousePosition { x: number; y: number; shift: boolean; ctrl: boolean; alt: boolean }
export interface WheelEvent extends MousePosition { direction: -1 | 1 }
export interface PointerEvent extends MousePosition { phase: 'down' | 'drag' | 'up' | 'move' }
export type InputPiece = { type: 'text'; text: string } | { type: 'wheel'; event: WheelEvent } | { type: 'pointer'; event: PointerEvent };
const ESC = '\u001b';
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

/** Removes terminal mouse reports before Ink's keyboard parser can mistake fragments for typing. */
export class MouseInputParser {
  private pending = '';
  private pasting = false;
  private report(button: number, x: number, y: number, release: boolean, legacy = false): InputPiece | null {
    if (button < 0 || button > 127 || x < 1 || y < 1 || x > 100000 || y > 100000) return null;
    const position = { x: x - 1, y: y - 1, shift: Boolean(button & 4), alt: Boolean(button & 8), ctrl: Boolean(button & 16) };
    const key = button & 3;
    const moving = Boolean(button & 32);
    if (button & 64) {
      if (release || moving || key > 1) return null;
      return { type: 'wheel', event: { ...position, direction: key ? 1 : -1 } };
    }
    const legacyRelease = legacy && key === 3 && !moving;
    if (moving && key === 3 && !release) return { type: 'pointer', event: { ...position, phase: 'move' } };
    if (key !== 0 && !legacyRelease) return null;
    return { type: 'pointer', event: { ...position, phase: release || legacyRelease ? 'up' : moving ? 'drag' : 'down' } };
  }
  push(chunk: string): InputPiece[] {
    this.pending += chunk;
    const pieces: InputPiece[] = [];
    const text = (value: string): void => { if (value) { const last = pieces.at(-1); if (last?.type === 'text') last.text += value; else pieces.push({ type: 'text', text: value }); } };
    while (this.pending) {
      if (this.pasting) {
        const end = this.pending.indexOf(PASTE_END);
        if (end >= 0) { text(this.pending.slice(0, end + PASTE_END.length)); this.pending = this.pending.slice(end + PASTE_END.length); this.pasting = false; continue; }
        let keep = 0;
        for (let i = 1; i < PASTE_END.length; i++) if (this.pending.endsWith(PASTE_END.slice(0, i))) keep = i;
        text(this.pending.slice(0, this.pending.length - keep)); this.pending = this.pending.slice(this.pending.length - keep); break;
      }
      const start = this.pending.indexOf(ESC);
      if (start < 0) { text(this.pending); this.pending = ''; break; }
      if (start > 0) { text(this.pending.slice(0, start)); this.pending = this.pending.slice(start); }
      if (this.pending.startsWith(PASTE_START)) { text(PASTE_START); this.pending = this.pending.slice(PASTE_START.length); this.pasting = true; continue; }
      if (this.pending.startsWith(`${ESC}[<`)) {
        const match = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])/.exec(this.pending);
        if (match) {
          const report = this.report(Number(match[1]), Number(match[2]), Number(match[3]), match[4] === 'm');
          if (report) pieces.push(report);
          this.pending = this.pending.slice(match[0].length);
          continue;
        }
        if (/^\u001b\[<[\d;]*$/.test(this.pending) && this.pending.length < 64) break;
        // Malformed control reports are discarded, never injected into the draft.
        const next = this.pending.indexOf(ESC, 1); this.pending = next < 0 ? '' : this.pending.slice(next); continue;
      }
      if (this.pending.startsWith(`${ESC}[M`)) {
        const chars = [...this.pending.slice(3)];
        if (chars.length < 3) break;
        const report = this.report(chars[0]!.codePointAt(0)! - 32, chars[1]!.codePointAt(0)! - 32, chars[2]!.codePointAt(0)! - 32, false, true);
        if (report) pieces.push(report);
        this.pending = this.pending.slice(3 + chars.slice(0, 3).join('').length); continue;
      }
      if ([PASTE_START, `${ESC}[<`, `${ESC}[M`].some(prefix => prefix.startsWith(this.pending))) break;
      text(this.pending[0]!); this.pending = this.pending.slice(1);
    }
    return pieces;
  }
  timeout(): number | null {
    if (!this.pending || this.pasting) return null;
    if (this.pending.startsWith(`${ESC}[<`) || this.pending.startsWith(`${ESC}[M`)) return 250;
    if (this.pending.startsWith(`${ESC}[2`)) return 1000;
    return 30;
  }
  flush(): string {
    const value = this.pending; this.pending = '';
    return value.startsWith(`${ESC}[<`) || value.startsWith(`${ESC}[M`) ? '' : value;
  }
}

type InputSource = Omit<NodeJS.ReadableStream, 'read'> & { read(size?: number): string | Buffer | null };

export class MouseInputTap {
  private parser = new MouseInputParser();
  private decoder = new StringDecoder('utf8');
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ready: string[] = [];
  private originalRead: InputSource['read'];
  private disposed = false;
  constructor(readonly source: InputSource) {
    this.originalRead = source.read;
    // Preserve the actual TTY and Ink's native raw-mode/ref lifecycle. Only the
    // bytes delivered by read() are filtered; no pipe owns or replaces stdin.
    source.read = (size?: number) => {
      if (size === 0) return this.originalRead.call(source, size);
      if (this.ready.length) return this.ready.shift()!;
      let chunk: unknown;
      while ((chunk = this.originalRead.call(source, size)) !== null) {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        const value = Buffer.isBuffer(chunk) ? this.decoder.write(chunk) : String(chunk);
        for (const piece of this.parser.push(value)) {
          if (piece.type === 'text') this.ready.push(piece.text);
          else source.emit(piece.type === 'wheel' ? 'ohmycli:wheel' : 'ohmycli:pointer', piece.event);
        }
        const timeout = this.parser.timeout();
        if (timeout !== null) this.timer = setTimeout(() => {
          this.timer = null;
          const text = this.parser.flush();
          if (text && !this.disposed) { this.ready.push(text); source.emit('readable'); }
        }, timeout);
        if (this.ready.length) return this.ready.shift()!;
      }
      return null;
    };
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.source.read = this.originalRead; this.ready = [];
  }
}
