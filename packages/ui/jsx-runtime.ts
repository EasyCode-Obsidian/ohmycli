import { Column, type Child, type Node } from './index.js';
export namespace JSX {
  export type Element = Node;
  export interface ElementChildrenAttribute { children: Child }
  export interface IntrinsicAttributes { key?: string | number }
}
export function jsx<Props>(component: (props: Props) => Node, props: Props): Node { return component(props); }
export const jsxs = jsx;
export const Fragment = Column;
