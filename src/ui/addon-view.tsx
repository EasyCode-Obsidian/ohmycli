import React, { useState, type ReactNode } from 'react';
import { Box, Text } from 'ink';
import { addonLines, addonTone, nodeText, safeNode } from './addon-lines.js';
import type { HostSlot, Node } from '../../packages/ui/dist/index.js';
import { palette } from './colors.js';
import { MouseRegion } from './use-mouse.js';
import { truncateCells } from './layout.js';
import stringWidth from 'string-width';

export function previewUI(output:unknown,width:number) {
  if (output == null || typeof output !== 'object') return '';
  const nodes = 'display' in output ? [output.display] : 'type' in output ? [output] : Object.values(output);
  return nodes.flatMap(item => {
    const node = safeNode(item);
    return node ? addonLines(node,width).map(line => line.text) : [];
  }).join('\n');
}
const controls = new Set(['Button','Select','Tabs','Menu','Input','Checkbox','Switch','Pagination']);
const controlLists = new WeakMap<Node, Node[]>();
export function fields(node:Node):Node[] {
  const existing = controlLists.get(node);
  if (existing) return existing;
  const list = controls.has(node.type) && !node.props.disabled ? [node]
    : node.children.flatMap(child => typeof child === 'string' ? [] : fields(child));
  controlLists.set(node,list);
  return list;
}
export function controlKey(node:Node) { return node.props.id ?? node.props.action ?? nodeText(node); }
export type Values = Record<string,unknown>;
export function defaults(node:Node) {
  return Object.fromEntries(fields(node).map(item => [controlKey(item),item.props.value ?? item.props.options?.[0] ?? '']));
}
export function changeControl(node:Node, values:Values, direction:number) {
  const key = controlKey(node);
  const value = values[key] ?? node.props.value;
  const options = node.props.options ?? [];
  const next = options.length ? options[(Math.max(0,options.indexOf(String(value)))+direction+options.length)%options.length]
    : node.type === 'Pagination' ? Math.max(1,Math.min(node.props.max ?? 999,(Number(value)||1)+direction)) : !value;
  return {...values,[key]:next};
}
export type ViewProps = { node:Node; width:number; height:number; hosts?:Partial<Record<HostSlot,ReactNode>>;
  selected?:Node | undefined; values?:Values; press?:(node:Node) => void; scroll?:number; caret?:number | undefined; allocated?:boolean };
function widthOf(node:Node, width:number) {
  const requested = node.props.width;
  if (typeof requested === 'number') return Math.max(1,Math.min(width,requested));
  if (requested?.endsWith('%')) return Math.max(1,Math.floor(width * Number.parseInt(requested)/100));
  return undefined;
}
function rowWidths(children:Node['children'], room:number, hosts:ViewProps['hosts']) {
  const fixed = children.map(child => {
    if (typeof child === 'string') return stringWidth(child);
    const host = child.type === 'Host' && child.props.slot && hosts?.[child.props.slot];
    return widthOf(child,room) ?? (React.isValidElement<{width?:number}>(host) ? host.props.width : undefined);
  });
  const weights = children.map((child,index) => fixed[index] !== undefined || typeof child === 'string' ? 0 : Math.max(1,child.props.grow ?? 1));
  let balance = Math.max(0,room - fixed.reduce<number>((sum,size) => sum + (size ?? 0),0));
  let total = weights.reduce((sum,weight) => sum + weight,0);
  return weights.map((weight,index) => {
    if (!weight) return fixed[index]!;
    const amount = Math.floor(balance * weight / total);
    balance -= amount;
    total -= weight;
    return Math.max(1,amount);
  });
}
const leafRows = new WeakMap<Node, {width:number; rows:ReturnType<typeof addonLines>}>();
function renderLeaf(node:Node, width:number) {
  const existing = leafRows.get(node);
  if (existing?.width === width) return existing.rows;
  const rows = addonLines(node,width);
  leafRows.set(node,{width,rows});
  return rows;
}
export function AddonView(view:ViewProps) {
  const {node,width,height,hosts,selected,values,press,scroll=0} = view;
  const {type,props,children} = node;
  const [local,setLocal] = useState(0);
  if (type === 'Host') return props.slot ? hosts?.[props.slot] ?? null : null;
  const color = props.color && /^#[0-9a-f]{6}$/i.test(props.color) ? props.color : palette[addonTone(node)];
  const size = view.allocated ? width : widthOf(node,width) ?? width;
  const rows = Math.max(1,Math.min(height,props.height ?? height));
  if (controls.has(type)) {
    const value = values?.[controlKey(node)] ?? props.value ?? props.options?.[local] ?? '';
    const label = nodeText(node) || props.title || '';
    const text = String(value);
    const caret = view.caret ?? text.length;
    let field = text || props.placeholder || '';
    if (type === 'Input' && selected === node) {
      const prefix = text.slice(0,caret);
      const room = Math.max(1,size-stringWidth(label)-6);
      let start = Math.max(0,prefix.length-room);
      while (start < prefix.length && stringWidth(prefix.slice(start)) > room) start++;
      field = prefix.slice(start) + '▏' + text.slice(caret);
    }
    const caption = type === 'Button' ? '[ ' + label + ' ]' : type === 'Switch' || type === 'Checkbox' ? (value ? '☑ ' : '☐ ') + label
      : label + ' › ' + field;
    return <MouseRegion width={size} height={1} onPress={() => {if (!props.disabled) {setLocal((local+1) % (props.options?.length || 1)); press?.(node);}}}>
      <Text color={props.disabled ? palette.muted : selected === node ? palette.accent : color} bold={selected === node} wrap="truncate-end">
        {truncateCells((selected === node ? '❯ ' : '') + caption,size)}</Text>
    </MouseRegion>;
  }
  const frame = ['Panel','Card','Form','Modal','Dialog','Wizard','Section'].includes(type);
  const border = props.border === 'none' ? undefined : props.border === 'double' ? 'double' : props.border === 'single' ? 'single' : props.border || frame ? 'round' : undefined;
  const horizontal = type === 'Row' || type === 'Grid';
  const columns = type === 'Grid' ? Math.max(1,typeof props.columns === 'number' ? props.columns : 2) : horizontal ? Math.max(1,children.length) : 1;
  const inner = Math.max(1,size-2*((props.padding ?? 0)+Number(!!border)));
  const room = Math.max(1,inner-(columns-1)*(props.gap ?? 0));
  const span = Math.max(1,Math.floor(room/columns));
  const widths = type === 'Row' ? rowWidths(children,room,hosts) : [];
  const container = frame || horizontal || ['Box','Column','Stack','VirtualList','List'].includes(type);
  if (!container) {
    const rendered = renderLeaf(node,size);
    const start = Math.min(scroll, Math.max(0,rendered.length-rows));
    return <Box width={size} flexDirection="column" overflow="hidden" flexShrink={0}>
      {rendered.slice(start,start+rows).map((line,index) => <Text key={index} color={props.color ? color : palette[line.tone]} bold={!!line.bold} italic={!!props.italic} wrap="truncate-end">{line.text || ' '}</Text>)}
    </Box>;
  }
  const selectedIndex = selected ? children.findIndex(child => typeof child !== 'string' && fields(child).includes(selected)) : -1;
  const offset = horizontal ? 0 : Math.max(scroll,selectedIndex-rows+3);
  const start = Math.min(offset,Math.max(0,children.length-1));
  return <Box width={size} height={props.height ? rows : undefined} flexDirection={horizontal ? 'row':'column'} flexWrap={type === 'Grid' ? 'wrap':'nowrap'}
    borderStyle={border} borderColor={palette.outline} padding={props.padding ?? 0} gap={props.gap ?? 0} justifyContent={props.justify}
    backgroundColor={props.background && /^#[a-f0-9]{6}$/i.test(props.background) ? props.background : undefined} flexGrow={props.grow ?? 0} overflow="hidden">
    {props.title && <Text bold color={palette.heading} wrap="truncate-end">{props.title}</Text>}
    {children.slice(start,start+(type === 'VirtualList' ? rows : children.length)).map((child,index) => typeof child === 'string'
      ? <Text key={index} color={color}>{child}</Text>
      : <AddonView {...view} key={index+start} node={child} width={widths[index] ?? span} allocated={type === 'Row'}
          height={Math.max(1,rows-Number(!!props.title)-2*(Number(!!border)+(props.padding ?? 0)))} scroll={children.length===1 ? scroll : 0} />)}
  </Box>;
}
