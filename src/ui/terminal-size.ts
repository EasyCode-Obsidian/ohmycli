import { useEffect, useState } from 'react';
import { normalizeSize, type TerminalSize } from './layout.js';

/** Resize bursts are coalesced; zero-size notifications keep the last valid geometry. */
export function useTerminalSize(stdout: NodeJS.WritableStream, override?: TerminalSize): TerminalSize {
  const terminal = stdout as NodeJS.WriteStream;
  const [measured, setMeasured] = useState(() => normalizeSize({ columns: terminal.columns, rows: terminal.rows }));
  useEffect(() => {
    if (override) return;
    let pending: ReturnType<typeof setImmediate> | null = null;
    const measure = (): void => {
      pending = null;
      setMeasured(previous => {
        const next = normalizeSize({ columns: terminal.columns, rows: terminal.rows }, previous);
        return next.columns === previous.columns && next.rows === previous.rows ? previous : next;
      });
    };
    const resize = (): void => { pending ??= setImmediate(measure); };
    measure(); stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); if (pending) clearImmediate(pending); };
  }, [stdout, override]);
  return override ? normalizeSize(override, measured) : measured;
}
