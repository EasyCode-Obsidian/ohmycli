import React, { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Box, Text, type Key } from 'ink';
import type { AgentController } from '../controller.js';
import type { Node, Slot, HostSlot } from '../../packages/ui/dist/index.js';
import { slots } from '../../packages/sdk/dist/index.js';
import { oneLine } from './display.js';
import { editInput } from './editor.js';
import { terminalText } from '../security.js';
import { locale } from '../i18n.js';
import { palette, terminalColors } from './colors.js';
import { AddonView, changeControl, controlKey, defaults, fields, type Values } from './addon-view.js';
import { safeNode } from './addon-lines.js';
import { useAddonManager } from './addon-manager.js';
import { commandHelp, isDraft, resolveCommand, runCommand } from '../addon-runtime/commands.js';
import { completionItems } from './commands.js';

interface Widget { owner:string; node:Node; slot:Slot }
export function useAddons(controller:AgentController,width:number,height:number,notice:(text:string)=>void, draft:(text:string, shortcut:boolean)=>boolean) {
  const addons = controller.extensions?.addons;
  const manager = useAddonManager(controller,width,height);
  const [widgets,update] = useState<Widget[]>([]);
  const [page,showPage] = useState<Widget|null>(null);
  const [cursor,select] = useState(0);
  const [values,edit] = useState<Values>({});
  const [caret,locate] = useState<number>();
  const [themeRevision,refreshTheme] = useState('');
  const [scroll,move] = useState(0);
  const [standard,restore] = useState(false);
  const [layoutFocus,focus] = useState(false);
  const [pending,setPending] = useState<AbortController|null>(null);
  const readonly = controller.config.permissionMode === 'readonly';
  const entries = useMemo(() => !readonly && addons ? addons.list().filter(entry => entry.enabled && entry.manifest) : [],
    [addons, addons?.revision, readonly]);
  const registry = useMemo(() => !readonly && addons ? addons.commands() : [], [addons, addons?.revision, readonly]);
  const commands = useMemo(() => completionItems(registry), [registry]);
  const regions = useMemo(() => {
    const groups = new Map<Slot, {widgets: Widget[]; height: number}>();
    for (const widget of widgets) {
      const group = groups.get(widget.slot) ?? {widgets: [], height: 0};
      group.widgets.push(widget);
      group.height = Math.min(3, group.height + (widget.node.props.height ?? 1));
      groups.set(widget.slot, group);
    }
    return groups;
  }, [widgets]);
  const zh = locale() === 'zh';
  const visible = manager.visible || !!page;
  const candidate = regions.get('layout')?.widgets[0];
  const protectedView = !!controller.approvals.pending || !!controller.questions.pending || manager.visible;
  const layout = standard || protectedView || controller.btw.isOpen ? undefined : candidate;
  const active = page ?? layout;
  const controls = active ? fields(active.node) : [];
  const selected = controls[cursor];
  const fail = (error:unknown) => notice(oneLine(String(error)));
  function open(item:Widget|null) {
    select(0);move(0);locate(undefined);edit(item ? defaults(item.node) : {});showPage(item);focus(false);
  }
  function put(owner:string, slot:Slot, output:unknown, initial = false) {
    const node = safeNode(output);
    if (!node) { fail((zh ? '无效的界面：' : 'Invalid view: ') + owner + ' / ' + slot); return; }
    const widget = {owner,node,slot};
    if (!initial && ['modal','page','panel'].includes(slot)) { open(widget); return; }
    update(previous => [...previous.filter(item => item.owner !== owner || item.slot !== slot),widget]);
  }
  const theme = useMemo(() => {
    const colors = new Map<string,string>();
    if (!protectedView) for (const entry of entries) {
      for (const [key,color] of Object.entries(entry.manifest!.contributes.theme)) colors.set(key,color);
    }
    return colors;
  }, [entries, protectedView]);
  useLayoutEffect(() => {
    if (!theme.size) { refreshTheme(''); return; }
    const basePalette = {...palette};
    const baseColors = {...terminalColors};
    for (const [key,color] of theme) {
      if (Object.hasOwn(palette,key)) Object.assign(palette,{[key]:color});
      if (Object.hasOwn(terminalColors,key)) Object.assign(terminalColors,{[key]:color});
    }
    refreshTheme(JSON.stringify([...theme]));
    return () => {
      Object.assign(palette,basePalette);
      Object.assign(terminalColors,baseColors);
    };
  },[theme]);
  useEffect(() => {
    if (!addons) return;
    let live = true;
    const abort = new AbortController();
    const off = addons.subscribe((owner,type,value) => {
      if (type === 'toast' || type === 'progress') notice(oneLine(String(value)));
      else if (slots.includes(type as Slot)) put(owner,type as Slot,value);
    });
    update([]);open(null);restore(false);
    let tools: ReturnType<AgentController['addonTools']> | undefined;
    for (const entry of entries) {
      const manifest = entry.manifest!;
      if (!manifest.contributes.views.length && !manifest.activationEvents.includes('onReady')) continue;
      tools ??= controller.addonTools();
      void tools.invokeAddon(entry.id,'views','',{},abort.signal).then(output => {
        if (!live || !output || typeof output !== 'object') return;
        for (const slot of manifest.contributes.views) put(entry.id,slot,(output as Record<string,unknown>)[slot],true);
      }).catch(error => {if (live) fail(error);});
    }
    return () => {
      live = false;abort.abort();off();
    };
  },[addons,addons?.revision,readonly,controller,controller.config.language]);
  useEffect(() => () => pending?.abort(),[pending]);
  async function run(owner:string, execute:(tools:ReturnType<AgentController['addonTools']>, signal:AbortSignal)=>Promise<unknown>, shortcut=false) {
    if (pending || controller.activeId) { notice(zh ? '请等待当前任务结束' : 'Wait for the active task'); return; }
    const abort = new AbortController(); setPending(abort);
    try {
      const result = await execute(controller.addonTools(),abort.signal);
      if (result == null || abort.signal.aborted) return;
      if (isDraft(result)) {
        if (!draft(result.text, shortcut)) put(owner,'page',result.text);
      } else put(owner,'page',result);
    } catch (error) { if (!abort.signal.aborted) fail(error); }
    finally { setPending(null); }
  }
  function action(owner: string, name: string, values: Values) {
    void run(owner, (tools,signal) => tools.invokeAddon(owner,'action',name,{values},signal));
  }
  function press(widget:Widget,node:Node,direction=1) {
    if (node.props.disabled) return;
    const index = controls.indexOf(node);
    if (index < 0 && node.type !== 'Button') { open(widget); return; }
    if (index >= 0) { select(index); locate(undefined); if (!page) focus(true); }
    if (node.type === 'Input') return;
    const current = {...defaults(widget.node), ...(widget === active ? values : {})};
    const next = node.type === 'Button' ? current : changeControl(node,current,direction);
    edit(next);
    if (node.props.action) action(widget.owner,node.props.action,next);
  }
  function submit(text:string, shortcut=false) {
    if (/^\/addons(?:\s|$)/.test(text)) {
      const argument = text.slice(7).trim();
      const [option,id,slot] = argument.split(/\s+/);
      if (option === 'open') {
        const item = widgets.find(widget => widget.owner === id && (slot ? widget.slot === slot : ['page','panel','modal','settings'].includes(widget.slot)));
        if (!item) throw new Error('No view: ' + id);
        open(item);
      } else if (option === 'reload' && addons && !controller.activeId) { addons.reload();controller.refreshExtensions(); }
      else manager.open(option);
      return true;
    }
    const request = resolveCommand(registry, text);
    if (!request) return false;
    if (request.help) put(request.command.owner,'page',commandHelp(request.command));
    else void run(request.command.owner, (tools,signal) => runCommand(tools,request,shortcut ? 'shortcut' : 'tui',signal), shortcut);
    return true;
  }
  function input(text:string,key:Partial<Key>):boolean {
    if (manager.visible) { manager.input(text,key);return true; }
    if (pending) { if (key.escape || key.ctrl && text === 'c') pending.abort();return true; }
    if (key.ctrl && text === 'l' && candidate) { restore(!standard);open(null);return true; }
    if (key.ctrl && text === 'y' && layout && !page) { focus(!layoutFocus);return true; }
    if (!page && !layoutFocus) {
      if (!key.ctrl) return false;
      for (const entry of entries) {
        const action = entry.manifest?.contributes.keybindings['ctrl+' + text];
        if (action) return submit('/'+action,true);
      }
      return false;
    }
    if (key.escape) { open(null);return true; }
    if (key.tab || key.upArrow || key.downArrow) {
      if (controls.length) { select((cursor + (key.shift || key.upArrow ? controls.length-1 : 1))%controls.length); locate(undefined); }
      else move(Math.max(0,scroll+(key.upArrow ? -1:1)));
    } else if (key.pageUp || key.pageDown) move(Math.max(0,scroll+(key.pageUp ? -1 : 1)*Math.max(1,height-6)));
    else if (selected && active && (key.return || selected.type !== 'Input' && (key.leftArrow || key.rightArrow || text === ' '))) {
      if (selected.type === 'Input' && selected.props.action) action(active.owner,selected.props.action,{...defaults(active.node),...values});
      else press(active,selected,key.leftArrow ? -1 : 1);
    } else if (selected?.type === 'Input') {
      const field = controlKey(selected);
      const before = String(values[field] ?? selected.props.value ?? '');
      const after = editInput({text:before,cursor:caret ?? before.length},terminalText(text).replace(/[\r\n]/g,' '),key);
      if (after.text.length <= 4000 && !after.text.includes('\n')) {
        edit({...values,[field]:after.text});locate(after.cursor);
      }
    }
    return true;
  }
  const render = (widget:Widget,columns:number,rows:number,hosts:Partial<Record<HostSlot,ReactNode>>={}) => <AddonView key={widget.owner+widget.slot} node={widget.node}
    width={columns} height={rows} hosts={hosts} values={widget === active ? values : {}} caret={caret}
    selected={page || layoutFocus ? selected : undefined} scroll={widget === active ? scroll : 0} press={node => press(widget,node)} />;
  const space = (slot:Slot) => protectedView || height < 18 ? 0 : regions.get(slot)?.height ?? 0;
  const region = (slot:Slot,columns:number) => {
    const rows = space(slot);
    return rows > 0 ? <Box width={columns} height={rows} flexDirection="column" flexShrink={0} overflow="hidden">
      {regions.get(slot)?.widgets.map(widget => render(widget,columns,rows))}</Box> : null;
  };
  const dialog = manager.visible ? manager.dialog : page && <Box width={width} height={height} flexDirection="column" paddingX={1} borderStyle="round" borderColor={palette.accent} backgroundColor={terminalColors.canvas} overflow="hidden">
    <Text color={palette.heading} bold wrap="truncate-end">{page.owner} › {page.slot}</Text>
    <Box height={Math.max(1,height-4)} overflow="hidden" flexShrink={0}>{render(page,Math.max(1,width-4),Math.max(1,height-4))}</Box>
    <Text color={palette.muted} wrap="truncate-end">{zh ? 'Tab 切换 · Enter 操作 · Esc 返回' : 'Tab Focus · Enter Action · Esc Back'}</Text>
  </Box>;
  return {commands,themeRevision,submit,input,visible,dialog,region,space,pending:!!pending,layoutFocus:layoutFocus && !!layout,
    wheel:(amount:number) => manager.visible ? manager.move(amount) : move(Math.max(0,scroll+amount)),
    custom:layout ? (hosts:Partial<Record<HostSlot,ReactNode>>) => render(layout,width,height,hosts) : null};
}
