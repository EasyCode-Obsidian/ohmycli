export interface EditorState { text: string; cursor: number }
export interface EditorKey { leftArrow?: boolean; rightArrow?: boolean; upArrow?: boolean; downArrow?: boolean; backspace?: boolean; delete?: boolean; home?: boolean; end?: boolean; ctrl?: boolean; meta?: boolean; return?: boolean; shift?: boolean }
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const boundaries = (text: string): number[] => [...segments.segment(text)].map(segment => segment.index).concat(text.length);
export function editInput(state: EditorState, input: string, key: EditorKey): EditorState {
  const { text, cursor } = state;
  const points = boundaries(text);
  const previous = points.filter(i => i < cursor).at(-1) ?? 0;
  const next = points.find(i => i > cursor) ?? text.length;
  if (key.leftArrow) return { text, cursor: previous };
  if (key.rightArrow) return { text, cursor: next };
  if (key.upArrow || key.downArrow) {
    const start = cursor === 0 ? 0 : text.lastIndexOf('\n', cursor - 1) + 1;
    const endIndex = text.indexOf('\n', cursor);
    const end = endIndex < 0 ? text.length : endIndex;
    const column = [...segments.segment(text.slice(start, cursor))].length;
    if (key.upArrow && start === 0 || key.downArrow && end === text.length) return state;
    const targetStart = key.upArrow ? (start <= 1 ? 0 : text.lastIndexOf('\n', start - 2) + 1) : end + 1;
    const targetEnd = key.upArrow ? start - 1 : text.indexOf('\n', targetStart);
    const target = text.slice(targetStart, targetEnd < 0 ? text.length : targetEnd);
    const offset = boundaries(target)[Math.min(column, [...segments.segment(target)].length)] ?? target.length;
    return { text, cursor: targetStart + offset };
  }
  if (key.home || key.ctrl && input === 'a') return { text, cursor: cursor === 0 ? 0 : text.lastIndexOf('\n', cursor - 1) + 1 };
  if (key.end || key.ctrl && input === 'e') { const end = text.indexOf('\n', cursor); return { text, cursor: end < 0 ? text.length : end }; }
  if (key.backspace) return { text: text.slice(0, previous) + text.slice(cursor), cursor: previous };
  if (key.delete) return { text: text.slice(0, cursor) + text.slice(next), cursor };
  if (key.ctrl && input === 'u') { const start = cursor === 0 ? 0 : text.lastIndexOf('\n', cursor - 1) + 1; return { text: text.slice(0, start) + text.slice(cursor), cursor: start }; }
  if (key.ctrl && input === 'w') { const start = text.slice(0, cursor).replace(/\S+\s*$/u, '').length; return { text: text.slice(0, start) + text.slice(cursor), cursor: start }; }
  if (key.ctrl && input !== 'j') return state;
  const insertion = key.return || key.ctrl && input === 'j' ? '\n' : input.replaceAll('\r\n', '\n').replaceAll('\r', '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  return { text: text.slice(0, cursor) + insertion + text.slice(cursor), cursor: cursor + insertion.length };
}
