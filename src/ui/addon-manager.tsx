import React, { useMemo, useState } from 'react';
import { Box, Text, type Key } from 'ink';
import type { AgentController } from '../controller.js';
import { locale } from '../i18n.js';
import { palette,terminalColors } from './colors.js';
import { Action } from './chrome.js';
import { editInput } from './editor.js';
import { lines, oneLine } from './display.js';
import { truncateCells } from './layout.js';
import type { Entry } from '../addon-runtime/manager.js';
import { commandHelp } from '../addon-runtime/commands.js';

export function useAddonManager(controller:AgentController, width:number,height:number) {
  const manager = controller.extensions?.addons;
  const zh = locale() === 'zh';
  const [visible,show] = useState(false);
  const [detail,setDetail] = useState(false);
  const [offset,scroll] = useState(0);
  const [position,select] = useState(0);
  const [edit,editMode] = useState<'search'|'trust'|'setting'|null>(null);
  const [editor,setEditor] = useState({text:'',cursor:0});
  const [search,setSearch] = useState('');
  const [notice,setNotice] = useState('');
  const [updating,setUpdating] = useState(false);
  const entries = useMemo(() => {
    if (!visible || !manager) return [];
    const query = search.toLowerCase();
    return manager.list().filter(entry => (entry.id+' '+entry.name+' '+entry.description).toLowerCase().includes(query));
  }, [visible, manager, manager?.revision, search]);
  const selected = Math.max(0,Math.min(entries.length-1,position));
  const current = entries[selected];
  const page = Math.max(1,height-7);
  const start = Math.max(0,selected-page+1);
  const inner = Math.max(1,width-4);
  const change = (entry:Entry, mode:'toggle'|'update'|'trust'|'setting') => {
    if (!manager || updating) return;
    if (controller.activeId) { setNotice(zh ? '请等待当前任务结束' : 'Finish the current run first'); return; }
    setUpdating(true);
    void (async () => {
      if (mode === 'toggle' && !entry.trusted) { setDetail(true); setNotice(zh ? '审核后按 T 信任' : 'Review and press T to trust'); return; }
      if (mode === 'update') {
        const {update} = await import('../addon-runtime/distribution.js');
        await update(manager,entry.id);
      } else if (mode === 'setting') {
        const separator = editor.text.indexOf('=');
        if (separator < 1) throw new Error('key=value');
        const key = editor.text.slice(0,separator);
        const value = editor.text.slice(separator+1);
        manager.configure(entry.id,key,typeof manager.settings(entry.id)[key] === 'string' ? value : JSON.parse(value));
      } else if (mode === 'trust') {
        if (!entry.digest || editor.text !== entry.digest.slice(-8)) throw new Error('Digest mismatch');
        manager.setEnabled(entry.id,true,entry.digest);
      } else manager.setEnabled(entry.id,!entry.enabled);
      controller.refreshExtensions(); setNotice(manager.issues[0] ?? (zh ? '已更新' : 'Updated'));
    })().catch(error => setNotice(oneLine(String(error)))).finally(() => setUpdating(false));
  };
  const begin = (type:typeof edit) => { editMode(type); setEditor({text:'',cursor:0}); setNotice(''); };
  const open = (id?:string) => {
    const index = manager?.list().findIndex(item => item.id === id) ?? -1;
    select(Math.max(0,index)); scroll(0); setDetail(index>=0); setSearch(''); begin(null); show(true);
  };
  const info = useMemo(() => detail && current ? [current.id + '  v' + current.version, current.description, current.scope,
    ...(current.manifest ? [current.directory!, 'SHA256: ' + current.digest, (zh ? '权限：' : 'Permissions: ') + current.manifest.permissions.join(', '),
      (zh ? '工具：' : 'Tools: ') + current.manifest.contributes.tools.map(tool => tool.name).join(', '),
      ...current.manifest.contributes.commands.map(command => commandHelp({...command, owner:current.id})),
      (zh ? '视图：' : 'Views: ') + current.manifest.contributes.views.join(', '),
      (zh ? '设置：' : 'Settings: ') + JSON.stringify(manager?.settings(current.id)),
      ...(!current.trusted ? [zh ? '第三方代码具有本机权限。仅在检查代码后信任，独立进程并非沙箱。' : 'Node addons run with local privileges. Review code before trusting. Not a sandbox.'] : [])] : []),
  ].flatMap(text => lines(text,inner)) : [], [detail, current, inner, manager, manager?.revision, zh]);
  const move = (amount:number) => {
    if (detail) scroll(Math.max(0,Math.min(info.length-page,offset+amount)));
    else select(Math.max(0,Math.min(entries.length-1,selected+amount)));
  };
  const input = (text:string,key:Partial<Key>) => {
    if (updating || key.eventType === 'repeat' && !key.upArrow && !key.downArrow) return;
    if (edit) {
      if (key.escape) begin(null);
      else if (key.return) {
        if (edit === 'search') { setSearch(editor.text); select(0); }
        else if (current) change(current,edit);
        editMode(null);
      } else setEditor(editInput(editor,text,key));
      return;
    }
    if (key.escape) {
      if (detail) { setDetail(false); scroll(0); }
      else if (search) setSearch('');
      else show(false);
    } else if (text === '/' && !detail) begin('search');
    else if (key.upArrow || key.downArrow) move(key.upArrow ? -1 : 1);
    else if (key.pageUp || key.pageDown) move(key.pageUp ? -page : page);
    else if (text === 'r' && manager && !controller.activeId) { manager.reload(); controller.refreshExtensions(); setNotice(manager.issues[0] ?? 'OK'); }
    else if (current) {
      if (key.return) { setDetail(!detail); scroll(0); setNotice(''); }
      else if (text === ' ') change(current,'toggle');
      else if (text === 'u' && current.manifest) change(current,'update');
      else if (text === 't' && detail && !current.trusted) begin('trust');
      else if (text === 's' && detail && current.manifest) begin('setting');
    }
  };
  const hint = edit === 'search' ? '/' : edit === 'setting' ? 'key=value › ' : zh ? '输入摘要后 8 位以信任 › ' : 'Trust: last 8 digest characters › ';
  const dialog = !visible ? null : <Box width={width} height={height} overflow="hidden" borderStyle="round" borderColor={palette.accent} paddingX={1} backgroundColor={terminalColors.canvas} flexDirection="column">
    <Text bold color={palette.heading} wrap="truncate-end">{zh ? '插件管理' : 'Addons'} · {entries.filter(item => item.enabled).length}/{entries.length}  {oneLine(search)}</Text>
    <Text color={palette.outline}>{'─'.repeat(inner)}</Text>
    <Box height={page} flexDirection="column" overflow="hidden">
      {detail ? info.slice(offset,offset+page).map((line,index) => <Text key={index} color={palette.normal} wrap="truncate-end">{line.text}</Text>) :
        entries.slice(start,start+page).map((entry,index) => <Action key={entry.id} width={inner} align="left" selected={entry === current} indicator
          tone={entry.enabled ? 'success' : entry.trusted ? 'muted' : 'warning'} onPress={() => { select(index+start); setDetail(true); scroll(0); }}
          label={(entry.enabled ? '● ' : '○ ') + entry.id.padEnd(29) + ' ' + entry.version + '   ' + (entry.required ? 'system' : !entry.trusted ? 'untrusted' : entry.scope)} />)}
    </Box>
    <Text color={palette.warning} wrap="truncate-end">{truncateCells(oneLine(edit ? hint+editor.text+'▏' : updating ? '…' : notice || manager?.issues[0] || current?.description || '—'),inner)}</Text>
    <Text color={palette.muted} wrap="truncate-end">{detail ? zh ? 'T 信任 · S 配置 · 空格 启停 · U 更新 · Esc 返回' : 'T Trust · S Settings · Space Toggle · U Update · Esc Back'
      : zh ? '/ 搜索 · Enter 详情 · 空格 启停 · R 重载 · U 更新 · Esc 关闭' : '/ Search · Enter Details · Space Toggle · R Reload · U Update · Esc Close'}</Text>
  </Box>;
  return {visible,open,input,move,dialog};
}
