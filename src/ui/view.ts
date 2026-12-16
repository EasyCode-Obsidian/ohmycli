import { addonLines, safeNode } from './addon-lines.js';
import { tr, localized, locale } from '../i18n.js';
import stringWidth from 'string-width';
import { defaultAssistantName, defaultUserName } from '../config.js';
import type { ConversationEvent } from '../store.js';
import type { ToolCall, TurnItem, Usage } from '../types.js';
import { blank, lines, oneLine, piece, prefixedLines, styled, type DisplayLine, type Tone } from './display.js';
import { truncateCells } from './layout.js';
import { appendMessage, messageInnerWidth, messageLines, type MessageDetails } from './messages.js';
import { evidenceNotice, object, parseJson, toolCard, toolEnvelope, toolErrorSummary, toolStatus } from './tool-details.js';

export { lines, number, oneLine, prefixedLines, type DisplayLine, type InlineSpan, type Tone } from './display.js';
export type SessionAction = 'open' | 'archive' | 'restore' | 'delete';
export function sessionActionWidths() {
  const button = 2 + Math.max(...[tr('打开'), tr('归档'), tr('恢复'), tr('删除')].map(label => stringWidth(label)));
  return { button, total: button * 3 + 3 };
}
export { appendMessage, messageLines } from './messages.js';

const toolTitles = localized((): Record<string, string> => ({
  askUserQuestion: locale() === 'zh' ? '询问用户' : 'Ask user', tools_discover: locale() === 'zh' ? '发现工具' : 'Discover tools',
  file_read: tr('读取'), path_stat: tr('检查'), directory_list: tr('列出目录'), file_search: tr('搜索文件'), file_create: tr('创建'),
  file_write: tr('修改'), file_edit: tr('修改'), file_splice: tr('修改'), file_apply_patch: tr('应用补丁'), file_batch_edit: tr('批量修改'),
  file_move: tr('移动'), file_copy: tr('复制'), file_delete: tr('删除'), directory_create: tr('创建目录'), directory_move: tr('移动目录'),
  directory_delete: tr('删除目录'), trash_restore: tr('恢复'), workspace_apply: tr('应用变更'),
  memory_save: tr('记录记忆'), memory_read: tr('读取记忆'), memory_search: tr('检索历史'), memory_retire: tr('更新记忆'), task_update: tr('更新计划'),
  context_checkpoint: tr('整理上下文'), context_release: tr('释放材料'), artifact_read: tr('读取证据'), history_read: tr('回看历史'),
  changes_list: tr('查看改动'), change_read: tr('检查差异'), change_undo: tr('撤销改动'), git_status: tr('检查 Git 状态'), git_diff: tr('检查 Git 差异'),
  command_run: tr('运行'), background_start: tr('后台运行'), background_list: tr('查看后台任务'), background_status: tr('查看任务状态'),
  background_stop: tr('停止后台任务'), tools_enable: tr('启用工具'),
  web_search: tr('联网搜索'), web_open: tr('阅读原文'),
  skill_list: tr('查看 Skill'), skill_read: tr('读取 Skill'), mcp_tools: tr('查看 MCP 工具'), mcp_call: tr('调用 MCP 工具'),
}));

function commandTarget(args: Record<string, unknown>): string {
  if (typeof args.label === 'string' && args.label.trim()) return args.label;
  const executable = typeof args.executable === 'string' ? args.executable.split(/[\\/]/).at(-1) ?? '' : '';
  const argv = Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === 'string') : [];
  const interpreter = /^(?:node(?:js)?|bun|py|python[\d.]*|sh|bash|zsh|pwsh|powershell|cmd)(?:\.exe)?$/i.test(executable);
  const scriptAt = interpreter
    ? argv.findIndex(arg => /^(?:--(?:eval|print)(?=$|=)|-(?:[ep]|[a-z]*c|command|enc(?:odedcommand)?)$|\/[ck]$)/i.test(arg))
    : -1;
  if (scriptAt >= 0) return [executable, ...argv.slice(0, scriptAt), argv[scriptAt]!.split('=', 1)[0], '…'].join(' ');
  return [executable, ...argv.slice(0, 4), ...(argv.length > 4 ? ['…'] : [])].join(' ');
}

export function toolSummary(name: string, input: string | Record<string, unknown>): string {
  const args = typeof input === 'string' ? object(parseJson(input)) ?? {} : input;
  let target = typeof args.path === 'string' ? args.path : '';
  if (typeof args.query === 'string') target = args.query;
  if (name === 'web_open' && typeof args.url === 'string') target = args.url;
  if (name === 'skill_read' && typeof args.name === 'string') target = [args.name, target].filter(Boolean).join(' / ');
  if ((name === 'mcp_tools' || name === 'mcp_call') && typeof args.server === 'string') {
    target = typeof args.tool === 'string' ? `${args.server} / ${args.tool}` : args.server;
  }
  if (name === 'command_run' || name === 'background_start') target = commandTarget(args);
  const title = name === 'web_search' && args.mode === 'research' ? tr('深度调研')
    : Object.hasOwn(toolTitles(), name) ? toolTitles()[name] : name;
  return truncateCells(oneLine(`${title} ${target}`), 72);
}

type ToolReceipt = { callId: string; name: string; ok: boolean; artifactId: string; display?: {owner:string; node:unknown} };
type MessageTool = { key: string; call: ToolCall | undefined; text: string | undefined; receipt: ToolReceipt | undefined };
const internalToolNames = new Set(['task_update', 'memory_save', 'memory_retire', 'context_checkpoint', 'context_release']);

function toolSummaryLines(label: string, status: [string, Tone], width: number, key: string, compact: boolean, reason = ''): DisplayLine[] {
  const [statusText, tone] = status;
  const space = width - stringWidth(statusText) - 2;
  const anchor = { key, offset: 0 };
  if (space < 4) return [styled([piece(truncateCells(label, width), 'info')], anchor),
    styled([piece(truncateCells(statusText, width), tone)], { key, offset: 1 })];

  const hint = space >= 18 ? truncateCells(reason, Math.min(32, Math.floor(space / 2))) : '';
  const note = hint ? ` · ${hint}` : '';
  const action = truncateCells(label, space - stringWidth(note));
  const gap = compact ? '  ' : ' '.repeat(width - stringWidth(action + note + statusText));
  return [styled([piece(action, 'info'), piece(note, 'muted'), piece(gap), piece(statusText, tone)], anchor)];
}

function messageToolLines(tools: MessageTool[], width: number, expanded: boolean, compact: boolean): DisplayLine[] {
  const rows: DisplayLine[] = [];
  const reads: string[] = [];
  let readAnchor = '';
  const flushReads = (): void => {
    if (!reads.length) return;
    const paths = [...new Set(reads)];
    const label = paths.length === 1 ? tr('读取 {0}', paths[0]) : tr('读取 {0} 个文件  {1}{2}', paths.length, paths.slice(0, 2).join(', '), paths.length > 2 ? ' …' : '');
    rows.push(...toolSummaryLines(label, [tr('已完成'), 'success'], width, readAnchor, compact));
    reads.length = 0;
  };
  for (const { key, call, text, receipt } of tools) {
    const parsed = text === undefined ? undefined : parseJson(text);
    const envelope = toolEnvelope(parsed);
    const data = object(envelope?.data);
    const name = call?.name ?? receipt?.name;
    const ok = envelope?.ok ?? receipt?.ok;
    const pending = text === undefined;
    if (!expanded && (ok === true || pending) && name && internalToolNames.has(name)) continue;
    if (!expanded && ok && name === 'file_read') {
      const path = data?.path ?? (call && object(parseJson(call.arguments))?.path);
      if (!reads.length) readAnchor = key;
      reads.push(typeof path === 'string' ? oneLine(path) : tr('文件'));
      continue;
    }
    flushReads();
    const label = name ? toolSummary(name, call?.arguments ?? data ?? {}) : tr('工具结果');
    if (name === 'askUserQuestion' && ok && data) {
      const answers = Object.entries(object(data.answers) ?? {});
      const zh = locale() === 'zh';
      const title = data.status === 'answered' ? zh ? '已回答 ' + answers.length + ' 个问题' : 'Answered ' + answers.length + ' question(s)'
        : data.status === 'cancelled' ? zh ? '已取消提问' : 'Question cancelled'
        : data.status === 'unavailable' ? zh ? '当前无法交互' : 'Interaction unavailable' : zh ? '已跳过提问' : 'Questions skipped';
      rows.push(...toolSummaryLines(title,[expanded ? '▾' : '▸','success'],width,key,compact));
      if (expanded) {
        const questions = object(parseJson(call?.arguments ?? ''))?.questions;
        for (const [id,answer] of answers) {
          const item = Array.isArray(questions) ? questions.find(question => question?.id === id) : null;
          rows.push(...lines(String(item?.question ?? id),width,'muted',key),...lines('  ' + String(answer),width,'accent',key));
        }
      }
      continue;
    }
    const display = receipt?.display && safeNode(receipt.display.node);
    if (display && receipt?.display) {
      rows.push(...lines(receipt.display.owner,width,'muted',key), ...addonLines(display,width,key));
      if (!expanded) continue;
    }
    if (expanded) {
      const value = receipt ? { ...(envelope ?? { ok: receipt.ok, data: parsed ?? text }), artifactId: receipt.artifactId } : parsed ?? text;
      if (rows.length) rows.push(blank);
      rows.push(...toolCard(label, value, width, key, { ...(call ? { args: call.arguments } : {}), pending }));
    } else {
      const status: [string, Tone] = pending ? [tr('等待结果'), 'muted'] : toolStatus(envelope, ok) ?? [tr('已返回'), 'muted'];
      const hint = name === 'web_search' && Array.isArray(data?.sources)
        ? tr('{0} 个来源 · {1} 篇原文', data.sourceCount ?? data.sources.length, data.originCount ?? 0)
        : toolErrorSummary(envelope?.error, data);
      rows.push(...toolSummaryLines(label, status, width, key, compact, hint));
    }
  }
  flushReads();
  return rows;
}

export type TimelineCache = Map<string, {signature: string; text: string; rows: DisplayLine[]}>;

export function timeline(events: ConversationEvent[], width: number, expanded: boolean, roomy = true,
  assistantName = defaultAssistantName, userName = defaultUserName, compact = false, proseWidth = 120, cache?: TimelineCache): DisplayLine[] {
  const result: DisplayLine[] = [];
  const retained = cache && new Set<string>();
  const format = cache && [width, expanded, roomy, compact, proseWidth, locale(), process.env.INK_SCREEN_READER, new Date().toDateString()];
  function append(key: string, role: 'assistant' | 'user', text: string, details: MessageDetails, tools?: MessageTool[]) {
    const signature = cache ? JSON.stringify([format, role, details, tools]) : '';
    const previous = cache?.get(key);
    retained?.add(key);
    if (previous && previous.text === text && previous.signature === signature) {
      appendMessage(result, previous.rows, width, roomy);
      return;
    }
    const activity = tools?.length ? messageToolLines(tools, messageInnerWidth(width), expanded, compact) : [];
    const rows = text || activity.length || role === 'user' ? messageLines(text, width, role, key, { ...details, tools: activity }) : [];
    cache?.set(key, {signature, text, rows});
    appendMessage(result, rows, width, roomy);
  }
  const receipts = new Map<string, ToolReceipt>();
  const pendingCalls = new Map<string, MessageTool>();
  let assistant: { key: string; text: string; details: MessageDetails; tools: MessageTool[] } | undefined;
  const assistantCard = (event: ConversationEvent, text = '', usage?: Usage) => assistant ??= {
    key: `event:${event.id}`, text, details: { timestamp: event.createdAt, assistantName, usage, runDurationMs: event.runDurationMs, turnSpeed: event.turnSpeed, roomy, compact, expanded, proseWidth }, tools: [],
  };
  const flushAssistant = (): void => {
    if (!assistant) return;
    const { key, text, details, tools } = assistant;
    append(key, 'assistant', text, details, tools);
    assistant = undefined;
    pendingCalls.clear();
  };

  for (const event of events) {
    const key = `event:${event.id}`;
    if (event.kind === 'tool_result') {
      const receipt = event.data as ToolReceipt;
      receipts.set(receipt.callId, receipt);
      continue;
    }
    if (event.kind === 'provider_error') {
      flushAssistant();
      result.push(...prefixedLines(tr('响应未完成：{0}', (event.data as { message: string }).message), width, width >= 8 ? '! ' : '', 'error', key));
      continue;
    }
    if (event.kind === 'goal_review') {
      flushAssistant();
      const review = event.data as { completed: boolean; reason: string };
      result.push(...lines(review.completed ? tr('目标验收通过') : tr('验收未通过，继续执行：{0}', review.reason),
        width, review.completed ? 'success' : 'info', key));
      continue;
    }
    if (event.kind === 'checkpoint' && expanded) {
      flushAssistant();
      result.push(...lines(tr('  上下文阶段 {0}', (event.data as { epoch: number }).epoch), width, 'muted'));
    }
    if (event.kind !== 'turn_item') continue;
    const item = event.data as TurnItem;
    if (item.kind === 'user') {
      flushAssistant();
      append(key, 'user', item.text, { timestamp: event.createdAt, userName, estimatedTokens: event.estimatedTokens, roomy, compact, proseWidth });
    } else if (item.kind === 'assistant') {
      if (item.reply.text) flushAssistant();
      if (!item.reply.text && !item.reply.calls.length) continue;
      const card = assistantCard(event, item.reply.text, item.reply.text ? item.reply.usage : undefined);
      for (const call of item.reply.calls) {
        const tool = { key: `${key}:call:${call.id}`, call, text: undefined, receipt: undefined };
        pendingCalls.set(call.id, tool);
        card.tools.push(tool);
      }
    } else if (item.kind === 'tool') {
      const tool = pendingCalls.get(item.callId);
      const receipt = receipts.get(item.callId);
      if (tool) {
        tool.key = key;
        tool.text = item.text;
        tool.receipt = receipt;
        pendingCalls.delete(item.callId);
      } else {
        assistantCard(event).tools.push({ key, call: undefined, text: item.text, receipt });
      }
      receipts.delete(item.callId);
    } else if (expanded) {
      flushAssistant();
      const evidence = item.kind === 'notice' ? evidenceNotice(item.text) : undefined;
      if (evidence) {
        if (result.at(-1)?.text) result.push(blank);
        result.push(...toolCard(evidence.title, evidence.value, width, key));
      } else result.push(...lines(item.text, width, 'warning', key));
    }
  }
  flushAssistant();
  if (cache && retained) for (const key of cache.keys()) if (!retained.has(key)) cache.delete(key);
  return result;
}
