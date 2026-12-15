import { tr, localized } from '../i18n.js';
import React from 'react';
import { Box, Text } from 'ink';
import { Action } from './chrome.js';
import { palette } from './colors.js';

const wordmark = [
  ['    █              ', '    █  ▀'],
  ['█▀█ █▀█ █▀▄▀█ █ █  ', '█▀▀ █  █'],
  ['█▄█ █ █ █ ▀ █ ▀▀█  ', '█▄▄ ▀▄ █'],
  ['              ▀▀▀  ', ''],
];

const shortcuts = localized(() => [
  ['/sessions', tr('继续历史对话')],
  ['/models', tr('管理模型接口')],
  ['/help', tr('查看快捷键')],
] as const);

export function Welcome({ width, rows, onCommand }: { width: number; rows: number; onCommand: (command: string) => void }) {
  if (width < 26 || rows < 5) return null;
  const showLogo = width >= 34 && rows >= 11 && process.env.INK_SCREEN_READER !== 'true';
  return <Box width={width} height={rows} flexDirection="column" alignItems="center" justifyContent="center" flexShrink={0}>
    {showLogo && <Box width={27} flexDirection="column" marginBottom={rows >= 15 ? 2 : 1} aria-hidden>
      {wordmark.map(([prefix, suffix], index) => <Text key={index} color={palette.accent}>
        {prefix}<Text color={palette.userTitle}>{suffix}</Text>
      </Text>)}
    </Box>}
    {shortcuts().map(([command, summary]) => <Action key={command} label={command} suffix={summary}
      ariaLabel={`${command} ${summary}`} tone="info" align="left" width={Math.min(33, width)} onPress={() => onCommand(command)} />)}
  </Box>;
}
