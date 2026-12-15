import stringWidth from 'string-width';
import { z } from 'zod';
import { terminalText } from '../security.js';
import { framed, lines, type DisplayLine, type Tone } from './display.js';
import { markdownLines } from './markdown.js';
import { palette } from './colors.js';
import { truncateCells } from './layout.js';
import type { Node, Props } from '../../packages/ui/dist/index.js';

const dimension = z.number().int().min(0).max(4096);
const clean = z.string().max(65536).transform(terminalText);
const markup = z.object({title:clean.optional(),label:clean.optional(),text:clean.optional(),id:clean.optional(),action:clean.optional(),
  slot:z.enum(['header','sidebar','chat','composer','statusBar','main']).optional(),color:clean.optional(),tone:clean.optional(),background:clean.optional(),
  border:z.enum(['rounded','single','double','none']).optional(),bold:z.boolean().optional(),muted:z.boolean().optional(),italic:z.boolean().optional(),
  height:dimension.optional(),width:z.union([dimension,z.literal('auto'),z.string().regex(/^(?:100|[0-9]{1,2})%$/)]).optional(),padding:dimension.max(12).optional(),
  gap:dimension.max(16).optional(),grow:dimension.optional(),justify:z.enum(['center','space-between','flex-start','flex-end','space-around']).optional(),
  columns:z.union([z.array(clean),dimension]).optional(),rows:z.array(z.array(z.union([clean,z.number()]))).max(2000).optional(),options:z.array(clean).optional(),
  values:z.array(z.number()).max(10000).optional(), value:z.union([clean,z.number(),z.boolean()]).optional(),max:z.number().optional(),
  placeholder:clean.optional(),disabled:z.boolean().optional()});
export function safeNode(source:unknown): Node | null {
  let remaining = 1500;
  function visit(value:unknown, depth:number):Node {
    if (--remaining < 0 || depth > 24) throw new Error('UI limit');
    const item = value as Node;
    if (typeof item?.type !== 'string' || !Array.isArray(item.children)) throw new Error('Invalid component');
    const props = markup.parse(item.props ?? {}) as Props;
    return {type:item.type,props,children:item.children.map(child => typeof child === 'string' ? clean.parse(child) : visit(child,depth+1))};
  }
  try {
    if (typeof source === 'string') return {type:'Text',props:{},children:[terminalText(source)]};
    if (JSON.stringify(source ?? '').length > 512_000) return null;
    return visit(source,0);
  } catch { return null; }
}
export function nodeText(node:Node):string {
  return node.props.text ?? node.props.label ?? node.children.map(child => typeof child === 'string' ? child : nodeText(child)).join('');
}
export function addonTone(node:Node):Tone {
  const name = node.props.tone ?? node.props.color;
  return node.props.muted ? 'muted' : name && Object.hasOwn(palette,name) ? name as Tone : name === 'primary' ? 'accent' : 'normal';
}
export function addonLines(node:Node, width:number, key = 'addon'):DisplayLine[] {
  const {type, props, children} = node;
  const tone = addonTone(node);
  const plain = (value:string) => lines(value,Math.max(1,width),tone,key).map(line => ({...line,bold:!!props.bold}));
  const body = (size:number) => children.flatMap((child,index):DisplayLine[] => typeof child === 'string' ? lines(child,size,tone,key) : addonLines(child,size,key+':'+index));
  const text = nodeText(node);
  switch (type) {
    case 'Card': case 'Section': case 'Panel': case 'Dialog': case 'Modal': case 'Form': case 'Wizard':
      return framed(props.title ?? '',width,key,body);
    case 'Row': return plain(children.map(child => typeof child === 'string' ? child : nodeText(child)).join('  '));
    case 'Column': case 'Box': case 'Grid': case 'Stack': case 'List': case 'VirtualList': return body(width);
    case 'Markdown': return markdownLines(text,width,key);
    case 'Diff': case 'Code': return markdownLines('~~~' + (type === 'Diff' ? 'diff' : '') + '\n' + text + '\n~~~',width,key);
    case 'Divider': return plain('─'.repeat(Math.max(1,width)));
    case 'Badge': return plain('[' + text + ']');
    case 'Loading': case 'Spinner': return plain('◌ ' + text);
    case 'Link': return plain(text + (props.value ? ' · ' + String(props.value) : ''));
    case 'Tree': case 'FileTree': return (props.options ?? text.split('\n')).flatMap((item,index,list) => plain((index === list.length-1 ? '└─ ' : '├─ ') + item));
    case 'Progress': {
      const ratio = Math.min(1,Math.max(0,Number(props.value)/Math.max(1,props.max ?? 100) || 0));
      const units = Math.min(64,Math.max(1,width-6));
      const filled = Math.round(units*ratio);
      return plain('━'.repeat(filled)+'─'.repeat(units-filled)+' '+Math.round(ratio*100)+'%');
    }
    case 'Sparkline': case 'BarChart': {
      const values = props.values ?? [];
      const max = Math.max(1,props.max ?? Math.max(...values));
      return type === 'Sparkline' ? plain(values.map(value => '▁▂▃▄▅▆▇█'[Math.max(0,Math.min(7,Math.round(7*value/max)))]).join(''))
        : values.flatMap((value,index) => plain((props.options?.[index] ?? '')+' '+ '█'.repeat(Math.round(Math.min(1,Math.max(0,value/max))*Math.max(1,width-14)))+' '+value));
    }
    case 'Table': {
      const rows = [...(Array.isArray(props.columns) ? [props.columns] : []), ...(props.rows ?? [])];
      const count = Math.max(1,...rows.map(row => row.length));
      const size = Math.max(1,Math.floor((width+3)/count)-3);
      return rows.flatMap(row => plain(row.map(cell => {
        const clipped = truncateCells(String(cell),size);
        return clipped + ' '.repeat(Math.max(0,size-stringWidth(clipped)));
      }).join(' │ ')));
    }
    case 'Menu': case 'Select': case 'Tabs': return plain((props.options ?? []).join(' · '));
    case 'Host': return plain('[' + props.slot + ']');
    default: return plain(text || String(props.value ?? ''));
  }
}
