import { locale, tr } from '../i18n.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Text, render, useApp, useInput, usePaste, useStdout } from 'ink';
import { ZodError } from 'zod';
import { AgentController } from '../controller.js';
import type { CommandStream } from '../command.js';
import { parseTokenAmount, presentContextBudget } from '../budget.js';
import { sessionEfficiency } from '../metrics.js';
import { switchedProviderDefaults } from '../config.js';
import { activeModes, modeCommand } from '../model-modes.js';
import { goalLabel, goalReport, parseGoal, resumable } from '../goals.js';
import type { ModelInterface } from '../model-interfaces.js';
import { packageFormats } from '../packages.js';
import { terminalText } from '../security.js';
import { parseScope, scopeLabels, stateDirectory, type StorageScope } from '../scopes.js';
import type { TurnItem } from '../types.js';
import { Action, CompletionMenu, DeleteDialog, PanelHeading, Sidebar, TerminalFooter, TerminalHeader, ViewRows, panelLabels, type Panel, type PanelAction } from './chrome.js';
import { configureTerminalColors, palette, terminalColors } from './colors.js';
import { matchingCommands, type CompletionItem } from './commands.js';
import { Composer } from './composer.js';
import { blank, properties, section } from './display.js';
import { editInput, type EditorState } from './editor.js';
import { extensionEntries, extensionFormRows, extensionLocation, extensionScopeOptions, extensionTitles, mcpDraft, mcpInput,
  type ExtensionDraft, type ExtensionEntry, type ExtensionKind } from './extensions.js';
import { editorIndexAt, finishLayout, layoutEditor, moveVisualCursor, resolveViewport, screenGeometry, truncateCells, type EditorCache, type ViewportState } from './layout.js';
import { interfaceDraft, interfaceFields, interfaceFieldChange, interfaceFormRows, interfaceLines, interfaceListRows, interfaceMoreOptions, type InterfaceDraft, type InterfaceField } from './model-interfaces.js';
import { ActivityIndicator, TerminalMotion, motionEnabled, useTween } from './motion.js';
import { MouseInputTap } from './mouse-input.js';
import { backgroundDetailLines, backgroundLines, budgetLines, contextLines, diffLines, efficiencyLines, instructionLines, jobStreamLabels,
  panelLines, queueLines, searchLines } from './panels.js';
import { ChoiceDialog, PreferenceToolbar, SettingsDialog, SettingsNavigation, editField, modelSettingsGroup, protocolOptions, scopeOptions, settingChanges, settingGroups,
  settingInput, settingsLines, settingsNavigationRows, type ChoiceEdit, type ChoiceOption, type FieldEdit, type PreferenceAction } from './settings.js';
import { browsePackageFolders, openPackageFolder, packageLines, packagePreview, skillMentionAt, type PackagePreview } from './packages.js';
import { useTerminalSize } from './terminal-size.js';
import { archivedStructure, archivedToolName, evidenceTitle, searchText, toolCard } from './tool-details.js';
import { MouseRegion, MouseRegions, useTerminalMouse } from './use-mouse.js';
import type { MarkdownCache } from './markdown.js';
import { appendMessage, lines, messageLines, number, oneLine, timeline, toolSummary, type DisplayLine, type SessionAction, type TimelineCache } from './view.js';
import { openWindowTitle } from './window-title.js';
import { Welcome } from './welcome.js';
import { useQuestions } from './questions.js';
import { useAddons } from './addons.js';
import { useApproval } from './approval.js';
import { BtwSidebar, type BtwControls } from './btw.js';

const MemoSidebar = React.memo(Sidebar);
const MemoHeader = React.memo(TerminalHeader);
const MemoFooter = React.memo(TerminalFooter);
const MemoRows = React.memo(ViewRows);
const MemoComposer = React.memo(Composer);

function useHandler<Args extends unknown[]>(handler: (...args: Args) => void) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; });
  return useCallback((...args: Args) => latest.current(...args), []);
}

const emptyEditor: EditorState = { text: '', cursor: 0 };
const pageSize = 150;
const logPageSize = 4000;
const emptyModelRows: ReturnType<typeof interfaceListRows> = [];
const commandPanels = { '/state': 'tasks', '/memory': 'memory', '/changes': 'changes', '/sessions': 'sessions', '/metrics': 'metrics',
  '/jobs': 'running', '/settings': 'settings', '/models': 'interfaces' } as const;
type Detail =
  | { kind: 'text'; title: string; render: (width: number) => DisplayLine[]; wide: boolean; returnOffset: number }
  | { kind: 'job'; id: string; sessionId: string; log: { stream: CommandStream; offset: number } | null; returnOffset: number };
type ExtensionView = { kind: ExtensionKind; scope: StorageScope };
type DeleteTarget = { kind: 'session' | 'interface'; id: string; title: string }
  | { kind: ExtensionKind; scope: StorageScope; id: string; title: string };

export function TerminalApp({ controller, dimensions, onScopeChange, onTitleChange }: {
  controller: AgentController; dimensions?: { columns: number; rows: number }; onScopeChange?: (scope: StorageScope) => void;
  onTitleChange?: (title: string) => void;
}) {
  useSyncExternalStore(controller.subscribe, controller.getRevision, controller.getRevision);
  const { stdout } = useStdout();
  const { exit } = useApp();
  const size = useTerminalSize(stdout, dimensions);
  const viewport = useRef<ViewportState | null>(null);
  const pausedTail = useRef('');
  const submittedInput = useRef<EditorState | null>(null);
  const interfaceReturn = useRef(0);
  const [panel, setPanel] = useState<Panel>('chat');
  const [editor, setEditor] = useState(emptyEditor);
  const [commandEditor, setCommandEditor] = useState<EditorState | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [jobClock, setJobClock] = useState(Date.now);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [settingCategory, setSettingCategory] = useState(0);
  const [settingEdit, setSettingEdit] = useState<FieldEdit | ChoiceEdit | null>(null);
  const [modelDraft, setModelDraft] = useState<InterfaceDraft | null>(null);
  const [extensionView, setExtensionView] = useState<ExtensionView | null>(null);
  const [extensionDraft, setExtensionDraft] = useState<ExtensionDraft | null>(null);
  const [viewedPackage, setViewedPackage] = useState<PackagePreview | null>(null);
  const extensionOperation = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState<{ sessionId: string; text: string }[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [eventLimit, setEventLimit] = useState(pageSize);
  const [menuIndex, setMenuIndex] = useState(0);
  const [dismissedInput, setDismissedInput] = useState<EditorState | null>(null);
  const [sidebarHidden, setSidebarHidden] = useState(controller.config.uiSidebarHidden);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sideFocus, setSideFocus] = useState(false);
  const side = useRef<BtwControls>(null);
  const btw = controller.btw;
  useEffect(() => () => btw.close(), [btw]);
  const input = commandEditor ?? editor;
  const inputFocused = !listFocused || commandEditor !== null;

  useEffect(() => {
    if (menuIndex !== 0) setMenuIndex(0);
    if (dismissedInput && dismissedInput !== input) setDismissedInput(null);
  }, [input]);
  useEffect(() => () => { extensionOperation.current?.abort(); }, []);
  useEffect(() => {
    if (!notice || notice.startsWith(tr('错误'))) return;
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  const data = useMemo(() => {
    const session = controller.session();
    const localizedTitle = (title: string, focus: string) => !focus && title === '新会话' ? tr('新会话') : title;
    const metrics = controller.store.metrics(session.id);
    return { session, sessions: controller.store.sessions(true).map(item => ({ ...item, title: localizedTitle(item.title, item.focus) })),
      changes: controller.store.changes(session.id).filter(change => change.status !== 'unchanged' && change.status !== 'failed'),
      memories: controller.store.memories(session.id), metrics, efficiency: sessionEfficiency(metrics), queued: controller.store.queued(session.id),
    };
  }, [controller, controller.selectedId, controller.dataRevision, controller.config.language]);
  const { session, sessions, changes, metrics, efficiency, queued } = data;
  useEffect(() => { onTitleChange?.(session.title); }, [onTitleChange, session.title]);
  const config = controller.config;
  useEffect(() => setSidebarHidden(config.uiSidebarHidden), [config.uiSidebarHidden]);
  const background = controller.background;
  const jobs = useMemo(() => panel === 'running' ? background.list() : [], [background, background.revision, panel, sessions]);
  const jobSelection = Math.max(0, jobs.findIndex(item => item.id === selectedJobId));
  const jobDetail = detail?.kind === 'job' ? detail : null;
  const jobLog = jobDetail?.log;
  const job = useMemo(() => jobDetail && sessions.some(item => item.id === jobDetail.sessionId)
    ? jobs.find(item => item.id === jobDetail.id) ?? background.get(jobDetail.id) : null, [jobDetail, jobs, background, sessions]);
  useEffect(() => {
    if (jobDetail && !job) { setDetail(null); setOffset(0); setListFocused(true); }
  }, [jobDetail, job]);
  const log = useMemo(() => job && jobLog ? background.logPage(job, jobLog.stream, jobLog.offset, logPageSize) : null,
    [background, job?.id, job?.stdoutRef, job?.stderrRef, jobLog]);
  const jobsTicking = panel === 'running' && background.count > 0;
  useEffect(() => {
    if (!jobsTicking) return;
    setJobClock(Date.now());
    const timer = setInterval(() => setJobClock(Date.now()), 1000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [jobsTicking]);
  const lastMetric = useMemo(() => metrics.findLast(metric => !metric.purpose), [metrics]);
  const budgetStatus = useMemo(() => presentContextBudget(controller.config, session.frame, lastMetric),
    [controller.config, controller.dataRevision, session.frame, lastMetric]);
  const nativeCursor = Boolean((stdout as NodeJS.WriteStream).isTTY);
  const animated = motionEnabled(controller.config.uiAnimations, nativeCursor && process.platform === 'win32');
  const followChat = panel === 'chat' && !detail;
  const sessionList = panel === 'sessions' && !detail;
  const extensionsOpen = panel === 'settings' && !detail && extensionView !== null;
  const settingsOpen = panel === 'settings' && !detail && !extensionsOpen;
  const interfacesOpen = panel === 'interfaces' && !detail;
  const preferencesOpen = settingsOpen || interfacesOpen || extensionsOpen;
  const interfaces = controller.modelInterfaces;
  const selectedInterface = preferencesOpen ? interfaces.active : null;
  const currentInterface = selectedInterface && interfaces.authentication(config) ? selectedInterface : null;
  const interfaceName = currentInterface?.name;
  const settings = useMemo(() => settingGroups(interfaceName, config), [interfaceName, config]);
  const settingItems = settings[settingCategory]!.settings;
  const modelEntries = interfacesOpen && !modelDraft ? interfaces.list() : [];
  const modelEntry = modelEntries[selection - 1];
  const modelFormRows = interfacesOpen && modelDraft ? interfaceFormRows(modelDraft) : [];
  const modelRows = !interfacesOpen ? emptyModelRows : modelDraft ? modelFormRows : interfaceListRows(modelEntries, currentInterface?.id);
  const modelMore = interfacesOpen && modelDraft ? interfaceMoreOptions(modelDraft) : [];
  const editingActive = Boolean(modelDraft?.id && modelDraft.id === currentInterface?.id);
  const modelInUse = modelEntry ? modelEntry.id === currentInterface?.id && modelEntry.model === config.model && modelEntry.provider === config.provider
    : !selectedInterface;
  const modelActions: PreferenceAction[] = !interfacesOpen ? [] : modelDraft ? [
    ...(modelMore.length ? [{ label: tr('更多'), short: '⋯', leading: true, onPress: openInterfaceMore }] : []),
    { label: tr('取消'), short: '↩', onPress: backFromInterfaces },
    { label: tr('保存'), primary: editingActive, onPress: () => saveInterface(false) },
    ...(!editingActive ? [{ label: tr('保存并使用'), short: tr('保存启用'), primary: true, onPress: () => saveInterface(true) }] : []),
  ] : [
    ...(modelEntry ? [{ label: tr('编辑接口'), short: tr('编辑'), onPress: () => openInterface(modelEntry) }] : []),
    { label: modelEntry ? tr('使用此接口') : tr('使用工作区配置'), short: tr('使用'), disabled: modelInUse,
      primary: !modelInUse, onPress: useSelectedInterface },
  ];
  const extensions = controller.extensions;
  const extensionList = extensionsOpen && extensions && extensionView ? extensionEntries(extensions, extensionView.kind, extensionView.scope) : [];
  const extensionEntry = viewedPackage ? extensionList.find(entry => entry.name === viewedPackage.name) : extensionList[selection];
  const packageFormat = extensionsOpen && extensionView.kind !== 'mcp' ? packageFormats()[extensionView.kind] : null;
  const extensionListOpen = extensionsOpen && !extensionDraft && !viewedPackage;
  // Reuse the settings row renderer and its keyboard and mouse selection for extension forms.
  const extensionFields = extensionsOpen && extensionDraft ? extensionFormRows(extensionDraft, setSettingEdit, openChoices, setExtensionDraft) : [];
  const extensionRows: ReturnType<typeof interfaceListRows> = !extensionsOpen || viewedPackage ? emptyModelRows : extensionDraft
    ? extensionFields.map(field => ({ key: field.label, label: field.label, value: field.display, marker: field.marker }))
    : extensionList.map(entry => ({ key: entry.name, label: `${entry.name}${entry.bundled ? tr('  ·  内置') : entry.inherited ? tr('  ·  继承') : ''}`,
      value: !entry.enabled ? tr('已停用') : entry.connected ? tr('已连接') : tr('已启用'), tone: entry.enabled ? 'success' : 'muted',
      detail: oneLine(entry.detail), marker: '›' }));
  const updatingExtensions = Boolean(extensionOperation.current);
  const toggleAction = extensionEntry ? [{ label: extensionEntry.enabled ? tr('停用') : tr('启用'), onPress: () => toggleExtension(extensionEntry),
    disabled: updatingExtensions }] : [];
  const extensionActions: PreferenceAction[] = !extensionsOpen ? [] : extensionDraft ? [
    { label: tr('取消'), short: tr('返回'), onPress: closeExtensionForm },
    { label: extensionDraft.kind === 'mcp' ? tr('保存') : tr('创建'), primary: true, disabled: updatingExtensions, onPress: saveExtension },
  ] : viewedPackage ? [
    ...(extensionEntry && (extensionEntry.hasOverride || !extensionEntry.inherited && !extensionEntry.bundled)
      ? [{ label: tr('更多'), onPress: () => openExtensionEntry(extensionEntry), disabled: updatingExtensions }] : []),
    ...toggleAction,
    ...(viewedPackage.kind === 'instructionPacks' && extensionEntry && !extensionEntry.inherited && !extensionEntry.bundled
      ? [{ label: tr('编辑正文'), short: tr('编辑'), onPress: editInstructionPack, primary: true }] : []),
    { label: tr('打开目录'), short: tr('打开'), onPress: revealPackage, primary: viewedPackage.kind === 'skills' },
  ] : [
    { label: tr('刷新'), onPress: reloadExtensions, disabled: updatingExtensions },
    ...toggleAction,
    ...(packageFormat ? [
      { label: tr('回收站'), short: tr('回收'), onPress: openArchivedPackages, disabled: updatingExtensions },
      { label: tr('新建包'), short: tr('新建'), onPress: () => openExtensionForm(), disabled: updatingExtensions },
      { label: tr('导入目录'), short: tr('导入'), onPress: importPackage, primary: true, disabled: updatingExtensions },
    ] : [{ label: tr('新增服务'), short: tr('新增'), onPress: () => openExtensionForm(), primary: true, disabled: updatingExtensions }]),
  ];
  const preferenceActions = extensionsOpen ? extensionActions : modelActions;
  const conversationEvents = useMemo(() => controller.store.recentEvents(session.id, eventLimit),
    [controller, session.id, controller.dataRevision, eventLimit]);
  const recent = conversationEvents.at(-1);
  const shownInChat = followChat && recent?.kind === 'provider_error' && (recent.data as { message: string }).message === controller.lastError;
  const noticeText = notice || (!shownInChat && controller.lastError) || (session.archived ? tr('会话已归档，/restore 恢复') : '');
  const busy = Boolean(controller.activeId);
  const available = screenGeometry(size,Boolean(noticeText),busy,config.uiMaxWidth,undefined,config);
  const addons = useAddons(controller,available.width,available.height,setNotice,(text,shortcut) => {
    if ((shortcut || commandEditor) && editor.text) return false;
    openPanel('chat');
    setEditor({text, cursor:text.length});
    setNotice(locale() === 'zh' ? '插件草稿 · 请审核后按 Enter 发送' : 'Addon draft · Review before pressing Enter to send');
    return true;
  });
  const sideActive = btw.isOpen && followChat && !addons.visible && !addons.pending && !deleteTarget
    && !controller.approvals.pending && !controller.questions.pending;
  const sideDocked = sideActive && available.width >= 90;
  const sideWidth = sideDocked ? Math.min(64, Math.floor(available.width * 0.41)) : available.width;
  const sideLeft = available.x + available.width - sideWidth;
  const dockWidth = sideDocked ? available.width - sideWidth - 1 : null;
  const headerSpace = addons.space('header');
  const mainSpace = preferencesOpen ? addons.space('settings') : addons.space('chat') + addons.space('composer') + addons.space('statusBar');
  const hasNotice = Boolean(noticeText);
  const geometryFor = useCallback((columns?: number) => {
    const base = screenGeometry({columns:size.columns,rows:size.rows-headerSpace-mainSpace},
      hasNotice, busy, dockWidth ?? config.uiMaxWidth, columns, config);
    return dockWidth ? { ...base, x: available.x } : base;
  }, [size.columns, size.rows, headerSpace, mainSpace, hasNotice, busy, config, dockWidth, available.x]);
  const automatic = useMemo(() => geometryFor(), [geometryFor]);
  const canDock = automatic.sidebarWidth > 0;
  const sidebarTarget = sidebarHidden ? 0 : automatic.sidebarWidth;
  const sidebarWidth = Math.round(automatic.sidebarWidth * useTween(Number(!sidebarHidden), animated && canDock, 200));
  const targetGeometry = useMemo(() => sidebarTarget === automatic.sidebarWidth ? automatic : geometryFor(0), [sidebarTarget, automatic, geometryFor]);
  const geometry = sidebarWidth === sidebarTarget ? targetGeometry : geometryFor(sidebarWidth);
  const canDrawSidebar = !canDock && geometry.width >= 12 && geometry.height - geometry.headerRows >= 3;
  const drawer = canDrawSidebar && drawerOpen;
  const drawerColumns = Math.min(geometry.width, 32, Math.max(24, Math.round(geometry.width * 0.6)));
  const drawerWidth = Math.round(drawerColumns * useTween(Number(drawer), animated && canDrawSidebar, 200));
  const drawerVisible = canDrawSidebar && (drawer || drawerWidth > 0);
  const sideFocused = sideActive && sideFocus && !drawerVisible;
  const sideVisible = sideDocked || sideFocused;
  useEffect(() => { if (canDock && drawerOpen) setDrawerOpen(false); }, [canDock, drawerOpen]);
  const paneLimit = preferencesOpen ? 88 : sessionList ? 96 : detail?.kind === 'text' && detail.wide ? Infinity : 116;
  const paneWidth = followChat ? geometry.composerWidth : Math.min(geometry.mainWidth, paneLimit);
  const targetPaneWidth = followChat ? targetGeometry.composerWidth : Math.min(targetGeometry.mainWidth, paneLimit);
  const composerContentInset = geometry.composerInset + geometry.composerBorder;
  const paneInset = followChat ? composerContentInset : geometry.inset;
  const targetPaneInset = followChat ? targetGeometry.composerInset + targetGeometry.composerBorder : targetGeometry.inset;
  const scrollRail = paneWidth >= 24;
  const bodyWidth = paneWidth - 2 * paneInset;
  const innerWidth = bodyWidth - Number(scrollRail);
  const transcriptWidth = targetPaneWidth - 2 * targetPaneInset - Number(targetPaneWidth >= 24);
  const editorCache = useMemo<EditorCache>(() => ({}), [session.id]);
  const editorText = useMemo(() => terminalText(input.text), [input.text]);
  const editorLayout = useMemo(() => {
    const cursor = input.text === editorText ? input.cursor : terminalText(input.text.slice(0, input.cursor)).length;
    return layoutEditor(editorText, cursor, geometry.editorColumns, geometry.maxEditorRows, editorCache);
  }, [input, editorText, geometry.editorColumns, geometry.maxEditorRows, editorCache]);
  const skillMention = extensions?.addons.enabled('skills') && followChat && inputFocused && !commandEditor && !input.text.startsWith('/') ? skillMentionAt(input) : null;
  const menu = dismissedInput === input || !inputFocused || preferencesOpen ? [] : skillMention
    ? (extensions?.skills.list() ?? []).filter(skill => skill.enabled && skill.name.startsWith(skillMention.prefix))
      .map(skill => ({ name: `$${skill.name}`, description: oneLine(skill.description) }))
    : matchingCommands(input.text,addons.commands);
  const activeMenuIndex = Math.min(menuIndex, menu.length - 1);
  const selectedCompletion: CompletionItem | undefined = menu[activeMenuIndex];
  const planItems = session.state.plan.filter(item => item.status !== 'cancelled');
  const planCount = planItems.length ? `${planItems.filter(item => item.status === 'done').length}/${planItems.length}` : '';
  const planProgress = planCount ? tr('计划 {0}', planCount) : '';
  const compact = config.uiCompactMessages;
  const hasDetails = useMemo(() => conversationEvents.some(event => {
    if (event.kind !== 'turn_item') return false;
    const item = event.data as TurnItem;
    if (item.kind === 'assistant') return item.reply.calls.length > 0 ||
      compact && Boolean(item.reply.text) && (item.reply.usage?.reported || event.runDurationMs !== undefined);
    return item.kind === 'tool' || item.kind === 'notice' && Boolean(evidenceTitle(item.text));
  }), [conversationEvents, compact]);
  const hasHeading = !followChat || session.title !== '新会话' || Boolean(planProgress) || hasDetails || expanded;
  const screenReader = process.env.INK_SCREEN_READER === 'true';
  const layout = useMemo(() => {
    const viewGeometry = preferencesOpen ? { ...geometry, statusRows: 0, statusDividerRows: 0, noticeRows: 0, composerBorder: 0, composerControls: 0, composerGap: 0 } : geometry;
    return finishLayout(viewGeometry, preferencesOpen ? 0 : editorLayout.rows.length, menu.length,
      hasHeading && !preferencesOpen, !sessionList && !followChat, followChat && compact && !screenReader);
  }, [preferencesOpen, geometry, editorLayout.rows.length, menu.length, hasHeading, sessionList, followChat, compact, screenReader]);
  const preferenceHeadingRows = Number(preferencesOpen && layout.viewportRows >= 2);
  const categoryRows = settingsOpen ? settingsNavigationRows(bodyWidth, layout.viewportRows - preferenceHeadingRows)
    : Number(extensionListOpen && layout.viewportRows >= 4);
  const toolbarRows = Number((interfacesOpen || extensionsOpen) && layout.viewportRows >= 3);
  const toolbarGap = toolbarRows && Number(layout.viewportRows >= 10);
  const preferenceGap = Number(preferencesOpen && layout.viewportRows >= 16);
  const preferenceSpace = layout.viewportRows - preferenceHeadingRows - categoryRows - toolbarRows - toolbarGap - preferenceGap;
  const frameHidesSettings = settingsOpen && settingItems.length <= preferenceSpace && settingItems.length > preferenceSpace - 2;
  const preferenceFrame = Number(preferencesOpen && bodyWidth >= 27 && preferenceSpace >= 6 && !frameHidesSettings);
  const viewRows = preferencesOpen ? preferenceSpace - 2 * preferenceFrame : layout.contentRows;
  const viewWidth = preferencesOpen ? innerWidth - 4 * preferenceFrame : transcriptWidth;
  const menuStart = Math.max(0, activeMenuIndex - layout.menuCount + 1);
  const menuItems = menu.slice(menuStart, menuStart + layout.menuCount);
  const commandOpen = !skillMention && menuItems.length > 0;
  const progress = controller.progress.get(controller.activeId ?? session.id);
  const savedInterruption = !progress && (session.status === 'interrupted' || session.status === 'failed');
  const canResume = resumable(session.goal) || savedInterruption || progress?.phase === 'interrupted' || progress?.phase === 'error';
  const roomyMessages = geometry.rows >= 24 && !screenReader;
  const assistantName = config.uiAssistantName;
  const userName = config.uiUserName;
  const proseWidth = config.uiProseWidth;
  const timelineCache = useMemo<TimelineCache>(() => new Map(), [session.id]);
  const transcript = useMemo(() => followChat ? timeline(conversationEvents, transcriptWidth, expanded, roomyMessages, assistantName, userName, compact, proseWidth, timelineCache) : [],
    [conversationEvents, transcriptWidth, expanded, followChat, roomyMessages, assistantName, userName, compact, proseWidth, config.language, timelineCache]);
  const live = controller.liveText.get(session.id);
  const liveStartedAt = live ? controller.progress.get(session.id)?.startedAt : undefined;
  const streamCache = useMemo<MarkdownCache>(() => [], [session.id, liveStartedAt, Boolean(live)]);
  const streaming = useMemo(() => {
    if (!live || !followChat) return [];
    return messageLines(live, transcriptWidth, 'assistant', `stream:${session.id}`, { timestamp: liveStartedAt, assistantName,
      streaming: true, streamCache, roomy: roomyMessages, compact, proseWidth });
  }, [live, liveStartedAt, streamCache, assistantName, transcriptWidth, session.id, followChat, roomyMessages, compact, proseWidth, config.language]);
  const tailVersion = `${conversationEvents.findLast(event => event.kind === 'turn_item')?.id ?? 0}:${live?.length ?? 0}`;

  const outputRevision = job?.finishedAt === null && !jobLog ? background.outputRevision : 0;
  const clock = job?.finishedAt ?? jobClock;
  const content = useMemo<DisplayLine[]>(() => {
    if (detail?.kind === 'text') return detail.render(transcriptWidth);
    if (log && job && jobLog) {
      const caption = `${jobLog.offset + 1}–${Math.min(jobLog.offset + logPageSize, log.total)} / ${log.total}`;
      return [...lines(caption, transcriptWidth, 'muted'), ...lines(log.text, transcriptWidth, jobLog.stream === 'stderr' ? 'warning' : 'normal', job.id + ':' + jobLog.stream + ':' + jobLog.offset)];
    }
    if (job) return backgroundDetailLines(job, background, sessions.find(item => item.id === job.sessionId)?.title || job.sessionId, transcriptWidth, clock);
    if (panel === 'running') return backgroundLines(jobs, background.count, sessions, transcriptWidth, jobSelection, clock);
    if (extensionsOpen && extensionView && extensions) {
      if (viewedPackage) return packageLines(viewedPackage, viewWidth);
      const issues = extensions[extensionView.kind].issues;
      return [...(!extensionDraft ? issues.flatMap((issue, i) => lines(issue, viewWidth, 'warning', `extension:issue:${i}`)) : []),
        ...(extensionRows.length ? interfaceLines(extensionRows, viewWidth, selection)
          : lines(packageFormat ? tr('导入含 {0} 的目录，或新建{1}。', packageFormat.entry, packageFormat.label) : tr('此范围暂无配置。'), viewWidth, 'muted')),
        ...(!extensionDraft ? [blank, ...properties([[tr('配置位置'), extensionLocation(extensions.paths, extensionView.kind, extensionView.scope)]],
          viewWidth, 'extension:location')] : [])];
    }
    if (panel === 'settings') return settingsLines(config, settingItems, interfaceName, viewWidth, selection, scopeLabels()[controller.store.scope]);
    if (panel === 'interfaces') return interfaceLines(modelRows, viewWidth, selection);
    if (panel !== 'chat') return panelLines(panel, data, transcriptWidth, layout.contentRows, selection, budgetStatus, addons.commands);
    if (!streaming.length && !queued.length) return transcript;
    const result = [...transcript];
    appendMessage(result, streaming, transcriptWidth, roomyMessages);
    for (const message of queued) {
      const rows = messageLines(message.text, transcriptWidth, 'user', `queued:${message.id}`, { timestamp: message.createdAt, pending: true, roomy: roomyMessages, compact, userName, proseWidth });
      appendMessage(result, rows, transcriptWidth, roomyMessages);
    }
    return result;
  }, [detail, panel, data, transcriptWidth, layout.contentRows, selection, budgetStatus, config, settingItems, interfaceName, modelRows, viewWidth, transcript, streaming, queued, roomyMessages,
    job, jobs, clock, background, outputRevision, log, jobLog, jobSelection, extensionsOpen, extensionView, extensions, extensionDraft, extensionRows,
    packageFormat, viewedPackage, compact, addons.commands]);

  const detailKey = detail?.kind === 'text' ? detail.title : jobDetail?.id ?? (settingsOpen ? settingCategory
    : extensionView ? `${extensionView.kind}:${extensionView.scope}:${viewedPackage ? `package:${viewedPackage.name}` : extensionDraft ? extensionDraft.original ?? 'new' : 'list'}`
      : modelDraft ? modelDraft.id ?? 'new' : '');
  const viewportKey = `${preferencesOpen ? 'workspace' : session.id}:${panel}:${detailKey}:${jobLog?.stream ?? ''}:${jobLog?.offset ?? ''}`;
  const fitted = resolveViewport(content, viewRows, offset, followChat, viewportKey, viewWidth, viewport.current);
  const visible = useMemo(() => content.slice(fitted.start, fitted.end), [content, fitted.start, fitted.end]);
  const maximum = Math.max(0, content.length - viewRows);
  const unread = followChat && fitted.offset > 0 && pausedTail.current !== tailVersion;
  const selectable = panel === 'sessions' ? sessions : panel === 'changes' ? changes : panel === 'running' ? jobs : [];
  useLayoutEffect(() => {
    viewport.current = { key: viewportKey, width: viewWidth, rows: viewRows, count: content.length,
      offset: fitted.scrollOffset, anchor: fitted.anchor, anchorInset: fitted.anchorInset };
    if (fitted.scrollOffset !== offset) setOffset(fitted.scrollOffset);
    if (followChat && fitted.offset === 0) pausedTail.current = tailVersion;
  });
  useLayoutEffect(() => {
    if (preferencesOpen) focusItem(selection);
  }, [preferencesOpen, viewportKey, selection, viewRows, viewWidth]);

  function updateInput(value: EditorState | ((previous: EditorState) => EditorState)): void {
    if (commandEditor === null) setEditor(value);
    else setCommandEditor(previous => previous && (typeof value === 'function' ? value(previous) : value));
  }

  function pickPanel(next: Panel): void {
    setPanel(next);
    setDetail(null);
    setSelectedJobId(null);
    setSettingEdit(null);
    setModelDraft(null);
    setExtensionView(null);
    setExtensionDraft(null);
    setViewedPackage(null);
    cancelExtensionOperation();
    setOffset(0);
    setSelection(0);
    setListFocused(next === 'sessions' || next === 'changes' || next === 'running' || next === 'settings' || next === 'interfaces');
  }

  function openPanel(next: Panel): void {
    setDrawerOpen(false);
    setCommandEditor(null);
    pickPanel(next);
  }

  function toggleSidebar(): void {
    if (canDock) {
      const hidden = !sidebarHidden;
      setSidebarHidden(hidden);
      if (config.uiRememberSidebar) {
        try { controller.updateSettings({ uiSidebarHidden: hidden }); }
        catch { setNotice(tr('侧栏已切换，但未能保存工作区偏好。')); }
      }
    } else if (canDrawSidebar) setDrawerOpen(value => !value);
  }

  function navigate(command: string): void {
    setDrawerOpen(false);
    setCommandEditor(null);
    dispatch(command, false);
  }

  function sessionAction(action: SessionAction, id: string): void {
    if (action === 'open') { navigate(`/open ${id}`); return; }
    if (action === 'delete') {
      const target = sessions.find(item => item.id === id);
      if (!target || target.status === 'running') return;
      setDrawerOpen(false);
      setDeleteTarget({ kind: 'session', id, title: target.title });
      return;
    }
    dispatch(`/${action} ${id}`, false);
  }

  function confirmDelete(): void {
    if (!deleteTarget) return;
    const { kind, id } = deleteTarget;
    setDeleteTarget(null);
    try {
      if ('scope' in deleteTarget) {
        const { kind, scope } = deleteTarget;
        changeExtensions(async signal => {
          if (kind !== 'mcp') extensions![kind].archivePackage(scope, id);
          else await extensions!.mcp.remove(scope, id);
          if (!signal.aborted) { setViewedPackage(null); setSelection(0); }
        }, kind === 'mcp' ? tr('服务已移除') : tr('{0}已移到回收站', packageFormats()[kind].label));
        return;
      }
      if (kind === 'interface') {
        controller.removeModelInterface(id);
        closeInterfaceForm(null);
        setNotice(tr('接口已移除'));
        return;
      }
      controller.deleteSession(id);
      setHistory(entries => entries.filter(entry => entry.sessionId !== id));
      setHistoryIndex(-1);
      if (session.id === id) {
        if (panel === 'sessions') {
          setDetail(null);
          setListFocused(true);
        } else pickPanel('chat');
        setEventLimit(pageSize);
      }
      if (panel === 'sessions') setSelection(index => Math.min(index, Math.max(0, sessions.length - 2)));
      setNotice(tr('会话已删除'));
    } catch (error) {
      setNotice(tr('错误：{0}', terminalText(error instanceof Error ? error.message : String(error))));
    }
  }

  function closeDetail(): void {
    viewport.current = null;
    if (jobDetail?.log) {
      setDetail({ ...jobDetail, log: null });
      setOffset(0);
      setListFocused(true);
      return;
    }
    setOffset(detail?.returnOffset ?? 0);
    setDetail(null);
    setListFocused(panel === 'sessions' || panel === 'changes' || panel === 'running' || panel === 'settings' || panel === 'interfaces');
  }

  function openJob(id: string): void {
    const target = background.get(id);
    setPanel('running');
    setSelectedJobId(id);
    setDetail({ kind: 'job', id, sessionId: target.sessionId, log: null, returnOffset: detail?.returnOffset ?? (panel === 'running' ? fitted.offset : 0) });
    setOffset(0);
    setListFocused(true);
  }

  function openLog(stream: CommandStream, pageOffset = 0): void {
    if (!jobDetail || !job || !(stream === 'stdout' ? job.stdoutRef : job.stderrRef)) return;
    setDetail({ ...jobDetail, log: { stream, offset: pageOffset } });
    setListFocused(true);
    setOffset(0);
  }

  function stopJob(id: string): void {
    try { background.stop(id); }
    catch (error) { setNotice(tr('错误：{0}', terminalText(error instanceof Error ? error.message : String(error)))); }
  }

  function show(title: string, render: (width: number) => DisplayLine[], wide = false): void {
    setDetail({ kind: 'text', title, render, wide,
      returnOffset: detail?.returnOffset ?? fitted.offset });
    setListFocused(false);
    setOffset(0);
  }

  function switchScope(scope: StorageScope): void {
    if (scope === controller.store.scope) return;
    if (controller.activeId || background.count) throw new Error(tr('执行中的任务结束后即可切换会话库。'));
    if (!onScopeChange) throw new Error(tr('启动时用 --scope 选择会话库。'));
    onScopeChange(scope);
    exit();
  }

  function resolveId(argument: string, items: { id: string }[]): string {
    return /^\d+$/.test(argument) ? items[Number(argument) - 1]?.id ?? argument : argument;
  }

  async function submit(text: string): Promise<void> {
    setNotice('');
    if (text.trim() === 'btw' || /^\/btw(?:\s|$)/.test(text)) {
      const question = text.trim() === 'btw' ? '' : text.slice(4).trim();
      if (!question && btw.isOpen && sideVisible) { btw.close(); return; }
      btw.open();
      setDrawerOpen(false);
      pickPanel('chat');
      setSideFocus(true);
      if (question === 'clear') btw.clear();
      else if (question) void btw.ask(question).catch(error => setNotice(tr('错误：{0}', terminalText(String(error)))));
      return;
    }
    controller.lastError = null;
    if (!text.startsWith('/')) { controller.submit(text); pickPanel('chat'); return; }
    if (addons.submit(text)) return;
    const [command, ...parts] = text.trim().split(/\s+/);
    const argument = parts.join(' ');
    if (command === '/stats') show(tr('会话效率统计'), width => efficiencyLines(data, width));
    else if (command === '/help') pickPanel('help');
    else if (command === '/goal') {
      const request = parseGoal(text.trimStart().slice(5));
      if (request.action === 'status') show(tr('目标状态'), width => lines(goalReport(controller.session()), width));
      else {
        controller.goal(request);
        pickPanel('chat');
        if (request.action === 'pause' || request.action === 'stop') setNotice(goalLabel(controller.session().goal!));
      }
    }
    else if (command === '/speed' || command === '/persistent') {
      const { changes, notice } = modeCommand(config, command, argument);
      if (changes) controller.updateSettings(changes);
      setNotice(notice);
    }
    else if (command === '/scope') {
      if (argument) switchScope(parseScope(argument));
      else show(tr('会话存储'), width => [
        ...properties([[tr('当前会话库'), scopeLabels()[controller.store.scope], 'accent'], [tr('项目默认会话库'), scopeLabels()[config.storageScope]]], width, 'scope:active'),
        blank, section(tr('存储位置'), width, 'scope:paths'),
        ...properties([[tr('项目级'), controller.store.locations.project], [tr('用户级'), stateDirectory(controller.store.locations, 'user')]], width, 'scope:dirs'),
        blank, ...lines('/scope project    /scope user', width, 'muted', 'scope:commands'),
      ]);
    }
    else if (command === '/jobs' && argument) openJob(resolveId(argument, jobs));
    else if (command === '/stop') {
      if (!argument) throw new Error(tr('用法 /stop <任务ID>'));
      background.stop(resolveId(argument, jobs));
    }
    else if (command === '/new') { controller.newSession(); pickPanel('chat'); }
    else if (command === '/open') { controller.select(resolveId(argument, sessions)); pickPanel('chat'); }
    else if (command === '/archive' || command === '/restore') {
      controller.archive(argument ? resolveId(argument, sessions) : session.id, command === '/archive');
    }
    else if (command === '/export') setNotice(tr('已导出 {0}', controller.exportSession()));
    else if (command === '/continue') controller.resume();
    else if (command === '/bottom') { pickPanel('chat'); pausedTail.current = tailVersion; }
    else if (command === '/budget') {
      if (!parts.length) show(tr('上下文预算'), width => budgetLines(budgetStatus, config.maxRunInputTokens, width));
      else {
        if (parts.length !== 2) throw new Error(tr('用法 /budget 64k 96k'));
        controller.budget(parseTokenAmount(parts[0]!), parseTokenAmount(parts[1]!));
        const updated = controller.budgetInfo();
        setNotice(tr('实际输入范围 {0}–{1}，下一次请求生效', number(updated.minTokens), number(updated.effectiveMaxTokens)));
      }
    } else if (command === '/checkpoint') {
      controller.checkpoint(argument || undefined);
      setNotice(tr('上下文阶段已更新'));
    } else if (command === '/instructions') show(tr('原始用户指令'), width => instructionLines(session.instructions, width));
    else if (command === '/replace') {
      if (parts.length < 2) throw new Error(tr('用法 /replace <指令ID> <新内容>'));
      controller.harness().replaceInstruction(parts[0]!, parts.slice(1).join(' '));
      setNotice(tr('指令已替换'));
    } else if (command === '/context') {
      show(tr('上下文快照'), width => contextLines(session, budgetStatus, lastMetric?.contextBreakdown, width));
    } else if (command === '/artifact') {
      const artifact = controller.store.getArtifact(session.id, parts[0] ?? '');
      const structured = parts.length === 1 ? archivedStructure(artifact.label, artifact.text) : undefined;
      if (structured !== undefined) {
        const tool = archivedToolName(artifact.label);
        const title = tool ? toolSummary(tool, '{}') : artifact.label === 'verification commands' ? tr('验证命令') : artifact.label;
        show(tr('归档证据'), width => toolCard(title, structured, width, `artifact:${artifact.id}`, { archiveId: artifact.id }));
        return;
      }
      const start = Number(parts[1] ?? '');
      if (!Number.isSafeInteger(start) || start < 0) throw new Error(tr('偏移必须是非负整数'));
      const end = start + 12000;
      const page = artifact.text.slice(start, end) + (end < artifact.text.length ? tr('\n继续 /artifact {0} {1}', artifact.id, end) : '');
      show(`${artifact.label} / ${start}–${artifact.text.length}`, width => lines(page, width, 'normal', `artifact:${artifact.id}:${start}`));
    } else if (command === '/history' || command === '/memory' && argument) {
      const hits = controller.store.search(session.id, argument, 30, searchText);
      show(tr('检索结果'), width => searchLines(hits, argument, width));
    } else if (command === '/queue') {
      if (argument === 'clear') { controller.store.cancelQueue(session.id); setNotice(tr('待处理消息已取消')); }
      else show(tr('待处理消息'), width => queueLines(queued, width));
    } else if (command === '/diff') show(tr('文件差异'), diffLines(controller.harness().tools.changes.diff(resolveId(argument, changes)).diff), true);
    else if (command === '/undo') {
      const restored = await controller.undo(resolveId(argument, changes));
      setNotice(tr('已恢复 {0}', restored.join(', ')));
    } else if (Object.hasOwn(commandPanels, command!)) pickPanel(commandPanels[command as keyof typeof commandPanels]);
    else throw new Error(tr('未知命令，输入 /help 查看帮助'));
  }

  function dispatch(value: string, fromComposer = true): void {
    if (!value.trim()) return;
    if (/^\/exit(?:\s|$)/.test(value)) { exit(); return; }
    if (fromComposer) {
      if (submittedInput.current === input) return;
      submittedInput.current = input;
    }
    void submit(value).then(() => {
      if (!fromComposer) return;
      if (!/^\/btw\s/.test(value)) setHistory(previous => [...previous, { sessionId: session.id, text: value }].slice(-100));
      setHistoryIndex(-1);
      if (commandEditor !== null) setCommandEditor(previous => previous === input ? null : previous);
      else setEditor(previous => previous === input ? emptyEditor : previous);
    }).catch(error => {
      if (fromComposer && submittedInput.current === input) submittedInput.current = null;
      setNotice(tr('错误：{0}', terminalText(error instanceof Error ? error.message : String(error))));
    });
  }

  function complete(item: CompletionItem): void {
    if (skillMention) {
      const { start, end } = skillMention;
      const suffix = input.text.slice(end);
      const mention = item.name + (suffix ? '' : ' ');
      const next = { text: input.text.slice(0, start) + mention + suffix, cursor: start + mention.length };
      setDismissedInput(next);
      updateInput(next);
      return;
    }
    const text = item.insertText ?? item.name + (item.arguments || item.completions?.length ? ' ' : '');
    updateInput({ text, cursor: text.length });
  }

  function choose(item: CompletionItem): void {
    if (skillMention || item.arguments || item.insertText) complete(item);
    else dispatch(item.name);
  }

  function send(): void {
    if (selectedCompletion && !selectedCompletion.insertText && (input.text !== selectedCompletion.name || skillMention
      || selectedCompletion.arguments && !selectedCompletion.arguments.startsWith('['))) choose(selectedCompletion);
    else dispatch(input.text);
  }

  function openItem(index: number): void {
    if (settingsOpen) { activateSetting(index); return; }
    if (extensionsOpen) {
      setSelection(index);
      const field = extensionFields[index];
      const entry = extensionListOpen ? extensionList[index] : undefined;
      if (field) field.open?.();
      else if (entry && packageFormat) viewPackage(entry);
      else if (entry) openExtensionEntry(entry);
      else { const action = extensionActions[index - extensionRows.length]; if (!action?.disabled) action?.onPress(); }
      return;
    }
    if (interfacesOpen) {
      setSelection(index);
      if (modelDraft) {
        const field = modelFormRows[index]?.key;
        if (field) editInterfaceField(field);
        else {
          const action = modelActions[index - modelFormRows.length];
          if (action && !action.disabled) action.onPress();
        }
      }
      return;
    }
    const item = selectable[index];
    if (!item) return;
    if (panel === 'running') openJob(item.id);
    else {
      setSelection(index);
      dispatch(`${panel === 'sessions' ? '/open' : '/diff'} ${item.id}`, false);
    }
  }

  function changeSettingCategory(index: number): void {
    if (index === settingCategory) return;
    setSettingCategory(index);
    setSelection(0);
    setOffset(0);
    setNotice('');
  }

  function openSettingCategories(): void {
    openChoices(tr('设置分类'), settings.map(({ label }, index) => ({ label, value: String(index) })), String(settingCategory),
      value => { changeSettingCategory(Number(value)); });
  }

  function openChoices(label: string, options: readonly ChoiceOption[], value: string | null, save: ChoiceEdit['save'], hint?: string): void {
    const match = options.findIndex(option => option.value === value);
    const current = match < 0 && value !== null ? options.findIndex(option => option.value === null) : match;
    setSettingEdit({ kind: 'choice', label, options, current, index: Math.max(0, current), error: '', save, ...(hint ? { hint } : {}) });
  }

  function selectChoice(index: number): void {
    if (settingEdit?.kind !== 'choice') return;
    const option = settingEdit.options[index];
    if (!option) return;
    try {
      setSettingEdit(settingEdit.save(option.value) ?? null);
    } catch (error) {
      setSettingEdit({ ...settingEdit, index, error: oneLine(error instanceof Error ? error.message : String(error)) });
    }
  }

  function moveChoice(amount: number): void {
    setSettingEdit(previous => previous?.kind === 'choice'
      ? { ...previous, index: Math.max(0, Math.min(previous.options.length - 1, previous.index + amount)), error: '' } : previous);
  }

  function activateSetting(index: number): void {
    const setting = settingItems[index];
    if (!setting) return;
    setSelection(index);
    if (setting.kind === 'navigate') {
      if (setting.key === 'interfaces') openPanel('interfaces');
      else if (setting.key === 'clearApprovals') openChoices(tr('清除已记住的授权？'), [
        { label: tr('取消'), value: 'cancel' }, { label: tr('确认清除'), value: 'clear' },
      ], 'cancel', value => {
        if (value !== 'clear') return;
        controller.clearRememberedApprovals();
        setNotice(tr('已清除会话和工作区授权'));
      }, tr('清除会话和工作区授权，权限模式不变。'));
      else if (setting.key === 'scope') openChoices(tr('切换会话库'), scopeOptions(), controller.store.scope, value => {
        if (value) switchScope(parseScope(value));
      }, tr('两套会话库绑定当前工作区。'));
      else openExtensionSettings(setting.key);
      return;
    }
    if (setting.kind !== 'switch') {
      const text = settingInput(setting, config);
      const save = (value: string) => {
        controller.updateSettings(settingChanges(setting, value));
        setNotice(setting.key === 'language' ? tr('界面语言已保存') : tr('已保存 · {0}', setting.label));
      };
      const field: FieldEdit = { kind: 'text', label: setting.label, hint: setting.hint, value: { text, cursor: text.length }, error: '', save };
      if (setting.kind === 'choice') {
        openChoices(setting.label, setting.choices, text, value => {
          if (value === null) return { ...field, label: tr('{0} · 自定义', setting.label) };
          if (setting.key === 'permissionMode' && value === 'full-access' && value !== text) {
            return { kind: 'choice', label: tr('确认完全访问？'), hint: tr('在此工作区写文件、执行命令和调用外部工具无需审批。'),
              options: [{ label: tr('取消'), value: 'cancel' }, { label: tr('确认，允许直接执行'), value: 'confirm' }],
              current: 0, index: 0, error: '', save: answer => { if (answer === 'confirm') save(value); } };
          }
          if (value !== text) save(value);
        }, setting.key === 'reasoningEffort' ? tr('选择模型支持的推理强度。') : setting.hint);
      } else setSettingEdit(field);
      return;
    }
    try {
      controller.updateSettings({ [setting.key]: !config[setting.key] });
      setNotice(tr('已保存 · {0}', setting.label));
    } catch (error) { setNotice(tr('错误：{0}', oneLine(error instanceof Error ? error.message : String(error)))); }
  }

  function saveSetting(): void {
    if (settingEdit?.kind !== 'text') return;
    try {
      settingEdit.save(settingEdit.value.text);
      setSettingEdit(null);
    } catch (error) {
      const issue = error instanceof ZodError ? error.issues[0] : undefined;
      const message = issue && issue.code !== 'custom' ? settingEdit.hint : error instanceof Error ? error.message : String(error);
      setSettingEdit({ ...settingEdit, error: oneLine(message) });
    }
  }

  function openInterface(entry: ModelInterface | null): void {
    interfaceReturn.current = selection;
    setModelDraft(interfaceDraft(entry, config));
    setSelection(0);
    setOffset(0);
    setNotice('');
  }

  function editInterfaceField(field: InterfaceField): void {
    if (!modelDraft) return;
    const text = modelDraft[field] ?? '';
    setNotice('');
    const save = (value: string) => {
      const change = interfaceFieldChange(modelDraft, field, value);
      if (change[field] === undefined || change[field] === modelDraft[field]) return;
      const next = { ...modelDraft, ...change };
      if (next.baseURL !== modelDraft.baseURL || switchedProviderDefaults(modelDraft.provider, next.provider).baseURL) delete next.apiKey;
      setModelDraft(next);
    };
    if (field === 'provider') openChoices(interfaceFields()[field].label, protocolOptions, text, value => { if (value !== null) save(value); });
    else setSettingEdit({ kind: 'text', ...interfaceFields()[field], value: { text, cursor: text.length }, error: '',
      secret: field === 'apiKey', confirmLabel: tr('确认'), save });
  }

  function openInterfaceMore(): void {
    if (!modelDraft || !modelMore.length) return;
    openChoices(tr('接口操作'), modelMore, null, value => {
      if (value === 'clearKey') setModelDraft(previous => previous && { ...previous, apiKey: null });
      else if (value === 'remove' && modelDraft.id) setDeleteTarget({ kind: 'interface', id: modelDraft.id, title: modelDraft.name });
    });
  }

  function closeInterfaceForm(id: string | null | undefined = modelDraft?.id): void {
    const entries = interfaces.list();
    const index = id ? entries.findIndex(entry => entry.id === id) + 1 : Math.min(interfaceReturn.current, entries.length);
    setModelDraft(null);
    setSelection(index);
    setOffset(0);
  }

  function saveInterface(activate: boolean): void {
    if (!modelDraft) return;
    try {
      controller.saveModelInterface(modelDraft, modelDraft.id, activate);
      closeInterfaceForm(modelDraft.id ?? interfaces.list().at(-1)?.id);
      setNotice(activate ? tr('已保存并切换接口') : tr('接口已保存'));
    } catch (error) { setNotice(tr('错误：{0}', oneLine(error instanceof Error ? error.message : String(error)))); }
  }

  function useSelectedInterface(): void {
    if (modelInUse) return;
    const id = modelEntry?.id ?? null;
    try {
      controller.selectModelInterface(id);
      setNotice(id ? tr('已切换接口') : tr('已切换到工作区配置'));
    } catch (error) { setNotice(tr('错误：{0}', oneLine(error instanceof Error ? error.message : String(error)))); }
  }

  function backFromInterfaces(): void {
    setNotice('');
    if (modelDraft) closeInterfaceForm();
    else {
      setSettingCategory(modelSettingsGroup);
      openPanel('settings');
    }
  }

  function openExtensionSettings(kind: ExtensionKind): void {
    if (!extensions) { setNotice(tr('错误：当前入口未加载扩展配置。')); return; }
    setExtensionView({ kind, scope: 'project' });
    setListFocused(true);
    setSelection(0);
    setOffset(0);
    setNotice('');
  }

  function openExtensionScope(): void {
    if (!extensionView || extensionOperation.current) return;
    const { kind, scope } = extensionView;
    openChoices(tr('配置范围'), extensionScopeOptions(), scope, value => {
      if (!value || value === scope) return;
      setExtensionView({ kind, scope: parseScope(value) });
      setSelection(0);
      setOffset(0);
      setNotice('');
    });
  }

  function changeExtensions(operation: (signal: AbortSignal) => void | Promise<void>, success?: string): void {
    if (extensionOperation.current) return;
    const abort = new AbortController();
    extensionOperation.current = abort;
    setNotice(success ? tr('正在保存配置…') : tr('正在检查连接…'));
    void (async () => {
      let message = '';
      try {
        await operation(abort.signal);
        if (success) {
          controller.refreshExtensions();
          message = success;
        }
      } catch (error) {
        message = tr('错误：{0}', extensionError(error));
      } finally {
        if (extensionOperation.current === abort) extensionOperation.current = null;
        if (!abort.signal.aborted) setNotice(message);
      }
    })();
  }

  function cancelExtensionOperation(): void {
    extensionOperation.current?.abort();
    extensionOperation.current = null;
  }

  function extensionError(error: unknown): string {
    const message = error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error);
    return oneLine(message ?? tr('无法保存扩展配置。'));
  }

  function openExtensionForm(entry?: ExtensionEntry): void {
    if (!extensions || !extensionView || extensionOperation.current) return;
    const { kind, scope } = extensionView;
    try {
      const original = entry?.name ?? null;
      if (kind !== 'mcp') setExtensionDraft({ kind, original: null, value: { name: '', description: '', ...(kind === 'instructionPacks' ? { body: '' } : {}) } });
      else setExtensionDraft({ kind, original, value: mcpDraft(entry?.name, entry ? extensions.mcp.definition(scope, entry.name) : undefined) });
      setSelection(0);
      setOffset(0);
      setNotice('');
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function closeExtensionForm(): void {
    cancelExtensionOperation();
    setExtensionDraft(null);
    setSelection(Math.max(0, extensionList.findIndex(entry => entry.name === extensionDraft?.original)));
    setOffset(0);
    setNotice('');
  }

  function backFromExtensions(): void {
    if (extensionDraft) { closeExtensionForm(); return; }
    if (viewedPackage) {
      setViewedPackage(null);
      setSelection(Math.max(0, extensionList.findIndex(entry => entry.name === viewedPackage.name)));
      setOffset(0);
      return;
    }
    cancelExtensionOperation();
    setExtensionView(null);
    setSelection(settingItems.findIndex(setting => setting.key === extensionView?.kind));
    setOffset(0);
    setNotice('');
  }

  function saveExtension(): void {
    if (!extensionDraft || !extensions || !extensionView) return;
    const { scope, kind } = extensionView;
    const draft = extensionDraft;
    changeExtensions(async signal => {
      const name = draft.value.name;
      if (draft.kind !== 'mcp') {
        extensions[draft.kind].createPackage(scope, draft.value, draft.value.body);
      } else {
        const previous = draft.original ? extensions.mcp.definition(scope, draft.original) : undefined;
        await extensions.mcp.add(scope, name, mcpInput(draft.value, previous), draft.original !== null);
      }
      if (signal.aborted) return;
      setExtensionDraft(null);
      const entries = extensionEntries(extensions, kind, scope);
      setSelection(Math.max(0, entries.findIndex(entry => entry.name === name)));
      setOffset(0);
      const pack = draft.kind === 'mcp' ? undefined : entries.find(entry => entry.name === name);
      if (pack) viewPackage(pack);
    }, draft.kind === 'mcp' ? tr('服务已保存') : tr('{0}已创建', packageFormats()[draft.kind].label));
  }

  function reloadExtensions(): void {
    if (!extensions || !extensionView) return;
    const { kind, scope } = extensionView;
    changeExtensions(async signal => {
      await extensions[kind].reload();
      if (!signal.aborted) setSelection(Math.min(selection, Math.max(0, extensionEntries(extensions, kind, scope).length - 1)));
    }, tr('配置已刷新'));
  }

  function toggleExtension(entry: ExtensionEntry): void {
    if (!extensions || !extensionView) return;
    const { kind, scope } = extensionView;
    const status = entry.enabled ? tr('已停用') : tr('已启用');
    changeExtensions(async () => { await extensions[kind].setEnabled(scope, entry.name, !entry.enabled); },
      kind === 'instructionPacks' ? tr('{0}，下次运行生效', status) : status);
  }

  function viewPackage(entry: ExtensionEntry): void {
    if (!extensions || !extensionView || extensionView.kind === 'mcp') return;
    const { kind } = extensionView;
    const scope = entry.inherited ? 'user' : extensionView.scope;
    try {
      setViewedPackage(packagePreview(kind, entry.name, entry.detail, scope, extensions[kind].packageDirectory(scope, entry.name), entry.bundled));
      setSelection(0);
      setOffset(0);
      setNotice('');
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function editInstructionPack(): void {
    if (!viewedPackage || !extensions || extensionOperation.current) return;
    const { scope, name } = viewedPackage;
    const packs = extensions.instructionPacks;
    try {
      const body = packs.body(scope, name);
      const text = body.replaceAll('\r\n', '\n');
      setSettingEdit({ kind: 'text', label: tr('编辑指令正文'), hint: tr('支持 Markdown，Enter 保存，Alt+Enter 换行。'),
        value: { text, cursor: 0 }, error: '', multiline: true, confirmLabel: tr('保存'), save(replacement) {
          if (text === replacement) return;
          packs.saveBody(scope, name, replacement, body);
          setNotice(tr('正文已保存，下次运行生效'));
        } });
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function revealPackage(): void {
    if (!viewedPackage || !extensions) return;
    try {
      const { kind, scope, name } = viewedPackage;
      const directory = extensions[kind].packageDirectory(scope, name);
      void openPackageFolder(directory).catch(error => setNotice(tr('错误：{0}', extensionError(error))));
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function importPackage(): void {
    if (!extensions || !extensionView || extensionView.kind === 'mcp' || extensionOperation.current) return;
    const { kind, scope } = extensionView;
    const workspace = controller.store.root;
    try {
      setSettingEdit(browsePackageFolders(kind, workspace, workspace, directory => {
        changeExtensions(async signal => {
          const name = await extensions[kind].importPackage(scope, directory, signal);
          if (signal.aborted) return;
          const index = extensionEntries(extensions, kind, scope).findIndex(entry => entry.name === name);
          setSelection(Math.max(0, index));
          setOffset(0);
        }, tr('{0}已导入', packageFormats()[kind].label));
      }));
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function openArchivedPackages(): void {
    if (!extensions || !extensionView || extensionView.kind === 'mcp' || extensionOperation.current) return;
    const { kind, scope } = extensionView;
    try {
      const entries = extensions[kind].archived(scope);
      if (!entries.length) { setNotice(tr('回收站为空。')); return; }
      openChoices(tr('{0}回收站', scopeLabels()[scope]), entries.map(entry => ({
        label: oneLine(entry.label), value: entry.id, detail: entry.removedAt.toLocaleString(),
      })), null, value => {
        if (!value) return;
        changeExtensions(() => {
          const name = extensions[kind].restorePackage(scope, value);
          setSelection(Math.max(0, extensionEntries(extensions, kind, scope).findIndex(entry => entry.name === name)));
        }, tr('{0}已恢复', packageFormats()[kind].label));
      }, tr('选择要恢复的{0}。', packageFormats()[kind].label));
    } catch (error) { setNotice(tr('错误：{0}', extensionError(error))); }
  }

  function openExtensionEntry(entry: ExtensionEntry): void {
    if (!extensions || !extensionView || extensionOperation.current) return;
    const { kind, scope } = extensionView;
    const options: ChoiceOption[] = kind !== 'mcp' ? [] : [
      entry.inherited ? { value: 'user', label: tr('查看用户级配置') } : { value: 'edit', label: tr('编辑配置') },
      { value: 'toggle', label: entry.enabled ? tr('停用') : tr('启用'), detail: scopeLabels()[scope] },
    ];
    if (kind === 'mcp' && entry.enabled) options.push({ value: 'check', label: tr('检查连接') });
    const inheritLabel = entry.bundled && scope === 'user' ? tr('恢复默认') : tr('恢复继承');
    if ((entry.inherited || entry.bundled) && entry.hasOverride) options.push({ value: 'inherit', label: inheritLabel });
    if (!entry.inherited && !entry.bundled) options.push({ value: 'remove', label: kind === 'mcp' ? tr('移除服务') : tr('移到回收站') });
    openChoices(entry.name, options, null, value => {
      if (value === 'edit') openExtensionForm(entry);
      else if (value === 'toggle') toggleExtension(entry);
      else if (value === 'user') {
        setExtensionView({ kind, scope: 'user' });
        setSelection(Math.max(0, extensionEntries(extensions, kind, 'user').findIndex(item => item.name === entry.name)));
        setOffset(0);
      } else if (value === 'check') checkMcp(entry, scope);
      else if (value === 'inherit') changeExtensions(async () => {
        if (kind !== 'mcp') extensions[kind].setEnabled(scope, entry.name, undefined);
        else await extensions.mcp.remove(scope, entry.name);
      }, tr('已{0}', inheritLabel));
      else if (value === 'remove') setDeleteTarget({ kind, scope, id: entry.name, title: entry.name });
    });
  }

  function checkMcp(entry: ExtensionEntry, scope: StorageScope): void {
    changeExtensions(async signal => {
      const result = await extensions!.mcp.listTools(entry.name, undefined, undefined, signal, scope === 'user' ? 'user' : undefined);
      if (signal.aborted) return;
      setNotice('');
      show(tr('连接检查 · {0}', entry.name), width => [section(tr('已连接'), width, 'mcp:connected', '', 'success'), blank,
        ...(result.tools.length ? result.tools.flatMap(tool => [section(tool.name, width, `mcp:${tool.name}`),
          ...lines(tool.description ?? '', width, 'muted')]) : lines(tr('服务未提供工具。'), width, 'muted')),
        ...(result.nextCursor ? lines(tr('此处显示首批工具。'), width, 'muted') : [])]);
    });
  }

  function editSetting(text: string, key: Parameters<typeof editInput>[2]): void {
    setSettingEdit(previous => previous?.kind === 'text' ? editField(previous, text, key, layout.mainWidth, layout.height - layout.headerRows) : previous);
  }

  function focusItem(index: number): void {
    if (!viewRows) return;
    const first = content.findIndex(line => line.item === index);
    const last = content.findLastIndex(line => line.item === index);
    if (first >= 0 && first < fitted.start) setOffset(first);
    else if (first >= 0 && last >= fitted.end) setOffset(Math.min(first, last - viewRows + 1));
  }

  function toggleCommands(): void {
    setSideFocus(false);
    if (commandEditor !== null) setCommandEditor(null);
    else if (commandOpen) setDismissedInput(input);
    else {
      setDismissedInput(null);
      setMenuIndex(0);
      setCommandEditor({ text: '/', cursor: 1 });
    }
  }

  function loadEarlier(next: number): void {
    if (followChat && next >= maximum - layout.contentRows * 2 && conversationEvents.length >= eventLimit) {
      setEventLimit(previous => previous === eventLimit ? previous + pageSize : previous);
    }
  }

  function scrollBy(amount: number): void {
    if (followChat && offset === 0 && amount < 0 && maximum > 0) pausedTail.current = tailVersion;
    setOffset(previous => Math.min(maximum, Math.max(0, previous + (followChat ? -amount : amount))));
    if (amount < 0) loadEarlier(offset - amount);
  }

  function scrollTo(row: number): void {
    const next = Math.min(maximum, Math.max(0, row));
    if (followChat && offset === 0) pausedTail.current = tailVersion;
    const nextOffset = followChat ? maximum - next : next;
    setOffset(nextOffset);
    if (next < fitted.start) loadEarlier(nextOffset);
  }

  const approval = useApproval(controller.approvals, layout.mainWidth, layout.height - layout.headerRows);
  const questions = useQuestions(controller.questions,layout.mainWidth,layout.height-layout.headerRows);
  const modalOpen = approval.open || questions.open || addons.visible || !!deleteTarget || !!settingEdit;
  usePaste(text => {
    if (deleteTarget || approval.open) return;
    if (questions.open) { questions.input(text,{}); return; }
    if (sideFocused) { side.current?.input(text, {}); return; }
    if (addons.visible || addons.pending || addons.layoutFocus) { addons.input(text,{}); return; }
    if (settingEdit?.kind === 'text') { editSetting(text, {}); return; }
    if (preferencesOpen) return;
    setDrawerOpen(false);
    setListFocused(false);
    setHistoryIndex(-1);
    updateInput(previous => editInput(previous, text, {}));
  });
  useInput((text, key) => {
    if (key.eventType === 'release') return;
    if (sideActive && !drawerVisible && key.tab && (sideFocused || !selectedCompletion)) {
      if (key.eventType !== 'repeat') setSideFocus(!sideFocused);
      return;
    }
    if (sideFocused) { side.current?.input(text, key); return; }
    if (key.ctrl && text === 'c') { if (busy) controller.interrupt(); else if (addons.pending) addons.input(text,key); else exit(); return; }
    if (approval.open) { approval.input(text, key); return; }
    if (questions.open) { questions.input(text,key); return; }
    if (!settingEdit && !deleteTarget && addons.input(text,key)) return;
    if (deleteTarget) {
      if (key.escape) setDeleteTarget(null);
      else if (key.return && key.eventType !== 'repeat') confirmDelete();
      return;
    }
    if (settingEdit?.kind === 'choice') {
      if (key.escape) setSettingEdit(null);
      else if (key.upArrow || key.downArrow || key.tab || key.home || key.end) {
        moveChoice(key.home ? -settingEdit.options.length : key.end ? settingEdit.options.length : key.upArrow || key.tab && key.shift ? -1 : 1);
      } else if (key.return && key.eventType !== 'repeat' && !key.shift && !key.meta) selectChoice(settingEdit.index);
      return;
    }
    if (settingEdit?.kind === 'text') {
      if (key.escape) setSettingEdit(null);
      else if (text.length > 1 && /[\r\n]/.test(text)) editSetting(text, {});
      else if (key.return && !key.shift && !key.meta && text !== '\n') saveSetting();
      else if (!key.tab && (settingEdit.multiline || !key.return && !(key.ctrl && text === 'j'))) editSetting(text, key);
      return;
    }
    if (key.ctrl && text === 'b') { toggleSidebar(); return; }
    if (key.ctrl && text === 'g') { openPanel('running'); return; }
    if (key.ctrl && text === 't') { openPanel(settingsOpen ? 'chat' : 'settings'); return; }
    if (drawerVisible) {
      setDrawerOpen(false);
      if (key.escape || key.return || key.ctrl || !text) return;
    }
    if (key.escape) {
      if (commandEditor) setCommandEditor(null);
      else if (menu.length) setDismissedInput(input);
      else if (detail) closeDetail();
      else if (extensionsOpen) backFromExtensions();
      else if (interfacesOpen) backFromInterfaces();
      else if (panel !== 'chat') pickPanel('chat');
      else controller.interrupt();
      return;
    }
    if (preferencesOpen) {
      if (settingsOpen && (key.leftArrow || key.rightArrow)) {
        changeSettingCategory((settingCategory + (key.leftArrow ? -1 : 1) + settings.length) % settings.length);
      } else if (extensionListOpen && (key.leftArrow || key.rightArrow)) {
        openExtensionScope();
      } else if (extensionListOpen && !key.ctrl && !key.meta && key.eventType !== 'repeat' && text.toLowerCase() === 'n') {
        openExtensionForm();
      } else if (viewedPackage && (key.upArrow || key.downArrow)) {
        scrollBy(key.upArrow ? -1 : 1);
      } else if (interfacesOpen && !modelDraft && !key.ctrl && !key.meta && key.eventType !== 'repeat' && text.toLowerCase() === 'n') {
        openInterface(null);
      } else if (interfacesOpen && !modelDraft && modelEntry && !key.ctrl && !key.meta && key.eventType !== 'repeat' && text.toLowerCase() === 'e') {
        openInterface(modelEntry);
      } else if (key.pageUp || key.pageDown) scrollBy((key.pageUp ? -1 : 1) * Math.max(1, viewRows - 2));
      else if (key.upArrow || key.downArrow || key.tab || key.home || key.end) {
        const last = Math.max(0, (settingsOpen ? settingItems.length : extensionsOpen ? extensionRows.length + extensionActions.length
          : modelRows.length + (modelDraft && toolbarRows ? modelActions.length : 0)) - 1);
        const direction = key.upArrow || key.tab && key.shift ? -1 : 1;
        const next = key.home ? 0 : key.end ? last : Math.max(0, Math.min(last, selection + direction));
        setSelection(next);
        focusItem(next);
      } else if (key.eventType !== 'repeat' && (key.return || text === ' ' && settingsOpen && settingItems[selection]?.kind === 'switch')) {
        if (extensionsOpen && selection >= extensionRows.length || modelDraft && selection >= modelRows.length && toolbarRows) openItem(selection);
        else if (!visible.some(line => line.item === selection)) focusItem(selection);
        else if (interfacesOpen && !modelDraft) useSelectedInterface();
        else openItem(selection);
      }
      return;
    }
    if (menu.length && (key.upArrow || key.downArrow)) {
      setMenuIndex(index => (index + (key.upArrow ? -1 : 1) + menu.length) % menu.length);
      return;
    }
    if (key.tab) { if (selectedCompletion) complete(selectedCompletion); return; }
    if (key.ctrl && text === 'o') { setExpanded(value => !value); return; }
    if (key.ctrl && key.end) { setOffset(job ? maximum : 0); pausedTail.current = tailVersion; return; }
    if (key.pageUp || key.pageDown) { scrollBy((key.pageUp ? -1 : 1) * Math.max(3, layout.contentRows - 2)); return; }
    if (!inputFocused && !detail && panel === 'running') {
      if (key.delete && key.eventType !== 'repeat' && !jobLog) {
        const target = job ?? jobs[jobSelection];
        if (target) stopJob(target.id);
        return;
      }
      if (jobLog && log && (key.leftArrow || key.rightArrow)) {
        const next = jobLog.offset + (key.leftArrow ? -logPageSize : logPageSize);
        if (next >= 0 && next < log.total) openLog(jobLog.stream, next);
        return;
      }
      if (job && !jobLog && (text.toLowerCase() === 'o' || text.toLowerCase() === 'e')) { openLog(text.toLowerCase() === 'o' ? 'stdout' : 'stderr'); return; }
      if (job && (key.upArrow || key.downArrow)) { scrollBy(key.upArrow ? -1 : 1); return; }
    }
    if (!inputFocused && !detail && (panel === 'sessions' || panel === 'changes' || panel === 'running')) {
      if (panel === 'sessions' && key.delete && key.eventType !== 'repeat') {
        const item = sessions[selection];
        if (item) sessionAction('delete', item.id);
        return;
      }
      const index = panel === 'running' ? jobSelection : selection;
      if (key.upArrow || key.downArrow) {
        const next = Math.min(Math.max(0, index + (key.upArrow ? -1 : 1)), Math.max(0, selectable.length - 1));
        if (panel === 'running') setSelectedJobId(jobs[next]?.id ?? null);
        else setSelection(next);
        focusItem(next);
        return;
      }
      if (key.return) { openItem(index); return; }
    }
    if (!commandEditor && key.upArrow && (!input.text || historyIndex >= 0)) {
      const index = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      const value = history[index]?.text ?? '';
      setHistoryIndex(index);
      updateInput({ text: value, cursor: value.length });
      return;
    }
    if (!commandEditor && key.downArrow && historyIndex >= 0) {
      const index = historyIndex + 1;
      const value = history[index]?.text ?? '';
      setHistoryIndex(index < history.length ? index : -1);
      updateInput({ text: value, cursor: value.length });
      return;
    }
    if (key.upArrow || key.downArrow) {
      updateInput(previous => ({ ...previous, cursor: moveVisualCursor(previous.text, previous.cursor, geometry.editorColumns, key.upArrow ? -1 : 1, editorCache) }));
      return;
    }
    const pasted = text.length > 1 && /[\r\n]/.test(text);
    if (key.return && !key.meta && !key.shift && text !== '\n' && !pasted) { send(); return; }
    setListFocused(false);
    setHistoryIndex(-1);
    updateInput(previous => editInput(previous, text, pasted ? {} : key));
  });

  const mainX = layout.x + layout.width - layout.mainWidth;
  const composerOffset = layout.composerLeft - mainX;
  const menuWidth = Math.min(layout.composerWidth, 60);
  const menuOffset = commandEditor === null ? 0 : layout.composerWidth - menuWidth;
  const regions = useTerminalMouse(event => {
    if (approval.open) { approval.move(event.direction * config.uiScrollLines); return; }
    if (questions.open) { questions.move(event.direction*config.uiScrollLines); return; }
    if (addons.visible || addons.layoutFocus) { addons.wheel(event.direction*config.uiScrollLines); return; }
    if (settingEdit?.kind === 'choice') { moveChoice(event.direction); return; }
    if (drawerVisible || deleteTarget || settingEdit) return;
    if (sideVisible && event.x >= sideLeft && event.x < sideLeft + sideWidth) {
      side.current?.scroll(event.direction * config.uiScrollLines * (event.ctrl ? 3 : 1));
      return;
    }
    if (event.x < mainX || event.x >= mainX + layout.mainWidth) return;
    const menuY = layout.composerY - layout.menuCount - layout.menuHintRows - layout.menuBorder;
    const menuX = layout.composerLeft + menuOffset;
    if (layout.menuCount && event.x >= menuX && event.x < menuX + menuWidth && event.y >= menuY && event.y < layout.composerY) {
      setMenuIndex(index => Math.min(menu.length - 1, Math.max(0, index + event.direction)));
    } else if (event.y >= layout.headerRows && event.y < layout.headerRows + layout.viewportRows) {
      scrollBy(event.direction * controller.config.uiScrollLines * (event.ctrl ? 3 : 1));
    }
  }, controller.config.uiMouse);
  const backgroundRegions = modalOpen ? null : regions;
  const preferenceDialogOpen = Boolean(settingEdit || deleteTarget && deleteTarget.kind !== 'session');

  const interfaceTitle = interfacesOpen && modelDraft ? modelDraft.id ? tr('编辑接口 · {0}', oneLine(modelDraft.name)) : tr('新增模型接口') : '';
  const extensionTitle = extensionsOpen && extensionView ? viewedPackage ? viewedPackage.name
    : extensionDraft ? `${extensionDraft.kind === 'mcp' ? extensionDraft.original ? tr('编辑 MCP') : tr('新增 MCP') : tr('新建{0}', packageFormats()[extensionDraft.kind].label)} · ${scopeLabels()[extensionView.scope]}`
      : extensionTitles()[extensionView.kind] : '';
  const title = extensionTitle || interfaceTitle || (sessionList ? tr('全部会话') : oneLine(detail?.kind === 'text' ? detail.title
    : jobLog ? jobStreamLabels()[jobLog.stream] : job?.label || (panel === 'chat' ? sessions.find(item => item.id === session.id)?.title ?? session.title : panelLabels()[panel])));
  const headingActions: PanelAction[] = [];
  if (job) {
    if (jobLog && log) {
      if (jobLog.offset) headingActions.push({ label: tr('上一页'), onPress: () => openLog(jobLog.stream, jobLog.offset - logPageSize) });
      if (jobLog.offset + logPageSize < log.total) headingActions.push({ label: tr('下一页'), onPress: () => openLog(jobLog.stream, jobLog.offset + logPageSize) });
    } else if (job.status === 'running') headingActions.push({ label: tr('停止任务'), onPress: () => stopJob(job.id), danger: true });
    else {
      if (job.stdoutRef) headingActions.push({ label: tr('输出'), onPress: () => openLog('stdout') });
      if (job.stderrRef) headingActions.push({ label: tr('错误'), onPress: () => openLog('stderr') });
    }
  } else if (panel === 'running' && !detail) {
    const selected = jobs[jobSelection];
    if (selected?.status === 'running') headingActions.push({ label: tr('停止任务'), onPress: () => stopJob(selected.id), danger: true });
  } else if (followChat && !layout.sidebarWidth && planProgress && bodyWidth >= 44) headingActions.push({ label: planProgress, onPress: () => openPanel('tasks') });
  const detailAction = hasDetails || expanded ? tr('{0}{1}', expanded ? tr('▾ 收起') : tr('▸ 展开'), compact ? tr('详情') : tr('工具')) : '';
  const followAction = followChat && fitted.offset > 0 ? unread ? tr('↓ 新输出') : tr('↓ 底部') : '';
  const inputPosition = editorLayout.totalRows > editorLayout.rows.length
    ? tr('{0}/{1} 行', editorLayout.firstRow + editorLayout.cursorRow + 1, editorLayout.totalRows) : '';
  const permissionLabel = { standard: tr('标准审批'), readonly: tr('只读'), 'full-access': tr('完全访问') }[config.permissionMode];
  const modes = activeModes(config);
  const goalStatus = session.goal && (session.goal.status === 'running' || resumable(session.goal)) ? goalLabel(session.goal) : '';
  const footer = useMemo(() => [layout.composerControls ? '' : inputPosition, permissionLabel,
    goalStatus || (modes.persistentReasoning ? modes.persistentBackend === 'native' ? tr('GPT 原生') : tr('持久推理') : ''),
    modes.speedMode === 'auto' ? '' : modes.speedMode === 'fast' ? 'Fast' : 'Ultrafast',
    layout.width >= 34 ? scopeLabels()[controller.store.scope] : '', oneLine(config.model)].filter(Boolean),
    [layout.composerControls, inputPosition, permissionLabel, layout.width, controller.store.scope, config.model, config.language, modes.speedMode, modes.persistentReasoning, modes.persistentBackend, goalStatus]);
  const preferenceBack = interfacesOpen ? backFromInterfaces : extensionsOpen ? backFromExtensions : () => openPanel('chat');
  const settingsBackWidth = modelDraft && toolbarRows || preferenceHeadingRows && bodyWidth >= 21 ? 0 : bodyWidth >= 6 ? 6 : 0;
  const preferenceHelp = settingsOpen ? tr('←→ 分类   ↑↓ 选择   Enter 修改') : extensionsOpen
    ? viewedPackage ? tr('↑↓ 滚动   Tab 选择操作   Esc 返回')
      : extensionDraft ? tr('Tab 移动   Enter 编辑   Esc 返回') : tr('←→ 范围   ↑↓ 选择   Enter 打开   N 新建')
    : modelDraft ? tr('Tab 移动   Enter 确认   Esc 取消')
    : tr('↑↓ 选择   Enter 使用   E 编辑   N 新增');
  const sidebarHeight = layout.height - layout.headerRows + mainSpace;
  const aboveComposer = sidebarHeight - layout.composerRows - layout.footerRows;
  const drawerHeight = aboveComposer >= 9 ? aboveComposer : sidebarHeight;
  const usage = efficiency.inputTokens === null ? '—' : `${efficiency.usageComplete ? '' : '≥'}${number(efficiency.inputTokens + (efficiency.outputTokens ?? 0))}`;
  const themeKey = locale() + ':' + addons.themeRevision;
  const onPanel = useHandler(openPanel);
  const onNew = useHandler(() => navigate('/new'));
  const onSession = useHandler((id:string) => sessionAction('open',id));
  const onDelete = useHandler((id:string) => sessionAction('delete',id));
  const onItem = useHandler(openItem);
  const onSessionAction = useHandler(sessionAction);
  const onScrollTo = useHandler(scrollTo);
  const onSidebar = useHandler(toggleSidebar);
  const onUsage = useHandler(() => openPanel('metrics'));
  const onContext = useHandler(() => navigate('/context'));
  const onCommands = useHandler(toggleCommands);
  const onSubmit = useHandler(send);
  const onLocate = useHandler((row:number, column:number) => {
    setSideFocus(false);
    setListFocused(false);
    setHistoryIndex(-1);
    const target = editorLayout.rows[row];
    if (target) updateInput(previous => ({ ...previous,
      cursor: previous.text === editorText ? editorIndexAt(target, column) : previous.text.length }));
  });
  const sidebar = (width: number, shown: number, docked: boolean) => {
    const height = docked ? sidebarHeight : drawerHeight;
    return <Box width={shown} height={height} flexShrink={0} marginRight={docked ? 2 : 0}
      position={docked ? 'relative' : 'absolute'} top={0} left={0} overflow="hidden">
      <Box position="absolute" left={shown - width} top={0} flexDirection="column">
        <MouseRegions.Provider value={shown === width ? backgroundRegions : null}>
          {addons.region('sidebar',width)}
          <MemoSidebar key={themeKey} width={width} height={Math.max(1,height-addons.space('sidebar'))} overlay={!docked} panel={panel} sessionId={session.id}
            sessions={sessions} plan={planCount} changes={changes.length} jobs={background.count}
            onPanel={onPanel} onNew={onNew} onSession={onSession} onDelete={onDelete} />
        </MouseRegions.Provider>
      </Box>
    </Box>;
  };

  const view = <MemoRows key={themeKey + viewportKey} visible={visible} rows={preferencesOpen ? Math.min(viewRows, content.length) : viewRows}
    width={preferencesOpen ? viewWidth : innerWidth} rail={scrollRail} total={content.length} start={fitted.start} animated={animated} appear={!followChat}
    highlightItems={preferencesOpen} contrast={drawerVisible ? 1 - 0.62 * drawerWidth / drawerColumns : 1}
    onItem={onItem} onSessionAction={onSessionAction} onScrollTo={onScrollTo} />;
  const header = <MemoHeader key={themeKey} layout={layout} workspace={oneLine(controller.store.root)} budget={budgetStatus}
          usage={usage} usageOpen={panel === 'metrics' && !detail} onUsage={onUsage}
          sidebarOpen={Boolean(sidebarTarget || drawer)} onSidebar={canDock || canDrawSidebar ? onSidebar : undefined}
          onContext={onContext} />;
  const chatPane = <Box height={layout.viewportRows} width={paneWidth} alignSelf={followChat ? 'flex-start' : 'center'} marginLeft={followChat ? composerOffset : 0}
      borderStyle={layout.chatBorder ? 'round' : undefined} borderColor={terminalColors.outline}
      paddingX={paneInset - layout.chatBorder} flexDirection="column" flexShrink={0} overflow="hidden">
      {preferencesOpen ? <>
        {preferenceHeadingRows > 0 && <PanelHeading title={interfacesOpen && !modelDraft && bodyWidth < 24 ? tr('模型接口') : title}
          width={bodyWidth} rows={preferenceHeadingRows} label={modelDraft && toolbarRows ? '' : bodyWidth >= 38 ? tr('返回 Esc') : tr('返回')}
          actions={interfacesOpen && !modelDraft ? [{ label: bodyWidth >= 31 ? tr('+ 新增接口') : bodyWidth >= 24 ? tr('+ 新增') : '+',
            primary: true, onPress: () => openInterface(null) }] : []} onPress={preferenceBack} />}
        {settingsOpen && <SettingsNavigation width={bodyWidth} rows={categoryRows} active={settingCategory}
          onSelect={changeSettingCategory} onBrowse={openSettingCategories} />}
        {extensionsOpen && extensionView && categoryRows > 0 && <Action label={`${scopeLabels()[extensionView.scope]} ▾`}
          width={Math.min(14, bodyWidth)} align="left" selected onPress={openExtensionScope} />}
        {preferenceGap > 0 && <Box height={preferenceGap} flexShrink={0} />}
        <Box width={bodyWidth} flexDirection="column" flexShrink={0} overflow="hidden" paddingX={preferenceFrame}
          borderStyle={preferenceFrame ? 'round' : undefined} borderColor={terminalColors.outline}>
          {view}
        </Box>
        {toolbarGap > 0 && <Box height={toolbarGap} flexShrink={0} />}
        {toolbarRows > 0 && <PreferenceToolbar actions={preferenceActions} width={bodyWidth}
          selection={extensionsOpen ? selection - extensionRows.length : modelDraft ? selection - modelRows.length : -1} />}
      </> : <>
        {layout.auxiliaryRows > 0 && <PanelHeading title={title} width={bodyWidth} rows={layout.auxiliaryRows} label={followChat ? detailAction : tr('返回 Esc')}
          hint={sessionList ? tr('{0} 个', number(sessions.length)) : panel === 'running' && !detail && jobs.length ? tr('↑↓ 选择  Enter 查看') : undefined} divider={!sessionList && !followChat}
          actions={headingActions}
          onPress={() => followChat ? setExpanded(value => !value) : detail ? closeDetail() : openPanel('chat')} />}
        {followChat && !content.length && !session.instructions.length && !busy && !menuItems.length && !canResume
          ? <Welcome width={bodyWidth} rows={viewRows} onCommand={navigate} /> : view}
      </>}
    </Box>;
  const composer = <MemoComposer key={'composer:' + themeKey} editor={editorLayout} layout={layout} native={nativeCursor} animated={animated} focused={inputFocused && !sideFocused && !drawerVisible && !deleteTarget && !modalOpen && !addons.layoutFocus}
        empty={!input.text} canSubmit={Boolean(input.text.trim())} busy={busy && !input.text.startsWith('/')}
        hint={inputPosition || tr('Alt+Enter 换行')} commandOpen={commandOpen} onCommands={onCommands} onSubmit={onSubmit} onLocate={onLocate} />;
  const statusBar = <MemoFooter key={'footer:' + themeKey} layout={layout} panel={panel} metadata={footer} shortcut={sideActive && !sideDocked ? tr('Tab 侧聊') : tr('Ctrl+B 侧栏')} jobs={background.count}
        commandOpen={commandOpen} onPanel={onPanel} onCommands={onCommands} onNew={onNew} />;
  const main = <Box width={layout.mainWidth} height={sidebarHeight} flexDirection="column" flexShrink={0} overflow="hidden">
    {addons.region(preferencesOpen ? 'settings' : 'chat', layout.mainWidth)}
    {chatPane}
    {preferencesOpen ? layout.footerRows > 0 && <Box width={paneWidth} height={1} alignSelf="center" paddingX={layout.inset} flexShrink={0} justifyContent="space-between" overflow="hidden">
      <Text color={notice.startsWith(tr('错误')) ? palette.error : notice ? palette.accent : palette.muted} wrap="truncate-end">
        {truncateCells(notice || preferenceHelp, bodyWidth - settingsBackWidth)}
      </Text>
      {settingsBackWidth > 0 && <Action label={tr('返回')} width={settingsBackWidth} onPress={preferenceBack} />}
    </Box> : <Box width={layout.composerWidth} marginLeft={composerOffset} flexDirection="column" flexShrink={0}>
      {layout.statusDividerRows > 0 && <Box height={1} paddingX={composerContentInset} flexShrink={0}>
        <Text color={terminalColors.line} aria-hidden>{'─'.repeat(layout.composerWidth - 2 * composerContentInset)}</Text>
      </Box>}
      {layout.statusRows > 0 && <Box height={1} paddingX={composerContentInset} flexShrink={0} overflow="hidden">
        <Box flexGrow={1} overflow="hidden">{savedInterruption
          ? <Text color={session.status === 'failed' ? palette.error : palette.warning}>{session.status === 'failed' ? tr('请求未完成') : tr('已中断')}</Text>
          : <ActivityIndicator state={progress} animated={animated} queued={queued.length}
            background={Boolean(controller.activeId && controller.activeId !== session.id)} />}</Box>
        {followAction && bodyWidth >= 23 && <Action label={followAction} tone="info" onPress={() => { setOffset(0); pausedTail.current = tailVersion; }} />}
        {layout.composerWidth >= 22 && (busy ? <Action label={tr('停止 Esc')} tone="warning" danger onPress={() => controller.interrupt()} />
          : canResume ? <Action label={tr('继续')} primary onPress={() => dispatch('/continue', false)} /> : null)}
      </Box>}
      {layout.noticeRows > 0 && <Box height={1} paddingX={composerContentInset} flexShrink={0} overflow="hidden">
        <Text color={notice.startsWith(tr('错误')) || controller.lastError ? palette.error : palette.accent} wrap="truncate-end">{oneLine(noticeText)}</Text>
      </Box>}
      {menuItems.length > 0 && <Box marginLeft={menuOffset}>
        <CompletionMenu items={menuItems} label={skillMention ? tr('技能补全') : tr('命令')} selected={activeMenuIndex - menuStart} width={menuWidth}
          border={layout.menuBorder} hint={layout.menuHintRows ? skillMention ? tr('↑↓ 选择   Tab / Enter 补全') : selectedCompletion?.arguments ?? tr('↑↓ 选择   Tab 补全') : null}
          onChoose={choose} />
      </Box>}
      {addons.region('composer',layout.composerWidth)}
      {composer}
      {addons.region('statusBar',layout.composerWidth)}
      {statusBar}
    </Box>}
  </Box>;

  const custom = followChat && !modalOpen && !drawerVisible && !menuItems.length && !addons.pending && addons.custom;

  return <MouseRegions.Provider value={backgroundRegions}>
    <TerminalMotion.Provider value={animated}>
      <Box flexDirection="column" width={layout.columns} height={available.height} paddingLeft={layout.x} paddingRight={layout.columns - layout.width - layout.x}
        overflow="hidden">
        {sideFocused && !sideDocked ? null : custom ? custom({header,sidebar:layout.sidebarWidth > 0 ? sidebar(automatic.sidebarWidth, layout.sidebarWidth,true) : null,
          main, chat:chatPane, composer, statusBar}) : <>
        {addons.region('header',layout.width)}
        {header}
        <Box width={layout.width} height={sidebarHeight} flexShrink={0} overflow="hidden">
          {layout.sidebarWidth > 0 && sidebar(automatic.sidebarWidth, layout.sidebarWidth, true)}
          {!preferenceDialogOpen && <MouseRegions.Provider value={drawerVisible ? null : backgroundRegions}>{main}</MouseRegions.Provider>}
          {drawerVisible && drawerWidth < layout.width && <MouseRegion position="absolute" top={0} left={drawerWidth}
            width={layout.width - drawerWidth} height={drawerHeight} onPress={() => setDrawerOpen(false)} />}
          {drawerVisible && drawerHeight < sidebarHeight && <MouseRegion position="absolute" top={drawerHeight} left={0}
            width={layout.width} height={sidebarHeight - drawerHeight} onPress={() => setDrawerOpen(false)} />}
          {drawerVisible && drawerWidth > 0 && sidebar(drawerColumns, drawerWidth, false)}
          {!approval.open && deleteTarget?.kind === 'session' && <MouseRegions.Provider value={regions}>
            <DeleteDialog title={deleteTarget.title} description={tr('对话和会话记录将永久删除')}
              width={layout.width} height={sidebarHeight}
              onCancel={() => setDeleteTarget(null)} onDelete={confirmDelete} />
          </MouseRegions.Provider>}
          {!approval.open && preferenceDialogOpen && <MouseRegions.Provider value={regions}>
            <Box position="absolute" top={0} left={layout.width - layout.mainWidth} width={layout.mainWidth} height={sidebarHeight}
              overflow="hidden">
              {deleteTarget?.kind === 'interface' && <DeleteDialog title={deleteTarget.title} description={tr('移除此接口及其已保存的密钥')}
                width={layout.mainWidth} height={sidebarHeight} onCancel={() => setDeleteTarget(null)} onDelete={confirmDelete} />}
              {deleteTarget && 'scope' in deleteTarget && <DeleteDialog title={deleteTarget.title}
                verb={deleteTarget.kind === 'mcp' ? tr('删除') : tr('移除')}
                description={deleteTarget.kind === 'mcp' ? tr('移除{0}的服务配置', scopeLabels()[deleteTarget.scope]) : tr('整个{0}将移到回收站，可恢复。', packageFormats()[deleteTarget.kind].label)}
                width={layout.mainWidth} height={sidebarHeight} onCancel={() => setDeleteTarget(null)} onDelete={confirmDelete} />}
              {settingEdit?.kind === 'choice' && <ChoiceDialog edit={settingEdit} width={layout.mainWidth} height={sidebarHeight}
                onSelect={selectChoice} onCancel={() => setSettingEdit(null)} />}
              {settingEdit?.kind === 'text' && <SettingsDialog edit={settingEdit} width={layout.mainWidth} height={sidebarHeight} x={mainX} y={layout.headerRows}
                native={nativeCursor} animated={animated} onSave={saveSetting} onCancel={() => setSettingEdit(null)}
                {...(settingEdit.multiline ? { onNewLine: () => editSetting('', { return: true }) } : {})}
                onLocate={cursor => setSettingEdit(previous => previous?.kind === 'text' ? { ...previous, value: { ...previous.value, cursor } } : previous)} />}
            </Box>
          </MouseRegions.Provider>}
          {!approval.open && questions.open && <MouseRegions.Provider value={regions}>
            <Box position="absolute" top={0} left={layout.width - layout.mainWidth} width={layout.mainWidth} height={sidebarHeight} overflow="hidden">
              {questions.dialog}
            </Box>
          </MouseRegions.Provider>}
          {approval.open && <MouseRegions.Provider value={regions}>
            <Box position="absolute" top={0} left={layout.width - layout.mainWidth} width={layout.mainWidth} height={sidebarHeight} overflow="hidden">
              {approval.dialog}
            </Box>
          </MouseRegions.Provider>}
        </Box>
        </>}
        {btw.isOpen && <Box position="absolute" top={0} left={sideLeft} width={sideWidth} height={available.height} overflow="hidden">
          <BtwSidebar key={session.id} ref={side} btw={btw} session={session} events={conversationEvents} progress={controller.progress.get(session.id)}
            live={live} summary={controller.liveSummary.get(session.id)} width={sideWidth} height={available.height} visible={sideVisible} focused={sideFocused} focus={setSideFocus}
            userName={userName} assistantName={assistantName} language={themeKey} />
        </Box>}
        {addons.visible && !approval.open && !questions.open && <MouseRegions.Provider value={regions}>
          <Box position="absolute" left={layout.x} top={0} width={layout.width} height={available.height} overflow="hidden">{addons.dialog}</Box>
        </MouseRegions.Provider>}
      </Box>
    </TerminalMotion.Provider>
  </MouseRegions.Provider>;
}

export async function launchTerminal(controller: AgentController, onScopeChange?: (scope: StorageScope) => void): Promise<void> {
  const restoreColors = configureTerminalColors(Boolean(process.stdout.isTTY));
  const input = new MouseInputTap(process.stdin);
  const windowTitle = openWindowTitle(controller.store.root);
  let app: ReturnType<typeof render> | undefined;
  try {
    app = render(<TerminalApp controller={controller} onTitleChange={windowTitle.update} {...(onScopeChange ? { onScopeChange } : {})} />, {
      exitOnCtrlC: false, maxFps: 30, incrementalRendering: true, alternateScreen: true, interactive: Boolean(process.stdout.isTTY),
    });
    await app.waitUntilExit();
  } finally {
    try { await controller.close(); }
    finally { app?.unmount(); input.dispose(); windowTitle.restore(); restoreColors(); }
  }
}
