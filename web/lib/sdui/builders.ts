import type { SduiChild, SduiElementNode, SduiComponentNode, SduiEachNode, SduiTextNode } from "./types";

/** Shorthand for a `$bind` expression. */
export function bind(path: string): { $bind: string } {
  return { $bind: path };
}

/** Shorthand for a `$ref` expression. */
export function ref(name: string): { $ref: string } {
  return { $ref: name };
}

/** Shorthand for a `$action` expression. */
export function action(name: string, args?: unknown[]): { $action: string; args?: unknown[] } {
  return args ? { $action: name, args } : { $action: name };
}

/** Shorthand for a `$call` expression. */
export function call(name: string, args?: unknown[]): { $call: string; args?: unknown[] } {
  return args ? { $call: name, args } : { $call: name };
}

/** Build a host element node. */
export function el(
  tag: string,
  props?: Record<string, unknown>,
  children?: SduiChild[]
): SduiElementNode {
  const node: SduiElementNode = { el: tag };
  if (props) node.props = props;
  if (children) node.children = children;
  return node;
}

/** Build a registered component node. */
export function comp(
  name: string,
  props?: Record<string, unknown>,
  children?: SduiChild[],
  slots?: Record<string, SduiChild[]>
): SduiComponentNode {
  const node: SduiComponentNode = { c: name };
  if (props) node.props = props;
  if (children) node.children = children;
  if (slots) node.slots = slots;
  return node;
}

/** Build a text node. */
export function text(value: unknown): SduiTextNode {
  return { text: value };
}

/** Build a `each` loop node. */
export function each(
  expression: unknown,
  children: SduiChild[],
  as?: string
): SduiEachNode {
  const node: SduiEachNode = { each: expression, children };
  if (as) node.as = as;
  return node;
}
