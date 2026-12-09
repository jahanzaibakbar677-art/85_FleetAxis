import './react';
export const jsx: any; export const jsxs: any; export const Fragment: any;
export namespace JSX {
  type Element = any;
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicAttributes { key?: string | number | null }
  interface IntrinsicElements { [name: string]: any }
}
