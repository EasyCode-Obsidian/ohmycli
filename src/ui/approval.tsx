import { tr } from '../i18n.js';
import React, { useLayoutEffect, useMemo, useState } from 'react';
import { Box, Text, type Key } from 'ink';
import { approvalChoices, approvalOptions } from '../permissions/manager.js';
import { approvalText, type Approvals } from '../permissions/approvals.js';
import { Action } from './chrome.js';
import { palette, terminalColors } from './colors.js';
import { lines } from './display.js';
import { truncateCells } from './layout.js';

export function useApproval(approvals: Approvals, width: number, height: number) {
  useLayoutEffect(() => approvals.attach(), [approvals]);
  const request = approvals.pending;
  const [position, setPosition] = useState({ request, selected: 3, start: 0 });
  const { selected, start } = position.request === request ? position : { selected: 3, start: 0 };
  const columns = Math.min(104, width);
  const border = columns >= 20 && height >= 9 ? 1 : 0;
  const inner = Math.max(1, columns - border * 4);
  const content = useMemo(() => request ? lines(approvalText(request), inner) : [], [request, inner]);
  const capacity = Math.max(1, height - 2 * border - 6);
  const page = Math.min(capacity, content.length);
  const top = Math.min(start, Math.max(0, content.length - page));
  const move = (amount: number) => setPosition({ request, selected, start: Math.max(0, Math.min(content.length - page, top + amount)) });
  const choose = (index: number) => { if (request) approvals.decide(request, approvalChoices[index] ?? 'deny'); };
  const input = (text: string, key: Key) => {
    if (key.escape) choose(3);
    else if (key.pageUp || key.pageDown) move((key.pageUp ? -1 : 1) * page);
    else if (key.home || key.end) move(key.home ? -content.length : content.length);
    else if (key.upArrow || key.downArrow || key.tab) setPosition({ request, selected: (selected + (key.upArrow || key.shift ? 3 : 1)) % 4, start: top });
    else if (/^[1-4]$/.test(text)) setPosition({ request, selected: Number(text) - 1, start: top });
    else if (key.return && key.eventType !== 'repeat' && height >= 7 && width >= 16) choose(selected);
  };
  const rows = Math.min(height, page + 2 * border + 6);
  const dialog = request && <Box position="absolute" left={Math.floor((width - columns) / 2)} top={Math.max(0, Math.floor((height - rows) / 2))}
    width={columns} height={rows} overflow="hidden" flexDirection="column" paddingX={border} backgroundColor={terminalColors.canvas}
    {...(border ? { borderStyle: 'round' as const, borderColor: palette.warning } : {})}>
    <Text bold color={palette.warning} wrap="truncate-end">{truncateCells(tr('需要授权 · {0} 项操作   {1}–{2}/{3}', request.operations.length, top + 1, top + page, content.length), inner)}</Text>
    {height < 7 || width < 16 ? <Text wrap="truncate-end">{tr('放大窗口或 Esc 拒绝')}</Text> : <>
      {content.slice(top, top + page).map(({ text }, index) => <Text key={index} wrap="truncate-end"
        color={text.startsWith('+') ? palette.success : text.startsWith('-') ? palette.error : palette.normal}>{text || ' '}</Text>)}
      <Text color={palette.muted} wrap="truncate-end">{tr('滚轮 / PgUp PgDn 预览 · ↑↓ 选择 · Enter 确认 · Esc 拒绝')}</Text>
      {approvalOptions().map((label, index) => <Action key={label} label={`${index + 1}. ${label}`} width={inner} align="left" indicator
        selected={selected === index} danger={index === 3} onPress={() => choose(index)} />)}
    </>}
  </Box>;
  return { open: Boolean(request), dialog, input, move };
}
