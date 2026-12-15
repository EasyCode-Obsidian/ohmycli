import React, { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Text, type Key } from 'ink';
import type { BtwAddon } from '../addons/btw.js';
import { cleanText, mainActivity, type MainUpdate } from '../addons/btw-context.js';
import type { ActivityState } from '../controller.js';
import { tr } from '../i18n.js';
import { terminalText } from '../security.js';
import type { ConversationEvent } from '../store.js';
import type { Session } from '../types.js';
import { Action, ViewRows } from './chrome.js';
import { palette, terminalColors } from './colors.js';
import { CursorCell } from './composer.js';
import { blank, lines, oneLine, section, type DisplayLine } from './display.js';
import { editInput, type EditorState } from './editor.js';
import { editorIndexAt, layoutEditor, moveVisualCursor, resolveViewport, truncateCells, type EditorCache, type ViewportState } from './layout.js';
import type { MarkdownCache } from './markdown.js';
import { appendMessage, messageLines } from './messages.js';
import { MouseRegion } from './use-mouse.js';

export interface BtwControls {
  input(text: string, key: Partial<Key>): void;
  scroll(amount: number): void;
}
interface BtwProps {
  ref: React.Ref<BtwControls>;
  btw: BtwAddon;
  session: Session;
  events: ConversationEvent[];
  progress: ActivityState | undefined;
  live: string | undefined;
  summary: string | undefined;
  width: number;
  height: number;
  visible: boolean;
  focused: boolean;
  focus: (focused: boolean) => void;
  userName: string;
  assistantName: string;
  language: string;
}

const draft = (text = ''): EditorState => ({ text, cursor: text.length });

function updateLabel(update: MainUpdate) {
  if (update.kind === 'tool') return (update.ok === undefined ? '◌ ' : update.ok ? '✓ ' : '× ') + tr('工具');
  return { user: tr('你'), assistant: tr('助手'), summary: tr('公开推理摘要'), plan: tr('计划'), focus: tr('当前任务'),
    phase: tr('阶段'), handoff: tr('交接说明'), question: tr('待确认'), stream: tr('输出中') }[update.kind];
}

export const BtwSidebar = React.memo(function BtwSidebar({ ref, btw, session, events, progress, live, summary, width, height, visible, focused, focus,
  userName, assistantName, language }: BtwProps) {
  useSyncExternalStore(btw.subscribe, btw.getRevision, btw.getRevision);
  const [editor, edit] = useState(draft);
  const [review, setReview] = useState<EditorState | null>(null);
  const [updatesOpen, showUpdates] = useState(false);
  const [notice, notify] = useState('');
  const [offset, setOffset] = useState(0);
  const submitted = useRef<EditorState | null>(null);
  const previous = useRef<ViewportState | null>(null);
  const cache = useMemo<EditorCache>(() => ({}), []);
  const stream = useMemo<MarkdownCache>(() => [], [btw.question, btw.busy]);
  const main = useMemo(() => mainActivity(session, events.slice(-48), progress, summary), [session, events, progress, summary, language]);
  const latest = live ? { kind: 'stream' as const, text: cleanText(live).slice(-1200) } : main.updates.at(-1);
  const border = Number(width >= 12 && height >= 8);
  const padding = Number(width >= 28);
  const inner = Math.max(1, width - 2 * (border + padding));
  const body = Math.max(1, inner - 1);
  const available = height - 2 * border;
  const input = review ?? editor;
  const update = review ? setReview : edit;
  const columns = Math.max(1, inner - 2);
  const safe = useMemo(() => terminalText(input.text), [input.text]);
  const layout = useMemo(() => layoutEditor(safe, safe === input.text ? input.cursor : terminalText(input.text.slice(0, input.cursor)).length,
    columns, Math.min(5, Math.max(1, Math.floor(available / 4))), cache), [safe, input, columns, available, cache]);
  const header = available >= 5;
  const status = available >= 7;
  const preview = available >= 11 && !updatesOpen;
  const rule = available >= 10;
  const controls = available >= 4;
  const banner = notice || (review ? tr('审核通知 · Enter 发送 · Esc 取消') : '');
  const bannerRow = Boolean(banner) && available >= 6;
  const rows = Math.max(0, available - layout.rows.length - Number(header) - Number(status) - Number(preview)
    - 2 * Number(rule) - Number(controls) - Number(bannerRow));
  const history = useMemo(() => {
    const result: DisplayLine[] = [];
    const options = { timestamp: undefined, compact: true, roomy: false, userName, assistantName };
    for (const [index, turn] of btw.turns.entries()) {
      appendMessage(result, messageLines(turn.question, body, 'user', 'q:' + index, options), body, false);
      appendMessage(result, messageLines(turn.answer, body, 'assistant', 'a:' + index, options), body, false);
    }
    if (btw.question) appendMessage(result, messageLines(btw.question, body, 'user', 'question', options), body, false);
    return result;
  }, [btw.turns, btw.question, body, userName, assistantName, language]);
  const chat = useMemo(() => {
    const result = [...history];
    if (btw.answer) appendMessage(result, messageLines(cleanText(btw.answer), body, 'assistant', 'reply', { timestamp: undefined,
      assistantName, compact: true, roomy: false, streaming: true, streamCache: stream }), body, false);
    else if (btw.busy) result.push(blank, ...lines('◌ ' + tr('思考中'), body, 'accent'));
    else if (btw.error) result.push(blank, ...lines(btw.error, body, 'error'), ...lines(tr('↑ 取回问题'), body, 'muted'));
    if (!result.length) result.push(...lines(tr('在这里单独提问'), body, 'assistantTitle'), blank,
      ...lines(tr('侧聊可以查看主线程进展，不会打断任务。'), body, 'secondary'), blank,
      ...lines(tr('Ctrl+O 查看动态 · Ctrl+N 起草通知'), body, 'muted'));
    return result;
  }, [history, btw.answer, btw.busy, btw.error, body, assistantName, stream, language]);
  const content = useMemo(() => {
    if (!updatesOpen) return chat;
    const result: DisplayLine[] = [];
    const updates = live ? [...main.updates, { kind: 'stream' as const, text: cleanText(live).slice(-1200) }] : main.updates;
    for (const [index, item] of updates.entries()) {
      const key = 'main:' + index;
      result.push(section(updateLabel(item), body, key, '', item.ok === false ? 'error' : item.ok ? 'success' : 'heading'),
        ...lines(item.text, body, 'secondary', key + ':text'));
    }
    return result.length ? result : lines(tr('暂无主线程动态。'), body, 'muted');
  }, [updatesOpen, chat, main, live, body, language]);
  const mode = updatesOpen ? 'updates' : 'chat';
  const fitted = resolveViewport(content, rows, offset, true, mode, body, previous.current);
  const maximum = Math.max(0, content.length - rows);
  useLayoutEffect(() => {
    previous.current = { key: mode, width: body, rows, count: content.length, offset: fitted.scrollOffset,
      anchor: fitted.anchor, anchorInset: fitted.anchorInset };
    if (offset !== fitted.scrollOffset) setOffset(fitted.scrollOffset);
  });
  const scroll = (amount: number) => setOffset(value => Math.max(0, Math.min(maximum, value - amount)));
  const fail = (error: unknown) => notify(terminalText(error instanceof Error ? error.message : String(error)));
  function toggleUpdates() {
    focus(true);
    showUpdates(!updatesOpen);
    setOffset(0);
  }
  function prepare(text = editor.text.trim() || btw.turns.at(-1)?.answer || '') {
    focus(true);
    notify('');
    showUpdates(false);
    setReview(draft(text));
  }
  function send() {
    if (submitted.current === input) return;
    const text = input.text.trim();
    try {
      if (review) {
        btw.notifyMain(text);
        submitted.current = input;
        setReview(null);
        notify(tr('✓ 已通知主线程'));
        return;
      }
      if (!text || text === '/btw') { if (text) btw.close(); return; }
      if (/^\/notify(?:\s|$)/.test(text)) {
        prepare(text.slice(7).trim() || btw.turns.at(-1)?.answer || '');
      } else if (text === '/clear' || text === '/btw clear') {
        btw.clear();
        notify(tr('侧聊已清空'));
      } else {
        if (btw.busy) { notify(tr('侧聊正在回复，Ctrl+C 停止。')); return; }
        notify('');
        void btw.ask(text).catch(fail);
      }
      submitted.current = input;
      showUpdates(false);
      edit(draft());
      setOffset(0);
    } catch (error) { fail(error); }
  }
  useImperativeHandle(ref, () => ({ scroll, input(text, key) {
    if (key.eventType === 'repeat' && (key.return || key.escape || key.ctrl)) return;
    if (key.escape || key.ctrl && text === 'c') {
      if (review) { setReview(null); notify(''); }
      else if (key.ctrl && btw.busy) { btw.cancel(); notify(''); }
      else if (updatesOpen) toggleUpdates();
      else btw.close();
      return;
    }
    if (key.ctrl && text === 'n') { if (!review) prepare(); return; }
    if (key.ctrl && text === 'o') { toggleUpdates(); return; }
    if (key.pageUp || key.pageDown) { scroll((key.pageUp ? -1 : 1) * Math.max(1, rows - 1)); return; }
    if (key.ctrl && key.end) { setOffset(0); return; }
    if (key.upArrow && !input.text && !review && !updatesOpen) { edit(draft(btw.question || btw.turns.at(-1)?.question)); return; }
    if (key.upArrow || key.downArrow) {
      if (updatesOpen) { scroll(key.upArrow ? -1 : 1); return; }
      update({ ...input, cursor: moveVisualCursor(input.text, input.cursor, columns, key.upArrow ? -1 : 1, cache) });
      return;
    }
    const paste = text.length > 1 && /[\r\n]/.test(text);
    if (key.return && !key.meta && !key.shift && text !== '\n' && !paste) {
      if (updatesOpen && !text.trim() && !input.text) toggleUpdates();
      else send();
      return;
    }
    notify('');
    showUpdates(false);
    update(editInput(input, text, paste ? {} : key));
  } }));
  if (!visible) return null;
  const divider = rule && <Box flexShrink={0} height={1}><Text color={terminalColors.outline}>{'─'.repeat(inner)}</Text></Box>;
  const accent = review ? palette.warning : focused ? palette.accent : palette.muted;
  return <Box width={width} height={height} borderStyle={border ? 'round' : undefined} borderColor={accent}
    flexDirection="column" paddingX={padding} overflow="hidden" flexShrink={0}>
    {header && <Box height={1} flexShrink={0} justifyContent="space-between" overflow="hidden">
      <Action label={tr('BTW 侧聊')} selected={focused} onPress={() => focus(true)} />
      {inner >= 30 && <Action label={focused ? tr('Tab 主对话') : tr('Tab 侧聊')} onPress={() => focus(!focused)} />}
      <Action label="Esc ×" onPress={() => btw.close()} />
    </Box>}
    {status && <MouseRegion height={1} width={inner} flexShrink={0} justifyContent="space-between" onPress={toggleUpdates}>
      <Text color={palette.info} wrap="truncate-end">{truncateCells((updatesOpen ? '▾ ' : '▸ ') + tr('主线程') + ' · ' + main.status, inner - 7)}</Text>
      <Text color={palette.muted}>Ctrl+O</Text>
    </MouseRegion>}
    {preview && <MouseRegion height={1} width={inner} onPress={toggleUpdates}>
      <Text color={palette.muted} wrap="truncate-end">{truncateCells(latest ? updateLabel(latest) + ' · ' + oneLine(latest.text) : tr('暂无主线程动态。'), inner)}</Text>
    </MouseRegion>}
    {divider}
    {rows > 0 && <ViewRows visible={content.slice(fitted.start, fitted.end)} rows={rows} width={body} rail start={fitted.start}
      total={content.length} animated={false} appear={false} contrast={1} onItem={() => {}} onSessionAction={() => {}}
      onScrollTo={row => setOffset(Math.min(maximum, Math.max(0, maximum - row)))} />}
    {divider}
    {bannerRow && <Text color={review ? palette.warning : palette.info} wrap="truncate-end">{truncateCells(banner, inner)}</Text>}
    <MouseRegion width={inner} height={layout.rows.length} flexDirection="column" flexShrink={0} overflow="hidden" aria-role="textbox"
      aria-label={review ? tr('通知主线程') : tr('BTW 侧聊')} onPress={({ x, y }) => {
        focus(true);
        const row = layout.rows[y];
        if (row) update({ ...input, cursor: input.text === safe ? editorIndexAt(row, x - 2) : input.text.length });
      }}>
      {layout.rows.map((row, index) => {
        const caret = focused && index === layout.cursorRow;
        const cursor = layout.cursorOffset;
        return <Text key={index} wrap="truncate-end" color={palette.normal}>
          <Text color={accent}>{index ? '  ' : review ? '↗ ' : '› '}</Text>
          {caret ? <>{row.text.slice(0, cursor)}<CursorCell blink={false} position={input.cursor} />{row.text.slice(cursor)}</> : row.text}
          {!input.text && <Text color={palette.muted}>{review ? tr('请输入通知内容。') : tr('输入消息…')}</Text>}
        </Text>;
      })}
    </MouseRegion>
    {controls && <Box width={inner} height={1} justifyContent="space-between" flexShrink={0} overflow="hidden">
      {review ? <Action label={tr('取消')} onPress={() => { setReview(null); notify(''); }} />
        : <Action label={'Ctrl+N ' + tr('通知主线程')} width={Math.min(20, Math.max(1, inner - 10))} onPress={() => prepare()} />}
      {btw.busy && !review ? <Action label="Ctrl+C ■" danger onPress={() => btw.cancel()} />
        : <Action label={review ? tr('确认发送') : tr('↑ 发送')} primary disabled={!input.text.trim()} onPress={send} />}
    </Box>}
  </Box>;
});
