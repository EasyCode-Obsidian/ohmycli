import React, { useLayoutEffect, useState } from 'react';
import { Box, Text, type Key } from 'ink';
import { locale } from '../i18n.js';
import { emptyAnswer, type Questions } from '../interaction.js';
import { terminalText } from '../security.js';
import { palette, terminalColors } from './colors.js';
import { editInput, type EditorState } from './editor.js';
import { lines } from './display.js';
import { truncateCells } from './layout.js';
import { Action } from './chrome.js';
import { MouseRegion } from './use-mouse.js';

interface Draft { selected: number[]; editor: EditorState; cursor: number; offset: number }
function blank(): Draft { return { selected:[], editor:{text:'',cursor:0}, cursor:0, offset:0 }; }
export function useQuestions(queue:Questions, width:number, height:number) {
  useLayoutEffect(() => queue.attach(),[queue]);
  const request = queue.pending;
  const [state,setState] = useState({request,index:0,drafts:[] as Draft[]});
  if (!request) return {open:false, dialog:null, input:(_text:string,_key:Partial<Key>) => {}, move:(_amount:number) => {}};
  const zh = locale() === 'zh';
  const index = state.request === request ? state.index : 0;
  const drafts = state.request === request ? state.drafts : [];
  const question = request.questions[index]!;
  const draft = drafts[index] ?? blank();
  const columns = Math.min(90,width);
  const inner = Math.max(2,columns - 4);
  const choices = question.type === 'text' ? [] : question.options;
  const count = choices.length + Number(question.type === 'text' || question.allowCustom);
  const typing = draft.cursor === choices.length;
  const multi = question.type === 'multiple';
  const last = index === request.questions.length - 1;
  const save = (changes:Partial<Draft>, next = index) => {
    const updated = [...drafts]; updated[index] = {...draft,...changes};
    setState({request,index:next,drafts:updated});
  };
  const toggle = (choice:number) => save({cursor:choice,selected:multi && draft.selected.includes(choice)
    ? draft.selected.filter(item => item !== choice) : multi ? [...draft.selected,choice] : [choice]});
  const finish = (skip = false, cursor = draft.cursor) => {
    const updated = [...drafts];
    const selected = !multi && cursor < choices.length ? [cursor] : draft.selected;
    if (!skip && (multi ? !selected.length && !draft.editor.text.trim() : cursor === choices.length && !draft.editor.text.trim())) return;
    updated[index] = skip ? blank() : {...draft, cursor,selected:!multi && cursor === choices.length ? [] : selected};
    if (!last) { setState({request,index:index+1,drafts:updated}); return; }
    const answers:Record<string,string|string[]> = Object.create(null);
    for (const [number, item] of request.questions.entries()) {
      const entry = updated[number];
      if (!entry) continue;
      const values = entry.selected.map(option => item.options[option]!.label);
      if ((item.type === 'multiple' || !values.length) && entry.editor.text.trim()) values.push(entry.editor.text.trim());
      if (values.length) answers[item.id] = item.type === 'multiple' ? values : values[0]!;
    }
    queue.answer(request,{status:Object.keys(answers).length ? 'answered':'skipped',answers});
  };
  const rows = lines(question.question,inner,'heading').map(line => ({text:line.text,choice:-1,dim:false}));
  const starts:number[] = [];
  for (let choice=0;choice<count;choice++) {
    starts.push(rows.length);
    const option = choices[choice];
    const marker = choice === draft.cursor ? '❯ ' : '  ';
    const prefix = multi ? draft.selected.includes(choice) ? '☑ ' : '☐ ' : '';
    const title = option ? prefix + (choice+1) + '. ' + option.label + (option.recommended ? zh ? '  ★ 推荐' : '  ★ Recommended' : '')
      : (zh ? '自定义 › ' : 'Other › ') + draft.editor.text.slice(0,draft.editor.cursor) + (typing ? '▏' : '') + draft.editor.text.slice(draft.editor.cursor);
    for (const line of lines(marker + title,inner)) rows.push({text:line.text,choice,dim:false});
    if (option?.description) for (const line of lines('    ' + option.description,inner,'muted')) rows.push({text:line.text,choice,dim:true});
  }
  const page = Math.max(1,Math.min(rows.length,height-6));
  const top = Math.min(draft.offset, Math.max(0,rows.length-page));
  const move = (amount:number) => save({offset:Math.min(Math.max(0,rows.length-page), Math.max(0,top+amount))});
  const focus = (cursor:number) => {
    const start = starts[cursor]!;
    save({cursor,offset:start < top ? start : start >= top+page ? Math.max(0,start-1) : top});
  };
  const input = (text:string,key:Partial<Key>) => {
    if (key.escape) { queue.answer(request, emptyAnswer('cancelled')); return; }
    if (height < 7 || width < 20) return;
    if (key.return && key.eventType === 'repeat') return;
    if (key.pageUp || key.pageDown) move(key.pageUp ? -page : page);
    else if (key.tab && key.shift) save({},Math.max(0,index-1));
    else if (key.ctrl && text === 's') finish(true);
    else if (key.upArrow || key.downArrow) focus((draft.cursor + (key.upArrow ? count-1 : 1)) % count);
    else if (key.return || key.tab) finish();
    else if (typing) {
      const editor = editInput(draft.editor,terminalText(text).replace(/[\n\r]/g,' '),key);
      if (editor.text.length <= 4000) save({editor,offset:Math.max(0,starts[draft.cursor]! + lines(editor.text.slice(0,editor.cursor),Math.max(1,inner-10)).length - page)});
    } else if (text === ' ' && multi) toggle(draft.cursor);
    else if (/^[1-9]$/.test(text) && Number(text)<=count) focus(Number(text)-1);
  };
  const small = height < 7 || width < 20;
  const total = Math.min(height,page+6);
  const dialog = <Box position="absolute" top={Math.max(0,Math.floor((height-total)/2))} left={Math.floor((width-columns)/2)}
    flexDirection="column" width={columns} height={total} borderStyle="round" paddingX={1} overflow="hidden" borderColor={palette.accent} backgroundColor={terminalColors.canvas}>
    <Text bold color={palette.accent} wrap="truncate-end">{(zh ? '✦ 需要你的选择' : '✦ Your input') + '   ' + (index+1) + ' / ' + request.questions.length}</Text>
    {small ? <Text>{zh ? '请放大窗口 · Esc 取消' : 'Resize · Esc cancel'}</Text> : <>
      {rows.slice(top,top+page).map(({text,choice,dim},at) => <MouseRegion key={top+at} height={1} width={inner}
        onPress={() => { if (choice < 0) return; if (choice === choices.length) focus(choice); else toggle(choice); }}>
        <Text wrap="truncate-end" bold={choice < 0 || choice === draft.cursor && !dim}
          color={dim ? palette.muted : choice === draft.cursor ? palette.accent : palette.normal}>{truncateCells(oneLineForDisplay(text),inner)}</Text>
      </MouseRegion>)}
      <Text color={palette.muted} wrap="truncate-end">{(multi ? zh ? '空格 多选 · ' : 'Space toggle · ' : '') + (zh ? '↑↓ 选择 · Enter 确认 · Shift+Tab 返回 · Ctrl+S 跳过 · Esc 取消' : '↑↓ Choose · Enter confirm · Shift+Tab back · Ctrl+S skip · Esc cancel')}</Text>
      <Box height={1} justifyContent="space-between">
        {index > 0 && <Action label={zh ? '上一题' : 'Back'} onPress={() => save({},index-1)} />}
        <Action label={zh ? '跳过' : 'Skip'} onPress={() => finish(true)} />
        <Action label={last ? zh ? '提交' : 'Submit' : zh ? '下一题' : 'Next'} primary onPress={() => finish()} />
      </Box>
    </>}
  </Box>;
  return {open:true, dialog, input, move};
}
function oneLineForDisplay(text:string) { return terminalText(text).replace(/[\n\r]/g,' ') || ' '; }
