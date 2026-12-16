import { tr, localized, locale } from '../i18n.js';
import { parsePatch } from 'diff';
import { speedLabel } from './speed.js';
import { inferenceLabel } from '../model-modes.js';
import { goalReport } from '../goals.js';
import stringWidth from 'string-width';
import type { ContextBudgetPresentation } from '../budget.js';
import { cacheReadRatio, sessionEfficiency } from '../metrics.js';
import { jobElapsed, type BackgroundTasks } from '../background.js';
import type { CommandStream } from '../command.js';
import type { Store } from '../store.js';
import type { BackgroundJob, ChangeSet, ContextBreakdown, Instruction, Memory, Metrics, QueuedMessage, Session, TaskState, WorkingEntry } from '../types.js';
import type { Panel } from './chrome.js';
import type { CompletionItem } from './commands.js';
import { truncateCells } from './layout.js';
import { elapsedLabel } from './motion.js';
import { blank, framed, lines, number, oneLine, piece, prefixedLines, properties, rowSpans, section, styled, type DisplayLine, type Field, type Tone } from './display.js';
import { archivedToolName, jobStatus, parseJson } from './tool-details.js';
import { sessionActionWidths, toolSummary } from './view.js';

export interface SessionView {
  session: Session; sessions: ReturnType<Store['sessions']>; changes: ChangeSet[]; memories: Memory[]; metrics: Metrics[];
  efficiency: ReturnType<typeof sessionEfficiency>;
}

const sessionStatus = localized((): Record<string, string> => ({ idle: tr('空闲'), running: tr('运行中'), interrupted: tr('已中断'), failed: tr('失败') }));
const changeStatus = localized(() => ({ pending: tr('待应用'), applied: tr('已应用'), undone: tr('已撤销'), failed: tr('失败'), unchanged: tr('无变更') }));
const memoryKind = localized(() => ({ fact: tr('事实'), hypothesis: tr('假设'), decision: tr('决策'), failure: tr('失败记录') }));
const planStatus = localized(() => ({ done: tr('已完成'), doing: tr('进行中'), cancelled: tr('已取消'), todo: tr('待处理') }));
const dateFormat = localized(() => new Intl.DateTimeFormat(locale() === 'zh' ? 'zh-CN' : 'en-US', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));

function columns(left: DisplayLine[], right: DisplayLine[], leftWidth: number, gap = 4): DisplayLine[] {
  return Array.from({ length: Math.max(left.length, right.length) }, (_, index) => {
    const a = left[index] ?? blank;
    const b = right[index];
    if (!b || !b.text) return a;
    return styled([...rowSpans(a), piece(' '.repeat(Math.max(0, leftWidth - stringWidth(a.text)) + gap)), ...rowSpans(b)], a.anchor ?? b.anchor);
  });
}

function statStrip(fields: Field[], width: number, key: string): DisplayLine[] {
  const columnWidth = Math.floor(width / fields.length);
  if (columnWidth < 12) return properties(fields, width, key);
  return [0, 1].map(row => styled(fields.flatMap(([label, value, tone = 'normal'], index) => {
    const text = truncateCells(row === 0 ? label : value, columnWidth - 2);
    const span = piece(text, row === 0 ? 'muted' : tone, row === 1);
    return index === fields.length - 1 ? [span] : [span, piece(' '.repeat(columnWidth - stringWidth(text)))];
  }), { key, offset: row }));
}

function stamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFormat().format(date);
}

function record(id: string, title: string, status: string, tone: Tone, description: string, index: number, selection: number, width: number): DisplayLine[] {
  const selected = index === selection;
  const key = 'item:' + id;
  const prefix = width >= 8 ? (selected ? '▏ ' : '  ') + (index + 1) + '  ' : '';
  const badgeWidth = width >= 32 ? stringWidth(status) + 2 : 0;
  const titleWidth = width - badgeWidth;
  const titleRows = prefixedLines(title || tr('未命名'), titleWidth, prefix, 'normal', key + ':title');
  const styledTitle = titleRows.map((row, position) => {
    const spans = position === 0 ? [piece(prefix, 'accent', selected), piece(row.text.slice(prefix.length), 'normal', true)]
      : [piece(row.text)];
    if (position === 0 && badgeWidth) spans.push(piece(' '.repeat(width - stringWidth(row.text) - stringWidth(status))), piece(status, tone));
    return { ...styled(spans, row.anchor), item: index, selected };
  });
  const metadata = [badgeWidth ? '' : status, description].filter(Boolean).join('  ');
  return [...styledTitle, ...prefixedLines(metadata, width, width >= 8 ? '    ' : '', 'muted', key + ':info')
    .map(row => ({ ...row, item: index })), blank];
}

function sessionLines({ session, sessions }: SessionView, width: number, rows: number, selection: number): DisplayLine[] {
  if (!sessions.length) return lines(tr('暂无会话'), width, 'muted', 'sessions:empty');
  const framed = width >= 26 && rows >= 5;
  const inner = width - (framed ? 4 : 0);
  const actionsWidth = sessionActionWidths().total;
  const sideBySide = inner >= actionsWidth + 27;
  const digits = String(sessions.length).length;

  return sessions.flatMap((item, index) => {
    const current = item.id === session.id;
    const selected = index === selection;
    const running = item.status === 'running';
    const status = item.archived ? tr('已归档')
      : item.status === 'idle' ? current ? tr('当前会话') : '' : sessionStatus()[item.status] ?? oneLine(item.status);
    const statusTone: Tone = item.archived ? 'muted' : running ? 'info'
      : item.status === 'interrupted' ? 'warning' : item.status === 'failed' ? 'error' : 'accent';
    const key = `session:${item.id}`;
    const marker = inner >= 6 ? (selected ? '▏ ' : '  ') : '';
    const ordinal = inner >= 18 ? String(index + 1).padStart(digits) + '  ' : '';
    const indent = stringWidth(marker) + ordinal.length;
    const maxTitle = inner - indent;
    const name = oneLine(item.title) || tr('未命名');
    const statusText = status && stringWidth(name) + stringWidth(status) + 2 <= maxTitle ? '  ' + status : '';
    const title = truncateCells(name, maxTitle - stringWidth(statusText));
    const infoSpace = maxTitle - (sideBySide ? actionsWidth : 0);
    const statusBelow = statusText ? '' : truncateCells(status, infoSpace);
    const infoWidth = infoSpace - (statusBelow ? stringWidth(statusBelow) + 2 : 0);
    const info = stamp(item.updatedAt);
    const actions = { id: item.id, archived: item.archived, running };
    const body: DisplayLine[] = [
      { ...styled([piece(marker, 'accent'), piece(ordinal, 'muted'), piece(title, 'normal', true),
        ...(statusText ? [piece(statusText, statusTone)] : [])], { key, offset: framed ? 1 : 0 }), item: index, selected },
      { ...styled([piece(' '.repeat(indent)), ...(statusBelow ? [piece(statusBelow, statusTone), piece('  ')] : []),
        piece(truncateCells(info, infoWidth), 'muted')], { key, offset: 2 }), item: index, ...(sideBySide ? { sessionActions: actions } : {}) },
    ];
    if (!sideBySide) body.push({ ...blank, anchor: { key, offset: 3 }, item: index, sessionActions: actions });
    if (!framed) return body;

    const top: DisplayLine = { ...blank, item: index, anchor: { key, offset: 0 }, sessionFrame: { part: 'top', current } };
    const bottom: DisplayLine = { ...blank, item: index, anchor: { key, offset: 4 }, sessionFrame: { part: 'bottom', current } };
    return [...(index ? [blank] : []), top,
      ...body.map(row => ({ ...row, sessionFrame: { part: 'body' as const, current } })), bottom];
  });
}

function planLines(data: SessionView, width: number, rows: number, budget: ContextBudgetPresentation): DisplayLine[] {
  const { session, memories } = data;
  const { state } = session;
  const split = width >= 88;
  const spacious = split && rows >= 14;
  const compact = rows < 8;
  const sideWidth = split ? 28 : width;
  const planWidth = split ? width - sideWidth - 4 : width;
  const phase = state.phase === 'start' ? tr('开始') : oneLine(state.phase || '') || tr('待开始');
  const relevant = state.plan.filter(item => item.status !== 'cancelled');
  const done = relevant.filter(item => item.status === 'done').length;
  const stateMark = { done: '✓', doing: '◆', cancelled: '–', todo: '○' };
  const stateTone = { done: 'success', doing: 'info', cancelled: 'muted', todo: 'secondary' } as const;
  const focus = (inner: number) => lines(state.focus || tr('暂无目标。'), inner, state.focus ? 'normal' : 'muted', 'plan:focus')
    .map(row => ({ ...row, bold: Boolean(state.focus) }));
  const objective = compact
    ? [section(tr('当前目标'), planWidth, 'plan:goal', phase), ...focus(planWidth)]
    : framed(tr('当前目标'), planWidth, 'plan:goal', inner => [
      ...(spacious ? [blank] : []), ...focus(inner), ...(spacious ? [blank] : []),
      ...properties([[tr('当前阶段'), phase, 'accent']], inner, 'plan:phase'),
    ]);
  const stepRows = state.plan.flatMap(item => {
    const label = planStatus()[item.status];
    const prefix = planWidth >= 5 ? stateMark[item.status] + ' ' : '';
    const separateStatus = planWidth >= 32;
    const labelWidth = separateStatus ? stringWidth(label) : 0;
    const text = !separateStatus && prefix ? item.text + '  ' + label : item.text;
    return prefixedLines(text, planWidth - (separateStatus ? labelWidth + 3 : 0), prefix, 'normal', 'plan:' + item.id)
      .map((row, index) => {
        const spans = index === 0 ? [piece(prefix, stateTone[item.status], true), piece(row.text.slice(prefix.length), 'normal', item.status === 'doing')]
          : [piece(row.text)];
        if (index === 0 && separateStatus) spans.push(piece(' '.repeat(Math.max(2, planWidth - stringWidth(row.text) - labelWidth))), piece(label, stateTone[item.status]));
        return styled(spans, row.anchor);
      });
  });
  const progress = relevant.length ? tr('{0}/{1} 已完成', done, relevant.length) : '';
  const meterWidth = Math.min(24, planWidth);
  const filled = relevant.length ? Math.round(meterWidth * done / relevant.length) : 0;
  const plan = [...objective, ...(compact ? [] : [blank]), section(tr('执行步骤'), planWidth, 'plan:steps', progress),
    ...(!compact && progress && planWidth >= 22 ? [styled([piece('━'.repeat(filled), 'success'), piece('─'.repeat(meterWidth - filled), 'outline')])] : []),
    ...(spacious && progress ? [blank] : []),
    ...(stepRows.length ? stepRows : lines(tr('当前任务暂无执行步骤。'), planWidth, 'muted', 'plan:empty')),
    ...(state.openQuestions.length ? [blank, section(tr('待确认'), planWidth, 'plan:questions'),
      ...state.openQuestions.flatMap((question, index) => prefixedLines(question, planWidth, '? ', 'warning', 'plan:question:' + index))] : []),
  ];
  const details = [section(tr('会话状态'), sideWidth, 'plan:session'),
    ...properties([[tr('有效指令'), String(session.instructions.filter(item => item.active).length)],
      [tr('固定记忆'), String(memories.filter(item => item.active && item.pinned).length)],
      [tr('上下文阶段'), String(session.frame.epoch)]], sideWidth, 'plan:state'),
    blank, section(tr('上下文预算'), sideWidth, 'plan:budget'),
    ...properties([[tr('工作目标'), number(budget.budget.targetTokens)], [tr('输入上限'), number(budget.budget.effectiveMaxTokens)]], sideWidth, 'plan:limits'),
  ];
  return split ? columns(plan, details, planWidth) : [...plan, blank, ...details];
}

function breakdownRows(breakdown: ContextBreakdown, width: number): DisplayLine[] {
  const categories = [
    [tr('系统指令'), breakdown.system, 'secondary'], [tr('工具描述'), breakdown.tools, 'accent'], [tr('必要材料'), breakdown.required, 'input'],
    [tr('工作材料'), breakdown.working, 'info'], [tr('对话历史'), breakdown.history, 'output'],
  ] as const;
  const heading = section(tr('最近请求的输入构成'), width, 'usage:breakdown', number(breakdown.total) + ' token');
  const labelWidth = Math.max(12, ...categories.map(([label]) => stringWidth(label) + 2));
  const valueWidth = 10;
  const barWidth = Math.min(48, width - labelWidth - valueWidth);
  if (barWidth < 12) return [heading, ...properties(categories.map(([label, value, tone]) => [label, number(value), tone]), width, 'usage:input')];
  return [heading, ...categories.map(([label, value, tone], index) => {
    const filled = breakdown.total > 0 ? Math.min(barWidth, Math.round(barWidth * value / breakdown.total)) : 0;
    return styled([
      piece(label + ' '.repeat(labelWidth - stringWidth(label)), 'muted'),
      piece('━'.repeat(filled), tone), piece('─'.repeat(barWidth - filled), 'outline'),
      piece(number(value).padStart(valueWidth), tone),
    ], { key: `usage:input:${index}`, offset: 0 });
  })];
}

function requestFields(metric: Metrics): Field[] {
  const ratio = cacheReadRatio(metric);
  const fields: Field[] = [[tr('输入缓存比例'), ratio === null ? tr('未返回') : `${(ratio * 100).toFixed(1)}%`, ratio ? 'success' : 'muted']];
  if (metric.inference) fields.push([tr('请求模式'), inferenceLabel(metric.inference)]);
  const trace = metric.cache;
  if (trace) {
    const changes = [trace.toolsChanged && tr('工具变化'), trace.systemChanged && tr('指令变化'), trace.snapshotChanged && tr('快照变化')].filter(Boolean);
    fields.push([tr('请求前缀'), !trace.compared ? tr('无对照') : trace.appendOnly ? tr('仅追加') : changes.join(tr('、')) || tr('历史重写')]);
    if (trace.compared) fields.push([tr('可复用估算'), `${number(trace.reusableInputTokensEstimate)} token`]);
  }
  if (metric.cacheHints?.breakpoints === 'unsupported') fields.push([tr('显式缓存边界'), tr('接口未接受'), 'warning']);
  if (metric.cacheHints?.ttl) fields.push([tr('缓存策略'), tr('显式 · {0}', metric.cacheHints.ttl)]);
  if (metric.cacheWriteBreakdown) fields.push([tr('写入明细'), `5m ${number(metric.cacheWriteBreakdown['5m'])} · 1h ${number(metric.cacheWriteBreakdown['1h'])}`]);
  return fields;
}

function usageLines({ metrics, efficiency }: Pick<SessionView, 'metrics' | 'efficiency'>, width: number): DisplayLine[] {
  const split = width >= 70;
  const leftWidth = split ? Math.floor((width - 4) / 2) : width;
  const rightWidth = split ? width - leftWidth - 4 : width;
  const token = (value: number | null) => value === null ? '—' : number(value);
  const total = efficiency.inputTokens === null ? null : efficiency.inputTokens + (efficiency.outputTokens ?? 0);
  const usage = framed(total !== null && !efficiency.usageComplete ? tr('累计用量（部分）') : tr('累计用量'), width, 'usage:total', inner => statStrip([
    [tr('总计'), token(total), 'accent'], [tr('实际输入'), token(efficiency.inputTokens), 'input'], [tr('实际输出'), token(efficiency.outputTokens), 'output'],
    [tr('缓存读取'), token(efficiency.cachedTokens), 'success'],
  ], inner, 'usage:tokens'));
  const coverage = efficiency.requests ? tr('{0}/{1} 次', efficiency.reportedRequests, efficiency.requests) : '—';
  const percent = efficiency.cacheReadRatio === null ? '—' : `${(efficiency.cacheReadRatio * 100).toFixed(1)}%`;
  const priced = metrics.filter(metric => metric.estimatedCost != null);
  const cost = priced.length ? '$' + priced.reduce((sum, metric) => sum + metric.estimatedCost!, 0).toFixed(4)
    + (priced.length < metrics.length ? tr('（部分）') : '') : '—';
  const requests = [section(tr('请求统计'), leftWidth, 'usage:requests'), ...properties([
    [tr('模型调用'), String(efficiency.requests)], [tr('用量已返回'), coverage], [tr('输入缓存比例'), percent],
    [tr('缓存已返回'), tr('{0}/{1} 次', efficiency.cacheReportedRequests, efficiency.requests)], [tr('普通输入'), token(efficiency.ordinaryInputTokens)],
    [tr('缓存写入'), efficiency.cacheWriteTokens === null ? tr('未返回') : token(efficiency.cacheWriteTokens) + (efficiency.cacheWriteReportedRequests < efficiency.requests ? tr('（部分）') : '')], [tr('估算费用'), cost],
  ], leftWidth, 'usage:session')];
  const last = metrics.findLast(metric => !metric.purpose);
  const latest = [section(tr('最近对话请求'), rightWidth, 'usage:latest'), ...(last
    ? properties([[tr('完成耗时'), (last.durationMs / 1000).toFixed(2) + 's'],
      [tr('首个输出'), last.firstTokenMs === null ? '—' : (last.firstTokenMs / 1000).toFixed(2) + 's'],
      ...requestFields(last), [tr('上下文估算'), number(last.estimatedInputTokens)], [tr('完整历史估算'), number(last.fullHistoryEstimate)],
    ], rightWidth, 'usage:latest:details')
    : lines(tr('暂无请求记录。'), rightWidth, 'muted', 'usage:empty'))];
  const speed = efficiency.turns.length ? [blank, ...properties([
    [tr('最近一轮'), speedLabel(efficiency.turns.at(-1)!), 'accent'],
    [tr('会话平均'), speedLabel({ ttfsMs: efficiency.meanTtfsMs, tps: efficiency.meanTps })],
  ], width, 'usage:speed')] : [];
  return [...usage, ...speed, blank, ...(split ? columns(requests, latest, leftWidth) : [...requests, blank, ...latest]),
    ...(last?.contextBreakdown ? [blank, ...breakdownRows(last.contextBreakdown, width)] : []), ...runLines(efficiency.latestRun, width)];
}

function runLines(run: ReturnType<typeof sessionEfficiency>['latestRun'], width: number): DisplayLine[] {
  const token = (value: number | null) => value === null ? '—' : number(value);
  const trace = run?.assembly;
  const modes = { classic: tr('原版'), direct: tr('直接'), focused: tr('按符号'), 'on-demand': tr('按需补读'), survey: tr('分区审阅'), dialogue: tr('对话与创作'), document: tr('文档'), table: tr('表格') };
  const phases = { inspect: tr('定位'), edit: tr('修改'), verify: tr('验证'), report: tr('复核') };
  const assembly: Field[] = [];
  if (trace) {
    const mode = modes[trace.strategy];
    assembly.push([tr('上下文组装'), trace.strategy === 'dialogue' ? mode : `${mode} · ${phases[trace.phase]}`]);
    if (trace.decisions?.length) {
      const labels = { direct: tr('全文'), focused: tr('提取'), reuse: tr('复用'), onDemand: tr('按需读') };
      const decisions = trace.decisions.map(row => `${labels[row.choice]} ~${number(row[row.choice]!)}`);
      assembly.push([tr('材料增量估算'), decisions.join(' · ')]);
    }
    if (trace.strategy !== 'dialogue') {
      const scope = trace.indexed ? tr('{0} 个模块', trace.indexed) : tr('{0} 份文件', trace.files);
      assembly.push([trace.indexed ? tr('静态匹配') : tr('预读材料'), scope + (trace.partial ? tr(' · 范围不完整') : '')]);
    }
    assembly.push([tr('证据状态'), tr('引用 {0} · 归档 {1} · 失效 {2}', trace.references, trace.archived, trace.stale)]);
  }
  return run ? [blank, section(tr('最近一轮合计（不含拟题）'), width, 'usage:run'), ...properties([
    [tr('模型请求'), tr('{0} 次 · 工具请求 {1}', run.requests, token(run.requestedTools))],
    [tr('输入 / 输出'), `${token(run.inputTokens)} / ${token(run.outputTokens)}`],
    [tr('合计 Token'), token(run.totalTokens), 'accent'], [tr('缓存读取'), token(run.cachedTokens), 'success'],
    [tr('缓存写入'), token(run.cacheWriteTokens)], [tr('未缓存输入'), token(run.uncachedInputTokens)], [tr('本地输入估算'), token(run.estimatedInputTokens)],
    [tr('估算费用'), run.estimatedCost === null ? '—' : '$' + run.estimatedCost.toFixed(4)], ...assembly,
  ], width, 'usage:run:details')] : [];
}

export function panelLines(panel: Exclude<Panel, 'chat' | 'running' | 'settings' | 'interfaces'>, data: SessionView, width: number, rows: number, selection: number, budget: ContextBudgetPresentation, commands: CompletionItem[] = []): DisplayLine[] {
  const { changes, memories } = data;
  switch (panel) {
    case 'sessions': return sessionLines(data, width, rows, selection);
    case 'changes': return changes.length ? [section(tr('变更记录'), width, 'changes:list', tr('{0} 条', changes.length)),
      ...changes.flatMap((change, index) => record(change.id, change.files.map(file => file.path).join(tr('、')) || toolSummary(change.operation, '{}'),
        changeStatus()[change.status], change.status === 'applied' ? 'success' : change.status === 'pending' ? 'warning' : change.status === 'failed' ? 'error' : 'muted',
        [toolSummary(change.operation, '{}'), stamp(change.createdAt), change.id].join('  '), index, selection, width))]
      : [section(tr('变更记录'), width, 'changes:list'), ...lines(tr('当前会话没有文件变更。'), width, 'muted', 'changes:empty')];
    case 'tasks': return [
      ...(data.session.goal ? [section(tr('目标状态'), width, 'goal'), ...lines(goalReport(data.session), width, 'normal', 'goal:report'), blank] : []),
      ...planLines(data, width, rows, budget),
    ];
    case 'memory': return [section(tr('会话记忆'), width, 'memory:list', tr('{0} 条可用', memories.filter(memory => memory.active && !memory.stale).length)),
      ...(memories.length ? memories.flatMap(memory => {
        const state = memory.stale ? tr('已失效') : !memory.active ? tr('已替代') : memory.pinned ? tr('已固定') : '';
        return [
          styled([piece(truncateCells([memoryKind()[memory.kind], state].filter(Boolean).join('  '), width),
            memory.stale ? 'warning' : !memory.active ? 'muted' : memory.pinned ? 'accent' : 'info', true)], { key: 'memory:' + memory.id + ':title', offset: 0 }),
          ...lines(memory.text, Math.min(width, 96), 'normal', 'memory:' + memory.id),
          ...lines(memory.id, width, 'muted', 'memory:' + memory.id + ':id'), blank,
        ];
      }) : lines(tr('当前会话没有记忆。可用 /history 关键词 查找历史原文。'), width, 'muted', 'memory:empty'))];
    case 'metrics': return usageLines(data, width);
    case 'help': return helpLines(width, commands);
  }
}

export const jobStreamLabels = localized((): Record<CommandStream, string> => ({ stdout: tr('标准输出'), stderr: tr('标准错误') }));

export function backgroundLines(jobs: BackgroundJob[], running: number, sessions: SessionView['sessions'], width: number,
  selection: number, now: number): DisplayLine[] {
  if (!jobs.length) return lines(tr('暂无后台任务。可以让助手将耗时命令放到后台。'), width, 'muted', 'jobs:empty');
  const titles = new Map(sessions.map(session => [session.id, oneLine(session.title)]));
  return jobs.flatMap((job, index) => {
    const [label, tone] = jobStatus()[job.status];
    const duration = elapsedLabel(jobElapsed(job, now));
    const title = titles.get(job.sessionId) || job.sessionId;
    const subtitle = [duration, title, job.exitCode === null ? '' : tr('退出 {0}', job.exitCode)].filter(Boolean).join('  ·  ');
    const heading = index === 0 && running ? [section(tr('后台任务'), width, 'jobs:active', tr('{0} 项', running))]
      : index === running ? [section(tr('最近结束'), width, 'jobs:recent')] : [];
    return [...heading, ...record(job.id, oneLine(job.label), label, tone, subtitle, index, selection, width)];
  });
}

export function backgroundDetailLines(job: BackgroundJob, background: BackgroundTasks, sessionTitle: string,
  width: number, now: number, logRows = 8): DisplayLine[] {
  const [status, tone] = jobStatus()[job.status];
  const info: Field[] = [[tr('状态'), status, tone], [tr('耗时 / 上限'), `${elapsedLabel(jobElapsed(job, now))} / ${elapsedLabel(job.timeoutMs)}`],
    [tr('来源会话'), sessionTitle], [tr('工作目录'), job.cwd], [tr('任务 ID'), job.id]];
  if (job.exitCode !== null) info.splice(2, 0, [tr('退出码'), String(job.exitCode), job.exitCode === 0 ? 'success' : 'error']);
  if (job.signal) info.splice(2, 0, [tr('退出信号'), job.signal, 'warning']);
  const result = properties(info, width, job.id);
  if (job.error) result.push(blank, ...lines(job.error, width, 'error', `${job.id}:error`));
  let hasOutput = false;
  for (const stream of ['stdout', 'stderr'] as const) {
    const log = background.output(job, stream, 1800);
    if (!log.text) continue;
    hasOutput = true;
    const rows = lines(log.text.trimEnd(), width, stream === 'stderr' ? 'warning' : 'normal', `${job.id}:${stream}:text`);
    result.push(blank, section(jobStreamLabels()[stream], width, `${job.id}:${stream}`, log.truncated || rows.length > logRows ? tr('末尾预览') : ''), ...rows.slice(-logRows));
  }
  if (!hasOutput) result.push(blank, ...lines(tr('暂无输出'), width, 'muted', `${job.id}:output`));
  result.push(blank, section(tr('命令'), width, `${job.id}:command`), ...lines(job.command, width, 'muted', `${job.id}:args`));
  return result;
}

export function requestLines(metrics: Metrics[], width: number): DisplayLine[] {
  if (!metrics.length) return lines(tr('暂无请求记录。'), width, 'muted', 'requests:empty');
  const ms = (value: number | null) => value === null ? '—' : Math.round(value) + ' ms';
  const requests = metrics.flatMap((metric, index) => {
    const key = `request:${index}`;
    return [section(`${index + 1}  ${metric.purpose === 'title' ? tr('生成标题') : metric.purpose === 'btw' ? tr('BTW 侧聊') : metric.purpose === 'review' ? tr('目标验收') : tr('对话请求')}`, width, key, tr('阶段 {0}', metric.epoch)),
      ...properties([
        [tr('实际输入'), metric.reported ? number(metric.inputTokens) + (metric.inputTokensComplete === false ? tr('（部分）') : '') : tr('未返回')],
        [tr('实际输出'), metric.reported ? number(metric.outputTokens) : tr('未返回')],
        [tr('缓存读取'), metric.reported && metric.cacheReadReported !== false ? number(metric.cachedTokens) : tr('未返回')],
        [tr('缓存写入'), metric.reported && metric.cacheWriteReported !== false && metric.cacheWriteTokens != null ? number(metric.cacheWriteTokens) : tr('未返回')], [tr('估算输入'), number(metric.estimatedInputTokens)],
        ...requestFields(metric),
        [tr('模型耗时'), ms(metric.durationMs)], [tr('首个输出'), ms(metric.firstTokenMs)], [tr('上下文准备'), ms(metric.preparationMs ?? null)],
        ...(metric.turnSpeed ? [[tr('本轮速度'), speedLabel(metric.turnSpeed)] as Field] : []),
      ], width, key + ':usage'), blank];
  });
  return [...requests, ...runLines(sessionEfficiency(metrics).latestRun, width)];
}

export function efficiencyLines(data: Pick<SessionView, 'metrics' | 'efficiency'>, width: number): DisplayLine[] {
  const { efficiency } = data;
  const time = (ms: number | null) => ms === null ? '—' : (ms / 1000).toFixed(2) + 's';
  const window = (label: string, stage: 'early' | 'late', inner: number): DisplayLine[] => {
    const value = efficiency[stage];
    const key = `stats:${stage}`;
    return [section(label, inner, key, tr('{0} 次', value.requests)), ...(value.requests ? properties([
      [tr('单次平均输入'), value.meanInputTokens === null ? '—' : number(value.meanInputTokens)],
      [tr('平均首个输出'), time(value.meanFirstTokenMs)], [tr('平均模型耗时'), time(value.meanModelMs)],
    ], inner, key + ':values') : lines(tr('对话请求不足。'), inner, 'muted', key + ':empty'))];
  };
  const split = width >= 66;
  const half = split ? Math.floor((width - 4) / 2) : width;
  const early = window(tr('前期对话'), 'early', half);
  const late = window(tr('后期对话'), 'late', split ? width - half - 4 : width);
  return [
    ...usageLines(data, width), blank, section(tr('累计耗时'), width, 'stats:duration'),
    ...properties([[tr('模型请求'), time(efficiency.modelMs)], [tr('上下文准备'), time(efficiency.preparationMs)]], width, 'stats:timing'),
    blank, section(tr('对话输入估算'), width, 'stats:estimate'),
    ...properties([[tr('当前上下文'), number(efficiency.estimatedInputTokens)], [tr('携带完整历史'), number(efficiency.estimatedFullHistoryTokens)],
      [tr('估算节省'), efficiency.estimatedInputReductionPercent === null ? '—' : `${efficiency.estimatedInputReductionPercent}%`, 'accent']], width, 'stats:tokens'),
    blank, ...(split ? columns(early, late, half) : [...early, blank, ...late]),
    ...(efficiency.turns.length ? [blank, section(tr('逐轮速度 · 首字与输出'), width, 'stats:speed'),
      ...properties(efficiency.turns.map((turn, index): Field => ['#' + (index + 1), speedLabel(turn)]).reverse(), width, 'stats:turns')] : []),
  ];
}

export function budgetLines({ budget }: ContextBudgetPresentation, runLimit: number | null, width: number): DisplayLine[] {
  const token = (value: number | null) => value === null ? '—' : value.toLocaleString('en-US');
  const reason: Record<string, string> = { fixed: tr('固定预算'), at_limit: tr('达到输入上限'), phase_shrink: tr('阶段切换后缩小'),
    working_demand_grew: tr('工作材料增加'), within_working_target: tr('当前需求在工作目标内') };
  return [
    ...framed(tr('当前输入预算'), width, 'budget:summary', inner => statStrip([
      [tr('预算方式'), budget.mode === 'adaptive' ? tr('自适应') : tr('固定')], [tr('工作目标'), token(budget.targetTokens), 'accent'],
      [tr('生效上限'), token(budget.effectiveMaxTokens)],
    ], inner, 'budget:target')),
    blank, section(tr('窗口与上限'), width, 'budget:limits'),
    ...properties([
      [tr('预算范围'), `${token(budget.minTokens)} – ${token(budget.effectiveMaxTokens)}`], [tr('模型窗口'), token(budget.modelWindowTokens)],
      [tr('窗口来源'), { configured: tr('手动配置'), default: tr('统一默认值'), reference: tr('模型参考值'), unknown: tr('未知') }[budget.modelWindowSource]],
      [tr('输出与安全预留'), token(budget.reservedTokens)], [tr('任务累计输入上限'), runLimit === null ? tr('不限') : token(runLimit)],
    ], width, 'budget:limit'),
    blank, section(tr('工作材料'), width, 'budget:working'), ...properties([
      [tr('当前需求'), token(budget.demandTokens)], [tr('工作材料预算'), token(budget.workingSetTokens)],
      [tr('压缩阈值'), budget.autoCompact ? token(budget.softLimitTokens) : tr('自动压缩已关闭')], [tr('调整原因'), reason[budget.reason] ?? budget.reason],
    ], width, 'budget:demand'),
  ];
}

function detailEntry(title: string, text: string, metadata: string, width: number, key: string, tone: Tone = 'accent'): DisplayLine[] {
  const indent = width >= 10 ? '  ' : '';
  return [
    ...lines(title, width, tone, key).map(row => ({ ...row, bold: true })),
    ...(text ? prefixedLines(text, width, indent, 'normal', key + ':text') : []),
    ...(metadata ? prefixedLines(metadata, width, indent, 'muted', key + ':meta') : []), blank,
  ];
}

export function instructionLines(items: Instruction[], width: number): DisplayLine[] {
  if (!items.length) return lines(tr('当前会话暂无用户指令。'), width, 'muted', 'instructions:empty');
  return items.flatMap((item, index) => detailEntry(`${index + 1}  ${item.active ? tr('生效中') : tr('已替换')}`, item.text,
    tr('指令 ID  {0}{1}', item.id, item.replaces ? tr('  替换 {0}', item.replaces) : ''), width, `instructions:${item.id}`, item.active ? 'accent' : 'muted'));
}

export function queueLines(items: QueuedMessage[], width: number): DisplayLine[] {
  if (!items.length) return lines(tr('暂无待处理消息。'), width, 'muted', 'queue:empty');
  return items.flatMap((item, index) => detailEntry(tr('{0}  待处理', index + 1), item.text, stamp(item.createdAt), width, `queue:${item.id}`));
}

export function searchLines(matches: ReturnType<Store['search']>, query: string, width: number): DisplayLine[] {
  const labels: Record<string, string> = { turn_item: tr('对话记录'), tool_result: tr('工具结果'), task_state: tr('任务状态'),
    provider_error: tr('模型请求错误'), checkpoint: tr('上下文阶段'), preloaded_search: tr('自动搜索文件') };
  return [
    section(tr('{0} 条匹配', matches.length), width, 'search:count'), ...lines(query, width, 'muted', 'search:query'), blank,
    ...matches.flatMap((match, index) => {
      const tool = match.type === 'artifact' ? archivedToolName(match.label) : undefined;
      const kind = match.type === 'artifact' ? tr('证据') : match.type === 'memory' ? tr('记忆') : tr('记录');
      const title = tool ? tr('证据  {0}', toolSummary(tool, '{}')) : labels[match.label] ?? `${kind}  ${match.label}`;
      const reference = match.type === 'artifact' ? `/artifact ${match.id}` : `${kind} ID  ${match.id}`;
      return detailEntry(`${index + 1}  ${title}`, match.excerpt, reference, width, `search:${match.type}:${match.id}`);
    }),
  ];
}

interface SnapshotIndex {
  activeUserDirectives?: Array<{ id?: string; text: string }>;
  workingIndex?: Pick<WorkingEntry, 'id' | 'artifactId' | 'label' | 'stale'>[];
  memoryIndex?: (Pick<Memory, 'id' | 'kind' | 'stale'> & { excerpt: string })[];
  pinnedMemories?: Pick<Memory, 'id' | 'kind' | 'stale' | 'text'>[];
}

export function taskStateLines(state: TaskState, width: number, key = 'task'): DisplayLine[] {
  return [section(tr('当前任务'), width, key, state.phase === 'start' ? tr('开始') : oneLine(state.phase)),
    ...lines(state.focus || tr('暂无任务目标。'), width, state.focus ? 'normal' : 'muted', key + ':focus'),
    ...state.plan.flatMap(item => lines(`${planStatus()[item.status]}  ${item.text}`, width, 'normal', `${key}:plan:${item.id}`)),
    ...(state.handoff ? [blank, section(tr('交接说明'), width, key + ':handoff'), ...lines(state.handoff, width, 'normal', key + ':handoff:text')] : []),
    ...(state.openQuestions.length ? [blank, section(tr('待确认'), width, key + ':questions'),
      ...state.openQuestions.flatMap((text, index) => lines(text, width, 'warning', `${key}:question:${index}`))] : []),
  ];
}

export function contextLines(session: Session, budget: ContextBudgetPresentation, latest: ContextBreakdown | undefined, width: number): DisplayLine[] {
  const snapshot = parseJson(session.frame.snapshot) as SnapshotIndex | undefined;
  const active = session.instructions.filter(item => item.active);
  const directives = Array.isArray(snapshot?.activeUserDirectives)
    ? snapshot.activeUserDirectives.filter(item => typeof item?.text === 'string') : active;
  const working = snapshot?.workingIndex ?? [];
  const memories = [...(snapshot?.pinnedMemories ?? []).map(memory => ({ ...memory, excerpt: memory.text, pinned: true })),
    ...(snapshot?.memoryIndex ?? []).map(memory => ({ ...memory, pinned: false }))];
  const inputLabel = budget.inputSource === 'previous' ? tr('上次输入') : tr('本阶段输入');
  const input = budget.inputTokens === null ? '—' : (budget.estimated ? tr('约 ') : '') + number(budget.inputTokens);
  const excerpt = (text: string) => text.length > 240 ? text.slice(0, 240).replace(/[\uD800-\uDBFF]$/, '') + '…' : text;
  return [
    ...framed(tr('工作上下文'), width, 'context:summary', inner => statStrip([
      [inputLabel, input, 'accent'], [tr('工作目标'), number(budget.budget.targetTokens)], [tr('输入上限'), number(budget.budget.effectiveMaxTokens)],
    ], inner, 'context:budget')),
    blank, ...properties([[tr('上下文阶段'), String(session.frame.epoch)], [tr('提示词版本'), session.promptVersion || '—']], width, 'context:session'),
    ...(latest ? [blank, ...breakdownRows(latest, width)] : []),
    blank, ...taskStateLines(session.state, width, 'context:task'),
    ...(directives.length ? [blank, section(tr('当前指令'), width, 'context:directives', tr('{0} 条', directives.length)),
      ...directives.flatMap((item, index) => {
        const original = active[index];
        const id = (typeof item.id === 'string' && item.id) || (original?.text === item.text && original.id) || `#${index + 1}`;
        return detailEntry(id, excerpt(item.text), '', width, `context:directive:${id}`);
      })] : []),
    ...(working.length ? [blank, section(tr('工作材料索引'), width, 'context:working', tr('{0} 条', working.length)),
      ...working.flatMap(item => detailEntry(item.label, '', `/artifact ${item.artifactId}${item.stale ? tr('  已失效') : ''}`,
        width, `context:working:${item.id}`, item.stale ? 'warning' : 'accent'))] : []),
    ...(memories.length ? [blank, section(tr('记忆索引'), width, 'context:memories', tr('{0} 条', memories.length)),
      ...memories.flatMap(item => detailEntry(`${memoryKind()[item.kind]}${item.pinned ? tr('  已固定') : ''}${item.stale ? tr('  已失效') : ''}`,
        excerpt(item.excerpt), item.id, width, `context:memory:${item.id}`, item.stale ? 'warning' : 'accent'))] : []),
  ];
}

export function diffLines(text: string): (width: number) => DisplayLine[] {
  const patch = parsePatch(text);
  let added = 0;
  let removed = 0;
  for (const file of patch) for (const hunk of file.hunks) for (const line of hunk.lines) {
    if (line.startsWith('+')) added++;
    if (line.startsWith('-')) removed++;
  }
  let inHunk = false;
  const source = text.split('\n').flatMap((line, index) => {
    if (/^={67}$/.test(line)) {
      inHunk = false;
      return [];
    }
    const hunkHeader = line.startsWith('@@ ');
    inHunk ||= hunkHeader;
    const tone: Tone = hunkHeader || (!inHunk && /^(?:\+\+\+ |--- )/.test(line)) ? 'accent'
      : line.startsWith('+') ? 'success' : line.startsWith('-') ? 'error' : 'normal';
    return [{ line, index, tone, bold: hunkHeader }];
  });
  return width => [section(tr('改动摘要'), width, 'diff:summary', patch.length ? tr('{0} 个文件', patch.length) : ''),
    styled([piece(truncateCells(tr('+{0} 行', added), Math.max(1, width - 8)), 'success', true),
      piece(truncateCells(tr('  −{0} 行', removed), Math.min(8, width - 1)), 'error', true)]), blank,
    ...source.flatMap(({ line, index, tone, bold }) => lines(line, width, tone, `diff:line:${index}`).map(row => ({ ...row, bold }))),
  ];
}

const helpSections = localized((): { title: string; entries: [string, string][] }[] => [
  { title: tr('聊天与执行'), entries: [
    ['Enter', tr('发送消息，运行中可加入新指令')], ['Ctrl+J / Alt+Enter', tr('换行，支持多行粘贴')],
    ['Esc', tr('关闭详情或中断当前任务')], ['Ctrl+C', tr('中断任务，空闲时退出')],
    ['PageUp / PageDown', tr('滚动当前视图')], ['Ctrl+End', tr('回到底部并跟随输出')],
    ['Ctrl+B', tr('展开或收起侧栏')], ['Ctrl+G', tr('打开运行中面板')], ['Ctrl+T / /settings', tr('打开设置')], ['Ctrl+O', tr('展开或收起对话详情与工具结果')],
    ['/models', tr('管理模型接口和 API Key')],
    ['/', tr('打开命令菜单。↑↓ 选择，Tab 补全，Enter 执行')],
    ['$', tr('补全已启用的技能。↑↓ 选择，Tab 或 Enter 插入到输入框')],
    ['↑↓ + Enter', tr('选择并打开会话、后台任务或文件变更')],
    [tr('鼠标滚轮 / 拖动'), tr('浏览历史或拖动滚动条')], [tr('Shift+拖动'), tr('选择终端文字')],
  ] },
  { title: tr('会话'), entries: [
    ['/new', tr('新会话')], ['/sessions', tr('会话列表（含已归档）')], [tr('/open <编号或 ID>'), tr('打开会话')],
    ['Delete', tr('删除选中的会话')], ['/archive [ID]', tr('归档会话')], ['/restore [ID]', tr('恢复已归档会话')],
    ['/export', tr('导出对话与变更记录')],
  ] },
  { title: tr('运行与上下文'), entries: [
    ['/speed auto|fast|ultrafast', tr('推理速度（加速可能额外收费）')], ['/persistent on|off|native', tr('CLI 持久推理（最长 24 小时）')],
    ['/goal ' + tr('[目标或操作]'), tr('持续推进目标，按验收结果自动续跑')], ['/goal status|pause|resume|stop', tr('查看、暂停、继续或停止目标')],
    ['/continue', tr('从现场继续')], [tr('/jobs [任务ID]'), tr('打开运行中面板或任务详情')],
    [tr('Delete / /stop <任务ID>'), tr('停止后台任务')], ['O / E', tr('查看任务的完整标准输出或标准错误，←→ 翻页')],
    ['/btw', tr('打开侧聊，查看主线程动态')], ['/btw ' + tr('[问题]'), tr('直接向侧聊提问')],
    ['/bottom', tr('恢复底部跟随')],
    [tr('/budget [最小值 最大值]'), tr('查看或设置输入范围，例如 /budget 64k 96k')],
    [tr('/checkpoint [原因]'), tr('记录任务状态后手动切换阶段')], [tr('/replace <指令ID> <新内容>'), tr('明确替换用户指令')],
    ['/instructions', tr('查看原始指令')], ['/context', tr('查看上下文构成')], ['/metrics', tr('查看实际用量和耗时')],
    ['/state', tr('查看计划和未决事项')], ['/stats', tr('查看会话效率统计')],
  ] },
  { title: tr('材料与变更'), entries: [
    [tr('/memory [关键词]'), tr('查看或搜索记忆与证据')], [tr('/history <关键词>'), tr('搜索全部原始历史')],
    [tr('/artifact <ID> [偏移]'), tr('查看归档证据，带偏移读取原文')], ['/changes', tr('文件变更列表')],
    [tr('/diff <编号或 ID>'), tr('查看变更差异')], [tr('/undo <编号或 ID>'), tr('校验版本后撤销改动')],
    ['/queue', tr('查看待处理消息')], ['/queue clear', tr('取消待处理消息')], ['/help /exit', tr('帮助与退出')],
  ] },
]);

function helpLines(width: number, commands: CompletionItem[]): DisplayLine[] {
  const groups = [...helpSections()];
  if (commands.length) groups.push({ title: locale() === 'zh' ? '插件命令 · /help <名称>' : 'Addon commands · /help <name>',
    entries: commands.map(item => [[item.name, ...item.aliases ?? []].join(' · '), [item.description, item.arguments].filter(Boolean).join(' ')]) });
  const group = ({ title, entries }: ReturnType<typeof helpSections>[number], available: number): DisplayLine[] => {
    const key = 'help:' + title;
    const shortcutWidth = Math.min(29, Math.floor(available * 0.48));
    return [section(title, available, key), ...entries.flatMap(([shortcut, description], index) => {
      const anchorKey = key + ':' + index;
      const length = stringWidth(shortcut);
      if (length > shortcutWidth || available < 24) {
        return [...lines(shortcut, available, 'info', anchorKey), ...prefixedLines(description, available, available >= 5 ? '  ' : '', 'muted', anchorKey + ':description')];
      }
      return lines(description, available - shortcutWidth - 2, 'muted', anchorKey).map((row, position) => styled([
        ...(position === 0 ? [piece(shortcut, 'info'), piece(' '.repeat(shortcutWidth + 2 - length))]
          : [piece(' '.repeat(shortcutWidth + 2))]), piece(row.text, 'normal'),
      ], row.anchor));
    }), blank];
  };
  if (width < 88) return groups.flatMap(section => group(section, width));
  const leftWidth = Math.floor((width - 4) / 2);
  return columns(groups.slice(0, 2).flatMap(section => group(section, leftWidth)),
    groups.slice(2).flatMap(section => group(section, width - leftWidth - 4)), leftWidth);
}
