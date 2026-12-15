export type Slot = 'header' | 'sidebar' | 'chat' | 'composer' | 'statusBar' | 'settings' | 'panel' | 'modal' | 'page' | 'layout';
export type HostSlot = 'header' | 'sidebar' | 'chat' | 'composer' | 'statusBar' | 'main';
export type Child = Node | string | number | boolean | null | undefined | Child[];
export interface Props {
  children?: Child;
  title?: string;
  label?: string;
  text?: string;
  id?: string;
  slot?: HostSlot;
  action?: string;
  color?: string;
  background?: string;
  tone?: string;
  border?: 'rounded' | 'single' | 'double' | 'none';
  bold?: boolean;
  muted?: boolean;
  italic?: boolean;
  width?: number | 'auto' | (string & {});
  height?: number;
  padding?: number;
  gap?: number;
  grow?: number;
  justify?: 'center' | 'space-between' | 'flex-start' | 'flex-end' | 'space-around';
  columns?: string[] | number;
  rows?: (string | number)[][];
  options?: string[];
  values?: number[];
  value?: string | number | boolean;
  max?: number;
  placeholder?: string;
  disabled?: boolean;
}
export type Node = { type: string; props: Omit<Props, 'children'>; children: (Node | string)[] };
export type Component = (props: Props) => Node;
export interface ActionEvent { action: string; values: Record<string, unknown> }
export function childrenOf(input: Child): (Node | string)[] {
  if (Array.isArray(input)) return input.flatMap(childrenOf);
  if (input == null || typeof input === 'boolean') return [];
  return [typeof input === 'object' ? input : String(input)];
}
export function component(type: string): Component {
  return ({ children, ...props } = {}) => ({ type, props, children: childrenOf(children) });
}
export const Box = component('Box'), Row = component('Row'), Column = component('Column'), Grid = component('Grid'), Stack = component('Stack');
export const Text = component('Text'), Markdown = component('Markdown'), Code = component('Code'), Link = component('Link');
export const Card = component('Card'), Panel = component('Panel'), Divider = component('Divider'), Section = component('Section');
export const Button = component('Button'), Input = component('Input'), Select = component('Select'), Checkbox = component('Checkbox'), Switch = component('Switch');
export const Table = component('Table'), Tree = component('Tree'), List = component('List'), Badge = component('Badge');
export const BarChart = component('BarChart'), Sparkline = component('Sparkline'), Progress = component('Progress');
export const Toast = component('Toast'), Spinner = component('Spinner'), Loading = component('Loading'), Status = component('Status');
export const Modal = component('Modal'), Dialog = component('Dialog'), Form = component('Form'), Wizard = component('Wizard');
export const Tabs = component('Tabs'), Menu = component('Menu'), Pagination = component('Pagination');
export const Diff = component('Diff'), FileTree = component('FileTree'), LogViewer = component('LogViewer'), VirtualList = component('VirtualList');
export const Host = component('Host');
export const defineTheme = (colors: Record<string, string>) => colors;
export const defineLayout = (children: Child) => Column({ grow: 1, children });
