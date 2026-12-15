import { basename } from 'node:path';
import { oneLine } from './display.js';
import { truncateCells } from './layout.js';

export function openWindowTitle(workspace: string, output: Pick<NodeJS.WriteStream, 'isTTY' | 'write'> = process.stdout) {
  const nativeWindows = process.platform === 'win32' && output === process.stdout;
  let active = Boolean(output.isTTY && (nativeWindows || process.env.TERM !== 'dumb'));
  const folder = truncateCells(oneLine(basename(workspace)), 26);
  const base = folder && folder.toLowerCase() !== 'ohmycli' ? `ohmycli · ${folder}` : 'ohmycli';
  const previous = active && nativeWindows ? process.title : '';
  let current = '';

  return {
    update(sessionTitle: string): void {
      if (!active) return;
      const session = truncateCells(oneLine(sessionTitle), 42);
      const title = session && session !== '新会话' && session !== folder ? `${base} · ${session}` : base;
      if (title === current) return;
      if (nativeWindows) process.title = title;
      else output.write(`${current ? '' : '\u001b[22;2t'}\u001b]2;${title}\u0007`);
      current = title;
    },
    restore(): void {
      if (!active) return;
      active = false;
      if (!current) return;
      if (!nativeWindows) output.write('\u001b[23;2t');
      // CMD and PowerShell restore the shell title when the child exits. Avoid
      // replacing it with Node's executable name during that handoff.
      else if (previous.toLowerCase() !== process.execPath.toLowerCase()) process.title = previous;
    },
  };
}
