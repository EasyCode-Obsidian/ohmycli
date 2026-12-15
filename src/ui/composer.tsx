import { tr } from '../i18n.js';
import React, { useEffect, useState } from 'react';
import { Box, Text, useCursor, useStdout } from 'ink';
import stringWidth from 'string-width';
import { Action } from './chrome.js';
import { blendColor, palette, terminalColors as colors } from './colors.js';
import type { EditorLayout, ScreenLayout } from './layout.js';
import { useTween } from './motion.js';
import { MouseRegion } from './use-mouse.js';
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const cursorStyle = (blink: boolean): string => blink ? '\u001b[5 q' : '\u001b[6 q';

/** Native TTY cursors blink in the terminal, without React timers or history reloads. */
export function NativeCaret({ x, y, active, blink }: { x: number; y: number; active: boolean; blink: boolean }) {
  const { stdout } = useStdout();
  const { setCursorPosition } = useCursor();
  setCursorPosition(active ? { x, y } : undefined);
  useEffect(() => {
    if (!active) return;
    stdout.write(cursorStyle(blink));
    return () => { stdout.write('\u001b[0 q'); };
  }, [stdout, active, blink]);
  return null;
}

/** A rendering fallback for non-TTY previews and terminals without a native cursor. */
export function CursorCell({ character = '', blink, position }: { character?: string; blink: boolean; position: number }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    setVisible(true);
    if (!blink) return;
    const timer = setInterval(() => setVisible(value => !value), 530);
    timer.unref?.(); return () => clearInterval(timer);
  }, [blink, position, character]);
  return <Text color={palette.accent} inverse={Boolean(character) && visible}>{character || (!blink || visible ? '▏' : ' ')}</Text>;
}

export function Composer({ editor, layout, native, animated, focused, empty, canSubmit, busy, hint, commandOpen, onCommands, onLocate, onSubmit }: {
  editor: EditorLayout; layout: ScreenLayout; native: boolean; animated: boolean; focused: boolean; empty: boolean;
  hint: string; commandOpen: boolean; onCommands: () => void;
  canSubmit: boolean; busy: boolean; onLocate: (row: number, column: number) => void; onSubmit: () => void;
}) {
  const caretX = Math.min(layout.columns - 1, layout.editorLeft + editor.cursorColumn);
  const caretY = Math.min(layout.height - 1, layout.editorTop + editor.cursorRow);
  const row = editor.rows[editor.cursorRow];
  const character = row ? [...graphemes.segment(row.text.slice(editor.cursorOffset))][0]?.segment ?? '' : '';
  const emphasis = useTween(focused ? (canSubmit ? 0.68 : 0.34) : 0, animated, 160);
  const controlWidth = layout.composerWidth - 2 * (layout.composerInset + layout.composerBorder);
  const commandLabel = controlWidth >= 28 ? tr('/ 命令') : '/';
  const commandWidth = stringWidth(commandLabel) + 2;
  const actionGap = controlWidth >= 40 ? 1 : 0;
  const showHint = stringWidth(hint) + commandWidth + layout.sendColumns + actionGap + 2 <= controlWidth;
  const sendLabel = layout.sendColumns < 8 ? '↑' : busy ? tr('↑ 排队') : tr('↑ 发送');
  const sendButton = layout.sendColumns > 0 && <Action label={sendLabel} width={layout.sendColumns}
    ariaLabel={busy ? tr('加入待处理队列') : tr('发送消息')} primary disabled={!canSubmit}
    {...(canSubmit ? { backgroundColor: colors.selected } : {})} onPress={onSubmit} />;
  return <Box width={layout.composerWidth} height={layout.composerRows} flexShrink={0} flexDirection="column"
    borderStyle={layout.composerBorder ? 'round' : undefined} borderColor={blendColor(colors.outline, palette.accent, emphasis)}
    paddingX={layout.composerInset} overflow="hidden">
    <NativeCaret x={caretX} y={caretY} active={native && focused} blink={animated} />
    <Box height={editor.rows.length} flexShrink={0}>
      <MouseRegion width={layout.editorPrefix + layout.editorColumns} height={editor.rows.length}
        flexShrink={0} flexDirection="column" overflow="hidden"
        aria-role="textbox" aria-label={tr('消息输入')} aria-state={{ multiline: true }}
        onPress={({ x, y }) => onLocate(y, x - layout.editorPrefix)}>
        {editor.rows.map((line, index) => {
          const isCaret = focused && index === editor.cursorRow;
          const before = isCaret ? line.text.slice(0, editor.cursorOffset) : line.text;
          const after = isCaret ? line.text.slice(editor.cursorOffset + character.length) : '';
          return <Text key={index} color={colors.foreground} wrap="truncate-end">
            {layout.editorPrefix > 0 && <Text color={focused ? palette.userTitle : palette.muted}>{index === 0 ? '› ' : '  '}</Text>}
            {empty ? <>{!native && focused && <CursorCell blink={animated} position={0} />}<Text color={palette.muted}>{tr('输入消息…')}</Text></>
              : <>{before}{isCaret && (!native ? <CursorCell character={character} blink={animated} position={line.start + editor.cursorOffset} /> : character)}{after}</>}
          </Text>;
        })}
      </MouseRegion>
      {!layout.composerControls && sendButton}
    </Box>
    {layout.composerGap > 0 && <Box height={layout.composerGap} flexShrink={0} />}
    {layout.composerControls > 0 && <Box height={1} flexShrink={0} justifyContent="space-between" overflow="hidden">
      <Text color={palette.muted}>{showHint ? hint : ''}</Text>
      <Box flexShrink={0} gap={actionGap}>
        <Action label={commandLabel} width={commandWidth} tone="info" selected={commandOpen} onPress={onCommands} />
        {sendButton}
      </Box>
    </Box>}
  </Box>;
}
