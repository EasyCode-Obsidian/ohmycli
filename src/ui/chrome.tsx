import { tr, localized } from '../i18n.js';
import React, { useContext, useState } from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import type { ContextBudgetPresentation } from '../budget.js';
import type { Store } from '../store.js';
import { VERSION } from '../version.js';
import { budgetLabel } from './budget-label.js';
import { blendColor, palette, terminalColors as colors } from './colors.js';
import type { CompletionItem } from './commands.js';
import { truncateCells, type ScreenLayout } from './layout.js';
import { StreamCursor, TerminalMotion, useTween } from './motion.js';
import { MouseRegion } from './use-mouse.js';
import { sessionActionWidths, number, oneLine, type DisplayLine, type SessionAction, type Tone } from './view.js';

export const panelLabels = localized(() => ({ chat: tr('对话'), tasks: tr('计划'), running: tr('运行中'), sessions: tr('会话'), changes: tr('变更'), metrics: tr('用量'), memory: tr('记忆'), settings: tr('设置'), interfaces: tr('模型接口管理'), help: tr('帮助') } as const));
export type Panel = keyof ReturnType<typeof panelLabels>;
export interface PanelAction { label: string; onPress: () => void; danger?: boolean; primary?: boolean }

export function Action({ label, onPress, width = stringWidth(label) + 2, selected = false, primary = false, disabled = false,
  danger = false, ariaLabel = label, align = 'center', indicator = false, suffix = '', backgroundColor, tone = danger ? 'error' : 'secondary' }: {
  label: string; onPress: () => void; width?: number; selected?: boolean; primary?: boolean; disabled?: boolean;
  danger?: boolean; ariaLabel?: string; align?: 'left' | 'center'; indicator?: boolean; suffix?: string; backgroundColor?: string; tone?: Tone;
}) {
  const animated = useContext(TerminalMotion);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const feedback = useTween(disabled ? 0 : pressed ? 1 : hovered ? 0.65 : 0, animated && !disabled, 130);
  const padding = width >= 3 ? 1 : 0;
  const active = !disabled && (selected || primary);
  const accent = danger ? palette.error : palette.accent;
  const resting = disabled ? palette.muted : active ? accent : palette[tone];
  const color = blendColor(resting, resting === accent ? colors.foreground : accent, feedback);
  const base = backgroundColor ?? (selected && indicator ? colors.selected : undefined);
  const fill = base ? blendColor(base, accent, feedback * 0.15)
    : feedback > 0 ? blendColor(colors.canvas, colors.selected, feedback * 0.65) : undefined;
  const markWidth = indicator ? 2 : 0;
  const suffixWidth = suffix ? stringWidth(suffix) + 1 : 0;
  return <MouseRegion width={width} height={1} flexShrink={0} paddingX={padding}
    justifyContent={align === 'center' ? 'center' : suffix ? 'space-between' : 'flex-start'} overflow="hidden"
    backgroundColor={fill}
    aria-role="button" aria-label={ariaLabel} aria-state={{ selected, disabled }} onPress={disabled ? undefined : onPress}
    onHover={disabled ? undefined : setHovered} onPressed={disabled ? undefined : setPressed}>
    <Text wrap="truncate-end" bold={active} color={color}>
      {indicator && <Text color={palette.accent}>{selected ? '▏ ' : '  '}</Text>}
      {truncateCells(label, width - 2 * padding - markWidth - suffixWidth)}
    </Text>
    {suffix && <Text color={selected ? colors.secondary : palette.muted} wrap="truncate-end">{suffix}</Text>}
  </MouseRegion>;
}

export function TerminalHeader({ layout, workspace, budget, usage, usageOpen, sidebarOpen, onSidebar, onContext, onUsage }: {
  layout: ScreenLayout; workspace: string; budget: ContextBudgetPresentation; usage: string; usageOpen: boolean; sidebarOpen: boolean;
  onSidebar?: (() => void) | undefined; onContext: () => void; onUsage: () => void;
}) {
  const { width, headerRows } = layout;
  if (!headerRows) return null;
  const inset = width >= 9 ? 1 : 0;
  const usable = width - 2 * inset;
  const brand = usable >= 48 ? `ohmycli ${VERSION}` : 'ohmycli';
  const toggle = usable >= 28 ? tr('◫ 侧栏') : '◫';
  const toggleCells = stringWidth(toggle) + 2;
  const toggleWidth = onSidebar && usable >= stringWidth(brand) + toggleCells ? toggleCells : 0;
  const contextName = tr('上下文');
  const contextMinimum = usable >= 31 ? stringWidth(contextName) + 2 : 0;
  const infoSpace = usable - stringWidth(brand) - toggleWidth;
  const usageChoices = [...(usable >= 60 ? [tr('会话用量 {0}', usage)] : []), tr('用量 {0}', usage), tr('用量')];
  const usageLabel = usageChoices.find(label => stringWidth(label) + 2 + (contextMinimum ? contextMinimum + 1 : 0) <= infoSpace) ?? '';
  const usageWidth = usageLabel ? stringWidth(usageLabel) + 2 : 0;
  const divider = contextMinimum > 0 && Boolean(usageLabel);
  const contextSpace = contextMinimum ? Math.min(52, infoSpace - usageWidth - Number(divider)) : 0;
  const meterWidth = contextSpace >= 40 && budget.inputSource === 'prepared' ? 6 : 0;
  const meterSpace = meterWidth ? meterWidth + 1 : 0;
  const emptyLabel = tr('上下文  上限 {0}', number(budget.budget.effectiveMaxTokens));
  const inputLabel = budgetLabel(budget, contextSpace - meterSpace - 2);
  const fallback = stringWidth(emptyLabel) + 2 <= contextSpace ? emptyLabel : contextName;
  const label = contextSpace ? inputLabel.startsWith(tr('上限')) ? contextName : inputLabel || fallback : '';
  const labelWidth = label ? stringWidth(label) + 2 : 0;
  const pathWidth = infoSpace - labelWidth - meterSpace - usageWidth - Number(divider) - 3;
  const path = stringWidth(workspace) <= pathWidth ? workspace : workspace.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace;
  const filled = Math.min(meterWidth, Math.round(meterWidth * (budget.inputTokens ?? 0) / budget.budget.effectiveMaxTokens));
  return <Box height={headerRows} paddingY={headerRows === 3 ? 1 : 0} paddingX={inset} width={width}
    flexShrink={0} justifyContent="space-between" overflow="hidden">
    <Box>
      <Text wrap="truncate-end" bold color={palette.accent}>{truncateCells(brand, usable)}</Text>
      {onSidebar && toggleWidth > 0 && <Action label={toggle} width={toggleWidth} selected={sidebarOpen} onPress={onSidebar} />}
      {pathWidth >= 4 && <Box marginLeft={1}><Text color={palette.muted}>{truncateCells(path, pathWidth)}</Text></Box>}
    </Box>
    {(label || usageLabel) && <Box flexShrink={0}>
      {meterWidth > 0 && <Text aria-hidden><Text color={palette.info}>{'━'.repeat(filled)}</Text><Text color={colors.outline}>{'─'.repeat(meterWidth - filled)} </Text></Text>}
      {label && <Action label={label} width={labelWidth} onPress={onContext} />}
      {divider && <Text color={colors.outline} aria-hidden>│</Text>}
      {usageLabel && <Action label={usageLabel} width={usageWidth} tone="info" selected={usageOpen} onPress={onUsage} />}
    </Box>}
  </Box>;
}

export function Sidebar({ width, height, overlay, panel, sessionId, sessions, plan, changes, jobs, onPanel, onNew, onSession, onDelete }: {
  width: number; height: number; panel: Panel; sessionId: string; sessions: ReturnType<Store['sessions']>;
  overlay: boolean;
  plan: string; changes: number; jobs: number; onPanel: (panel: Panel) => void; onNew: () => void; onSession: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const inset = width >= 13 ? 1 : 0;
  const contentWidth = width - 2 - 2 * inset;
  const rows = height - 2;
  const navigation: { panel: Panel; suffix?: string }[] = [
    { panel: 'running', suffix: jobs ? String(jobs) : '' }, { panel: 'tasks', suffix: plan }, { panel: 'changes', suffix: changes ? String(changes) : '' },
    { panel: 'metrics' }, { panel: 'memory' }, { panel: 'sessions' },
  ];
  const spacious = rows >= 15;
  const showSettings = rows >= 2;
  const showChat = rows >= 3;
  const showHelp = rows >= 10;
  const fixedRows = 1 + Number(showSettings) + Number(showChat) + Number(showHelp) + 2 * Number(spacious);
  const shownNav = navigation.slice(0, Math.max(0, rows - fixedRows));
  const historyGap = Number(spacious);
  const historyRows = Math.min(6, Math.max(0, rows - fixedRows - shownNav.length - 1 - historyGap));
  const recent = sessions.filter(item => !item.archived).slice(0, historyRows);
  if (width < 6 || height < 3) return <Box width={width} height={height} flexShrink={0} />;
  const content = <Box height={rows} flexShrink={0} flexDirection="column" paddingX={inset}
    backgroundColor={overlay ? colors.surface : undefined}>
    {spacious && <Box height={1} flexShrink={0} />}
    <Action label={tr('+ 新会话')} width={contentWidth} primary align="left" onPress={onNew} />
    {spacious && <Box height={1} flexShrink={0} />}
    {showChat && <Action label={tr('对话')} width={contentWidth} align="left" indicator selected={panel === 'chat'} onPress={() => onPanel('chat')} />}
    {shownNav.map(item => <Action key={item.panel} label={panelLabels()[item.panel]} width={contentWidth}
      suffix={contentWidth >= 14 ? item.suffix ?? '' : ''} align="left" indicator selected={panel === item.panel} onPress={() => onPanel(item.panel)} />)}
    {recent.length > 0 && <>
      {historyGap > 0 && <Box height={1} flexShrink={0} />}
      <Text color={palette.heading} wrap="truncate-end">{tr(' 最近会话')}</Text>
      {recent.map(item => <Box key={item.id} width={contentWidth} height={1} flexShrink={0} overflow="hidden">
        <Action label={oneLine(item.title)} width={contentWidth - 3}
          align="left" indicator selected={item.id === sessionId && panel === 'chat'} onPress={() => onSession(item.id)} />
        <Action label="×" ariaLabel={tr('删除会话 {0}', oneLine(item.title))} tone="muted" danger disabled={item.status === 'running'} onPress={() => onDelete(item.id)} />
      </Box>)}
    </>}
    <Box flexGrow={1} />
    {showSettings && <Action label={tr('设置')} width={contentWidth} align="left" indicator selected={panel === 'settings' || panel === 'interfaces'} onPress={() => onPanel('settings')} />}
    {showHelp && <Action label={tr('帮助')} width={contentWidth} align="left" indicator selected={panel === 'help'} onPress={() => onPanel('help')} />}
  </Box>;
  return <Box width={width} height={height} flexShrink={0} flexDirection="column" overflow="hidden"
    borderStyle="round" borderColor={colors.outline}>
    {content}
  </Box>;
}

export function DeleteDialog({ title, description, width, height, onCancel, onDelete, verb = tr('删除') }: {
  title: string; description: string; width: number; height: number; onCancel: () => void; onDelete: () => void; verb?: string;
}) {
  const dialogWidth = Math.min(54, width);
  const framed = dialogWidth >= 18 && height >= 5;
  const rows = framed ? 5 : Math.min(height, 3);
  const contentWidth = dialogWidth - (framed ? 4 : 0);
  const cancelWidth = stringWidth(tr('取消')) + 2;
  const confirmWidth = stringWidth(tr('确认{0}', verb)) + 2;
  const fullLabels = contentWidth >= cancelWidth + confirmWidth;
  const buttonWidth = contentWidth >= 6 ? 3 : 1;
  const hasDetails = framed || rows === 3;
  return <Box position="absolute" left={Math.floor((width - dialogWidth) / 2)} top={Math.floor((height - rows) / 2)}
    width={dialogWidth} height={rows} flexDirection="column" overflow="hidden"
    borderStyle={framed ? 'round' : undefined} borderColor={palette.error}>
    <Box flexGrow={1} flexDirection="column" backgroundColor={colors.surface} paddingX={framed ? 1 : 0}>
      {rows > 1 && <Text color={colors.foreground} bold wrap="truncate-end">{truncateCells(tr('{0}「{1}」？', verb, oneLine(title)), contentWidth)}</Text>}
      {hasDetails && <Text color={palette.muted} wrap="truncate-end">{truncateCells(description, contentWidth)}</Text>}
      <Box width={contentWidth} height={1} flexShrink={0} justifyContent="flex-end">
        <Action label={fullLabels ? tr('取消') : '↩'} ariaLabel={tr('取消{0}', verb)} width={fullLabels ? cancelWidth : buttonWidth} onPress={onCancel} />
        <Action label={fullLabels ? tr('确认{0}', verb) : '×'} ariaLabel={tr('确认{0}', verb)} width={fullLabels ? confirmWidth : buttonWidth} primary danger onPress={onDelete} />
      </Box>
    </Box>
  </Box>;
}

export function PanelHeading({ title, hint, divider = true, width, rows, label, onPress, actions = [] }: {
  title: string; hint?: string | undefined; divider?: boolean; width: number; rows: number; label: string; onPress: () => void;
  actions?: PanelAction[];
}) {
  const actionWidth = width >= 21 && label ? stringWidth(label) + 2 : 0;
  let titleWidth = width - actionWidth;
  const fittedActions = actions.filter(action => {
    const cells = stringWidth(action.label) + 2;
    if (titleWidth - cells < Math.min(stringWidth(title), 10)) return false;
    titleWidth -= cells;
    return true;
  });
  const showHint = hint && stringWidth(title) + stringWidth(hint) + 2 <= titleWidth;
  return <Box height={rows} width={width} flexShrink={0} flexDirection="column" overflow="hidden">
    <Box height={1} flexShrink={0} justifyContent="space-between">
      <Box flexShrink={0}>
        <Text color={palette.heading} bold wrap="truncate-end">{truncateCells(title, titleWidth)}</Text>
        {showHint && <Text color={palette.muted}>{'  ' + hint}</Text>}
      </Box>
      <Box flexShrink={0}>
        {fittedActions.map(action => <Action key={action.label} {...action} />)}
        {actionWidth > 0 && <Action label={label} width={actionWidth} tone="info" onPress={onPress} />}
      </Box>
    </Box>
    {divider && rows > 1 && <Text color={colors.outline} aria-hidden>{'─'.repeat(width)}</Text>}
  </Box>;
}

export function TerminalFooter({ layout, panel, metadata, shortcut, commandOpen, jobs, onPanel, onNew, onCommands }: {
  layout: ScreenLayout; panel: Panel; metadata: string[]; shortcut: string; commandOpen: boolean; jobs: number;
  onPanel: (panel: Panel) => void; onNew: () => void; onCommands: () => void;
}) {
  if (!layout.footerRows) return null;
  const inset = layout.composerInset + layout.composerBorder;
  const width = layout.composerWidth - 2 * inset;
  const docked = layout.sidebarWidth > 0;
  const actions = [
    { label: tr('+ 新会话'), minWidth: 64, selected: false, onPress: onNew },
    { label: tr('会话'), minWidth: 21, selected: panel === 'sessions', onPress: () => onPanel('sessions') },
    { label: tr('变更'), minWidth: 27, selected: panel === 'changes', onPress: () => onPanel('changes') },
    { label: jobs ? tr('运行中 {0}', jobs) : tr('运行中'), minWidth: 36, selected: panel === 'running', onPress: () => onPanel('running') },
    { label: tr('设置'), minWidth: 13, selected: panel === 'settings' || panel === 'interfaces', onPress: () => onPanel('settings') },
  ].filter(action => !docked && width >= action.minWidth);
  const command = width >= 16 ? tr('/ 命令') : '/';
  const commandWidth = layout.composerControls ? 0 : Math.min(width, stringWidth(command) + 2);
  let actionsWidth = actions.reduce((cells, action) => cells + stringWidth(action.label) + 2, commandWidth);
  while (actionsWidth > width && actions.length) actionsWidth -= stringWidth(actions.shift()!.label) + 2;
  const infoWidth = width - actionsWidth - 1;
  const shortcutGap = actionsWidth ? 2 : 0;
  const shortcutWidth = stringWidth(shortcut) + shortcutGap + 2;
  const showShortcut = Boolean(shortcut) && stringWidth(metadata.join('  ')) + shortcutWidth <= infoWidth;
  const metadataWidth = infoWidth - (showShortcut ? shortcutWidth : 0);
  const visibleMetadata = metadata.reduce((text, label) => {
    const next = text ? text + '  ' + label : label;
    return stringWidth(next) <= metadataWidth ? next : text;
  }, '');
  return <Box width={layout.composerWidth} height={1} paddingX={inset} flexShrink={0} justifyContent="space-between" overflow="hidden">
    <Text color={palette.muted} wrap="truncate-end">{visibleMetadata}</Text>
    <Box flexShrink={0} aria-label={tr('视图')}>
      {showShortcut && <Box marginRight={shortcutGap}><Text color={palette.muted}>{shortcut}</Text></Box>}
      {actions.map(action => <Action key={action.label} label={action.label} selected={action.selected} onPress={action.onPress} />)}
      {commandWidth > 0 && <Action label={command} width={commandWidth} tone="info" selected={commandOpen} onPress={onCommands} />}
    </Box>
  </Box>;
}

function RenderLine({ line, animated, reveal, highlighted = false }: { line: DisplayLine; animated: boolean; reveal: number; highlighted?: boolean }) {
  const color = blendColor(colors.canvas, line.selected || highlighted ? palette.accent : palette[line.tone], reveal);
  return <Text color={color} bold={line.bold ?? false} wrap="truncate-end" aria-hidden={line.decorative ?? false}>
    {line.spans ? line.spans.map((span, index) => span.cursor ? <StreamCursor key={index} animated={animated} /> :
      <Text key={index} {...(span.tone && span.tone !== 'normal' ? { color: blendColor(colors.canvas, palette[span.tone], reveal) } : {})}
        bold={span.bold ?? false} italic={span.italic ?? false} underline={span.underline ?? false} strikethrough={span.strike ?? false}>{span.text}</Text>
    ) : line.text || ' '}
  </Text>;
}

function SelectableLine({ line, width, animated, reveal, onPress, highlight = false }: {
  line: DisplayLine; width: number; animated: boolean; reveal: number; onPress: () => void; highlight?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const fill = highlight && (line.selected || hovered)
    ? blendColor(colors.surface, colors.selected, reveal * (line.selected ? 1 : 0.55)) : undefined;
  return <MouseRegion height={1} width={width} flexShrink={0} overflow="hidden" onPress={onPress} onHover={setHovered}
    {...(fill ? { backgroundColor: fill } : {})}>
    <RenderLine line={line} reveal={reveal} animated={animated} highlighted={hovered} />
  </MouseRegion>;
}

function SessionCardLine({ line, width, animated, reveal, onOpen, onAction }: {
  line: DisplayLine; width: number; animated: boolean; reveal: number; onOpen: () => void;
  onAction: (action: SessionAction, id: string) => void;
}) {
  const frame = line.sessionFrame;
  const stroke = blendColor(colors.canvas, frame?.current ? blendColor(colors.outline, palette.accent, 0.38) : colors.outline, reveal);
  if (frame?.part === 'top' || frame?.part === 'bottom') {
    const top = frame.part === 'top';
    return <Box width={width} height={1} flexShrink={0} overflow="hidden">
      <Text color={stroke} aria-hidden>{(top ? '╭' : '╰') + '─'.repeat(Math.max(0, width - 2)) + (top ? '╮' : '╯')}</Text>
    </Box>;
  }

  const inner = width - (frame ? 4 : 0);
  const actions = inner >= 3 ? line.sessionActions : undefined;
  const { button: sessionButtonWidth, total: sessionActionsWidth } = sessionActionWidths();
  const compact = inner < 3 * sessionButtonWidth;
  const buttonWidth = compact ? (inner >= 9 ? 3 : 1) : sessionButtonWidth;
  const showDivider = inner >= sessionActionsWidth;
  const actionWidth = showDivider ? sessionActionsWidth : 3 * buttonWidth;
  const textWidth = inner - (actions ? actionWidth : 0);
  const archiveLabel = actions?.archived ? tr('恢复') : tr('归档');
  return <Box width={width} height={1} flexShrink={0} overflow="hidden">
    {frame && <Text color={stroke} aria-hidden>│ </Text>}
    {line.text && textWidth > 0
      ? <SelectableLine line={line} width={textWidth} reveal={reveal} animated={animated} onPress={onOpen} />
      : <Box width={textWidth} flexShrink={0} />}
    {actions && <>
      <Action label={compact ? '↗' : tr('打开')} ariaLabel={tr('打开会话')} width={buttonWidth} primary
        backgroundColor={blendColor(colors.canvas, colors.selected, reveal)} onPress={() => onAction('open', actions.id)} />
      <Action label={compact ? (actions.archived ? '↑' : '↓') : archiveLabel} ariaLabel={tr('{0}{1}', archiveLabel, tr('会话'))} width={buttonWidth}
        disabled={actions.running} onPress={() => onAction(actions.archived ? 'restore' : 'archive', actions.id)} />
      {showDivider && <Text color={stroke} aria-hidden>{' │ '}</Text>}
      <Action label={compact ? '×' : tr('删除')} ariaLabel={tr('删除会话')} width={buttonWidth} danger
        disabled={actions.running} onPress={() => onAction('delete', actions.id)} />
    </>}
    {frame && <Text color={stroke} aria-hidden>{' │'}</Text>}
  </Box>;
}

export function ViewRows({ visible, rows, width, rail, start, total, animated, appear, contrast, onItem, onSessionAction, onScrollTo, highlightItems }: {
  visible: DisplayLine[]; rows: number; width: number; rail: boolean; start: number; total: number;
  animated: boolean; appear: boolean; contrast: number; onItem: (index: number) => void; onScrollTo: (row: number) => void;
  onSessionAction: (action: SessionAction, id: string) => void;
  highlightItems?: boolean;
}) {
  const reveal = useTween(1, animated && appear, 150, appear ? 0.45 : 1) * contrast;
  const maximum = Math.max(0, total - rows);
  const thumb = maximum ? Math.max(1, Math.floor(rows * rows / total)) : rows;
  const travel = rows - thumb;
  const top = maximum ? Math.round(start / maximum * travel) : 0;
  return <Box height={rows} flexShrink={0} overflow="hidden">
    <Box width={width} height={rows} flexDirection="column" flexShrink={0} overflow="hidden">
      {visible.map((line, index) => {
        const key = `${line.anchor?.key ?? ''}:${line.anchor?.offset ?? ''}:${index}`;
        const item = line.item;
        if (item !== undefined && (line.sessionFrame || line.sessionActions)) {
          return <SessionCardLine key={key} line={line} width={width} reveal={reveal} animated={animated}
            onOpen={() => onItem(item)} onAction={onSessionAction} />;
        }
        if (item !== undefined) return <SelectableLine key={key} line={line} width={width} reveal={reveal} animated={animated}
          highlight={highlightItems ?? false} onPress={() => onItem(item)} />;
        return <RenderLine key={key} line={line} reveal={reveal} animated={animated} />;
      })}
    </Box>
    {rail && maximum > 0 && <MouseRegion width={1} height={rows} flexShrink={0} flexDirection="column" overflow="hidden"
      onDrag={({ y }) => onScrollTo(travel > 0 ? Math.round((y - (thumb - 1) / 2) / travel * maximum) : y > 0 ? maximum : 0)}>
      {Array.from({ length: rows }, (_, y) => <Text key={y} color={colors.line}>
        {y >= top && y < top + thumb ? '▎' : ' '}
      </Text>)}
    </MouseRegion>}
  </Box>;
}

export function CompletionMenu({ items, label, selected, width, hint, border, onChoose }: {
  items: CompletionItem[]; label: string; selected: number; width: number; hint: string | null; border: number; onChoose: (item: CompletionItem) => void;
}) {
  const animated = useContext(TerminalMotion);
  const progress = useTween(1, animated, 180, 0.15);
  const height = items.length + border + Number(hint !== null);
  const shown = Math.max(1, Math.round(height * progress));
  const rounded = border > 0 && shown >= 3;
  const interior = width - (rounded ? 2 : 0);
  const visibleRows = shown - (rounded ? 2 : 0);
  const nameWidth = interior >= 40 ? 18 : interior >= 28 ? 14 : interior;
  return <Box width={width} flexDirection="column" flexShrink={0} height={height} justifyContent="flex-end">
    <Box width={width} height={shown} flexDirection="column" flexShrink={0} overflow="hidden" borderStyle={rounded ? 'round' : undefined}
      borderColor={blendColor(colors.outline, palette.accent, 0.25 * progress)}
      aria-role="menu" aria-label={label}>
      {items.slice(0, visibleRows).map((item, i) => <Action key={item.name} label={item.name} width={interior} align="left"
        indicator tone="info" selected={i === selected}
        suffix={interior > nameWidth ? truncateCells(item.description, interior - nameWidth - 4) : ''}
        onPress={() => onChoose(item)} />)}
      {hint !== null && visibleRows > items.length && <Box height={1} paddingX={1} flexShrink={0} overflow="hidden"><Text color={palette.muted} wrap="truncate-end">{hint}</Text></Box>}
    </Box>
  </Box>;
}
