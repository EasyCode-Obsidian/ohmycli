import stringWidth from 'string-width';
import type { Config } from '../config.js';
import type { DisplayLine } from './display.js';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export interface TerminalSize { columns: number; rows: number }
export interface EditorRow { text: string; start: number; end: number }
export interface EditorCache { previous?: { text: string; limit: number; rows: EditorRow[] } }
export interface EditorLayout {
  rows: EditorRow[]; totalRows: number; firstRow: number;
  cursorRow: number; cursorColumn: number; cursorOffset: number;
}
export interface ScreenGeometry extends TerminalSize {
  height: number; width: number; x: number; mainWidth: number; sidebarWidth: number;
  headerRows: number; footerRows: number; statusRows: number; statusDividerRows: number; noticeRows: number;
  inset: number; composerWidth: number; composerInset: number; composerBorder: number; composerControls: number; composerGap: number;
  editorPrefix: number; editorColumns: number;
  sendColumns: number; maxEditorRows: number;
}
export interface ScreenLayout extends ScreenGeometry {
  contentRows: number; viewportRows: number; auxiliaryRows: number; chatBorder: number;
  menuCount: number; menuHintRows: number; menuBorder: number; composerRows: number; composerLeft: number; composerY: number;
  editorLeft: number; editorTop: number;
}

export function normalizeSize(size: Partial<TerminalSize>, fallback: TerminalSize = { columns: 80, rows: 24 }): TerminalSize {
  return { columns: Number.isFinite(size.columns) && size.columns! > 0 ? Math.floor(size.columns!) : fallback.columns,
    rows: Number.isFinite(size.rows) && size.rows! > 0 ? Math.floor(size.rows!) : fallback.rows };
}

type ChatGeometry = Partial<Pick<Config, 'uiChatWidth' | 'uiExpandedWidth' | 'uiEditorRows'>>;

export function screenGeometry(size: TerminalSize, notice = false, active = false, maxWidth: number | null = null,
  sidebarColumns?: number, options: ChatGeometry = {}): ScreenGeometry {
  const { columns, rows } = normalizeSize(size);
  const height = Math.max(1, rows - 1); // Leave the final terminal row for the renderer's newline.
  const gutters = Math.min(12, Math.floor(columns / 16));
  const availableWidth = columns - gutters;
  const width = Math.max(1, Math.min(maxWidth ?? availableWidth, availableWidth));
  const x = Math.floor((columns - width) / 2);
  const preferredSidebar = width >= 84 && height >= 16 ? Math.max(24, Math.min(34, Math.floor(width / 5))) : 0;
  const sidebarWidth = Math.min(preferredSidebar, Math.max(0, sidebarColumns ?? preferredSidebar));
  const mainWidth = width - (sidebarWidth ? sidebarWidth + 2 : 0);
  const expanded = preferredSidebar > 0 && !sidebarWidth;
  const headerRows = height >= 20 && !expanded ? 3 : height >= 3 ? 1 : 0;
  const footerRows = height >= 6 ? 1 : 0;
  const statusRows = height >= 9 || active && height >= 7 ? 1 : 0;
  const noticeRows = notice && height >= 8 ? 1 : 0;
  const inset = mainWidth >= 9 ? 1 : 0;
  const composerWidth = Math.min(mainWidth, sidebarWidth ? options.uiChatWidth ?? 144 : options.uiExpandedWidth ?? 168);
  const statusDividerRows = Number(active && statusRows > 0 && composerWidth >= 8);
  const composerBorder = height >= 10 && composerWidth >= 19 ? 1 : 0;
  const composerControls = height >= 17 && composerWidth >= 32 ? 1 : 0;
  const composerInset = composerBorder && composerWidth >= 56 ? 2 : inset;
  const composerGap = composerControls && height >= 27 && composerWidth >= 56 ? 1 : 0;
  const editorPrefix = composerWidth >= 9 ? 2 : 0;
  const sendColumns = composerControls && composerWidth >= 56 ? 10
    : composerControls || composerWidth >= 36 ? 8 : composerWidth >= 19 ? 3 : 0;
  const available = height - headerRows - footerRows - statusRows - statusDividerRows - noticeRows - 2 * composerBorder - composerControls - composerGap - 1;
  const maxEditorRows = Math.max(1, Math.min(options.uiEditorRows ?? 12, Math.floor(height / 4), available));
  const editorColumns = Math.max(1, composerWidth - 2 * (composerInset + composerBorder) - editorPrefix - (composerControls ? 0 : sendColumns));
  return { columns, rows, height, width, x, mainWidth, sidebarWidth, headerRows, footerRows, statusRows, statusDividerRows, noticeRows,
    inset, composerWidth, composerInset, composerBorder, composerControls, composerGap, editorPrefix, editorColumns, sendColumns, maxEditorRows };
}

function rowAt(rows: EditorRow[], offset: number): number {
  let low = 0, high = rows.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]!.start <= offset) low = middle;
    else high = middle;
  }
  return low;
}

function wrapEditor(text: string, limit: number, cache?: EditorCache): EditorRow[] {
  const previous = cache?.previous;
  let start = 0;
  let all: EditorRow[] = [];
  if (previous && limit === previous.limit) {
    if (previous.text === text) return previous.rows;
    const length = Math.min(text.length, previous.text.length);
    let common = 0;
    while (common < length && text.charCodeAt(common) === previous.text.charCodeAt(common)) common++;
    const restart = Math.max(0, rowAt(previous.rows, Math.max(0, common - 1)) - 1);
    start = previous.rows[restart]!.start;
    all = previous.rows.slice(0, restart);
  }
  let row: EditorRow = { text: '', start, end: start };
  let cells = 0;
  for (const segment of graphemes.segment(text.slice(start))) {
    const index = start + segment.index;
    if (segment.segment === '\n') { all.push(row); row = { text: '', start: index + 1, end: index + 1 }; cells = 0; continue; }
    const width = stringWidth(segment.segment);
    if (row.text && cells + width > limit) { all.push(row); row = { text: '', start: index, end: index }; cells = 0; }
    row.text += segment.segment; row.end = index + segment.segment.length; cells += width;
  }
  all.push(row);
  if (cache) cache.previous = {text, limit, rows: all};
  return all;
}

export function layoutEditor(text: string, cursor: number, columns: number, maxRows: number, cache?: EditorCache): EditorLayout {
  const all = wrapEditor(text, Math.max(1, columns - 1), cache);
  const bounded = Math.min(text.length, Math.max(0, cursor));
  const cursorRow = rowAt(all, bounded);
  const target = all[cursorRow]!;
  const cursorOffset = bounded === target.end ? target.text.length : graphemes.segment(target.text).containing(bounded - target.start)?.index ?? 0;
  const count = Math.max(1, maxRows);
  const firstRow = Math.max(0, Math.min(cursorRow - count + 1, all.length - count));
  return { rows: all.slice(firstRow, firstRow + count), totalRows: all.length, firstRow,
    cursorRow: cursorRow - firstRow, cursorColumn: stringWidth(target.text.slice(0, cursorOffset)), cursorOffset };
}

export function moveVisualCursor(text: string, cursor: number, columns: number, direction: -1 | 1, cache?: EditorCache): number {
  const layout = layoutEditor(text, cursor, columns, Number.MAX_SAFE_INTEGER, cache);
  const target = layout.rows[layout.cursorRow + direction];
  if (!target) return cursor;
  let cells = 0; let offset = 0;
  for (const segment of graphemes.segment(target.text)) {
    const width = stringWidth(segment.segment);
    if (cells + width > layout.cursorColumn) break;
    cells += width; offset = segment.index + segment.segment.length;
  }
  return target.start + offset;
}

export function editorIndexAt(row: EditorRow, column: number): number {
  let cells = 0;
  for (const segment of graphemes.segment(row.text)) {
    const width = stringWidth(segment.segment);
    if (column < cells + width / 2) return row.start + segment.index;
    cells += width;
  }
  return row.end;
}

export function finishLayout(geometry: ScreenGeometry, editorRows: number, requestedMenu: number, auxiliary = false, panelView = false, frameChat = false): ScreenLayout {
  const composerRows = editorRows + 2 * geometry.composerBorder + geometry.composerControls + geometry.composerGap;
  const available = Math.max(0, geometry.height - geometry.headerRows - geometry.footerRows - geometry.statusRows - geometry.statusDividerRows - geometry.noticeRows - composerRows);
  const showHeading = auxiliary && available >= (requestedMenu ? 3 : 2);
  const headingRoom = geometry.height >= 18 && available >= (requestedMenu ? 11 : 8);
  const auxiliaryRows = showHeading ? headingRoom ? panelView ? 3 : 2 : 1 : 0;
  const remaining = available - auxiliaryRows;
  const menuSpace = remaining - Number(remaining >= 2);
  const borderBudget = geometry.composerWidth >= 26 && menuSpace >= 4 ? 2 : 0;
  const hintBudget = borderBudget && geometry.height >= 17 && menuSpace >= 6 ? 1 : 0;
  const menuCount = Math.max(0, Math.min(5, requestedMenu, menuSpace - borderBudget - hintBudget));
  const menuBorder = menuCount ? borderBudget : 0;
  const menuHintRows = menuCount ? hintBudget : 0;
  const menuRows = menuCount + menuHintRows + menuBorder;
  const paneRows = Math.max(0, available - menuRows);
  const chatBorder = Number(frameChat && geometry.composerBorder && paneRows + geometry.statusDividerRows - auxiliaryRows >= 7);
  const viewportRows = paneRows + (chatBorder ? geometry.statusDividerRows : 0);
  const composerLeft = geometry.x + geometry.width - geometry.mainWidth + Math.floor((geometry.mainWidth - geometry.composerWidth) / 2);
  const composerY = geometry.height - geometry.footerRows - composerRows;
  return { ...geometry, composerRows, auxiliaryRows, menuCount, menuHintRows, menuBorder, viewportRows, chatBorder,
    statusDividerRows: chatBorder ? 0 : geometry.statusDividerRows,
    contentRows: Math.max(0, viewportRows - auxiliaryRows - 2 * chatBorder), composerLeft, composerY,
    editorLeft: composerLeft + geometry.composerInset + geometry.composerBorder + geometry.editorPrefix,
    editorTop: composerY + geometry.composerBorder };
}

export function truncateCells(text: string, columns: number, side: 'start' | 'end' = 'end'): string {
  if (columns <= 0) return '';
  if (stringWidth(text) <= columns) return text;
  let result = ''; let width = 0;
  const segments = graphemes.segment(text);
  const fromStart = side === 'start';
  for (const { segment } of fromStart ? [...segments].reverse() : segments) {
    const next = stringWidth(segment);
    if (width + next > columns - 1) break;
    result = fromStart ? segment + result : result + segment;
    width += next;
  }
  return fromStart ? '…' + result : result + '…';
}

export interface ViewportState {
  key: string; width: number; rows: number; offset: number; count: number;
  anchor: DisplayLine['anchor'];
  anchorInset?: number;
}
export function resolveViewport(content: DisplayLine[], rows: number, offset: number, tail: boolean, key: string, width: number, previous?: ViewportState | null): {
  start: number; end: number; offset: number; scrollOffset: number; anchor: DisplayLine['anchor']; anchorInset: number;
} {
  const maximum = Math.max(0, content.length - rows);
  const normalized = previous && previous.key !== key ? 0 : Math.min(maximum, Math.max(0, offset));
  let start = tail ? maximum - normalized : normalized;
  const unchangedPosition = previous?.key === key && previous.offset === offset;
  const savedAnchor = unchangedPosition && (!tail || offset > 0) ? previous.anchor : undefined;
  let anchor = savedAnchor;
  let anchorInset = anchor ? previous?.anchorInset ?? 0 : 0;
  const reflow = previous && (previous.width !== width || previous.rows !== rows || previous.count !== content.length);
  if (savedAnchor && reflow) {
    const match = content.findLastIndex(line => line.anchor?.key === savedAnchor.key && line.anchor.offset <= savedAnchor.offset);
    if (match >= 0) start = Math.max(0, Math.min(maximum, match - anchorInset));
    else anchor = undefined;
  }
  const end = Math.min(content.length, start + rows);
  if (!anchor) {
    anchorInset = 0;
    for (let index = start; index < end; index++) {
      const visibleAnchor = content[index]!.anchor;
      if (!visibleAnchor) continue;
      anchor = visibleAnchor;
      anchorInset = index - start;
      break;
    }
  }
  const viewOffset = tail ? maximum - start : start;
  // A maximized window can reveal all history temporarily. Keep the saved position for the next shrink.
  const scrollOffset = tail && maximum === 0 && savedAnchor && anchor === savedAnchor ? offset : viewOffset;
  return { start, end, offset: viewOffset, scrollOffset, anchor, anchorInset };
}
