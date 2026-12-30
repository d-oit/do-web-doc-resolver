/**
 * Server-Driven UI (SDUI) descriptor and runtime types.
 *
 * Pages and components are plain JSON trees (`SduiPage` / `SduiNode`) produced on
 * the server and rendered by `SduiRenderer`. Dynamic values are expressed as
 * expressions: bindings (`$bind`), actions (`$action`), helpers (`$call`), refs
 * (`$ref`) and logical/mapping operators (`$if`, `$and`, `$or`, `$not`, `$eq`,
 * `$ne`, `$gt`, `$lt`, `$includes`, `$length`, `$concat`).
 */

export interface SduiNodeBase {
  /** Conditional rendering: expression evaluated for truthiness. */
  when?: unknown;
}

/** A host DOM element with resolved props and children. */
export interface SduiElementNode extends SduiNodeBase {
  el: string;
  props?: Record<string, unknown>;
  children?: SduiChild[];
}

/** A registered component with resolved props, default children and named slots. */
export interface SduiComponentNode extends SduiNodeBase {
  c: string;
  props?: Record<string, unknown>;
  children?: SduiChild[];
  slots?: Record<string, SduiChild[]>;
}

/** Repeats children over an array, exposing `as` (default `item`) and `${as}Index`. */
export interface SduiEachNode extends SduiNodeBase {
  each: unknown;
  as?: string;
  children?: SduiChild[];
}

/** A text leaf whose `text` may be an expression. */
export interface SduiTextNode extends SduiNodeBase {
  text: unknown;
}

/** Groups children without a wrapper element. */
export interface SduiFragmentNode extends SduiNodeBase {
  fragment: SduiChild[];
}

export type SduiChild = SduiNode | string | number | boolean | null;

export type SduiNode =
  | SduiElementNode
  | SduiComponentNode
  | SduiEachNode
  | SduiTextNode
  | SduiFragmentNode;

export interface SduiPage {
  id: string;
  version: number;
  title?: string;
  /** Default runtime state, overridden by the live client runtime state. */
  state?: Record<string, unknown>;
  root: SduiNode;
}

export type SduiAction = (...args: unknown[]) => unknown;
export type SduiHelper = (...args: unknown[]) => unknown;

export interface SduiRuntime {
  state?: Record<string, unknown>;
  actions?: Record<string, SduiAction>;
  helpers?: Record<string, SduiHelper>;
  refs?: Record<string, unknown>;
}

export const EMPTY_RUNTIME: SduiRuntime = { state: {} };
