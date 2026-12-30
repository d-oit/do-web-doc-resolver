"use client";

import { createElement, Fragment, type ComponentType, type ReactNode } from "react";
import { mergeRuntime, resolveProps, resolveValue } from "@/lib/sdui/resolve";
import type { SduiChild, SduiNode, SduiPage, SduiRuntime } from "@/lib/sdui/types";

// Registry entries are React components with their own prop shapes; the
// renderer resolves descriptor props at runtime, so the registry cannot know
// each component's exact prop type.
export type SduiComponent = ComponentType<never>;

export type SduiComponentRegistry = Record<string, SduiComponent | undefined>;

interface NodeContext {
  components: SduiComponentRegistry;
  runtime: SduiRuntime;
}

function renderChildren(
  children: SduiChild[] | undefined,
  context: NodeContext,
  keyPrefix: string
): ReactNode[] {
  if (!children) return [];
  return children.map((child, index) =>
    renderChild(child, context, `${keyPrefix}${index}-`)
  );
}

function renderChild(child: SduiChild, context: NodeContext, keyPrefix: string): ReactNode {
  if (child === null || child === undefined || typeof child === "boolean") return null;
  if (typeof child === "string" || typeof child === "number") return child;
  return renderNode(child, context, keyPrefix);
}

function renderNode(node: SduiNode, context: NodeContext, keyPrefix: string): ReactNode {
  if (node.when !== undefined && !resolveValue(node.when, context.runtime)) return null;

  if ("fragment" in node) {
    return createElement(
      Fragment,
      { key: `${keyPrefix}fragment` },
      ...renderChildren(node.fragment, context, keyPrefix)
    );
  }

  if ("text" in node) {
    const text = resolveValue(node.text, context.runtime);
    if (text === undefined || text === null || typeof text === "boolean") return null;
    return typeof text === "string" ? text : String(text);
  }

  if ("each" in node) {
    const list = resolveValue(node.each, context.runtime);
    if (!Array.isArray(list)) return null;
    const itemName = node.as || "item";
    return createElement(
      Fragment,
      { key: `${keyPrefix}each` },
      ...list.map((item, index) => {
        const scopedContext: NodeContext = {
          ...context,
          runtime: {
            ...context.runtime,
            state: {
              ...(context.runtime.state ?? {}),
              [itemName]: item,
              [`${itemName}Index`]: index,
            },
          },
        };
        return createElement(
          Fragment,
          { key: `${keyPrefix}${index}` },
          ...renderChildren(node.children, scopedContext, `${keyPrefix}${index}-`)
        );
      })
    );
  }

  if ("el" in node) {
    const props = resolveProps(node.props, context.runtime);
    if (typeof props.refName === "string") {
      props.ref = context.runtime.refs?.[props.refName];
      delete props.refName;
    }
    return createElement(
      node.el,
      { key: `${keyPrefix}${node.el}`, ...props },
      ...renderChildren(node.children, context, keyPrefix)
    );
  }

  if ("c" in node) {
    const Component = context.components[node.c];
    if (!Component) {
      throw new Error(`Unknown SDUI component: ${node.c}`);
    }
    const props = resolveProps(node.props, context.runtime);
    if (node.children) {
      props.children = renderChildren(node.children, context, keyPrefix);
    }
    if (node.slots) {
      Object.assign(
        props,
        Object.fromEntries(
          Object.entries(node.slots).map(([slotName, slotNodes]) => [
            slotName,
            renderChildren(slotNodes, context, `${keyPrefix}${slotName}-`),
          ])
        )
      );
    }
    return createElement(
      Component as ComponentType<Record<string, unknown>>,
      { key: `${keyPrefix}${node.c}`, ...props }
    );
  }

  return null;
}

export interface SduiRendererProps {
  page: SduiPage;
  components: SduiComponentRegistry;
  runtime?: SduiRuntime;
}

/**
 * Renders an SDUI page descriptor: walks the JSON node tree, resolves
 * expressions against the runtime and maps component nodes to the supplied
 * component registry.
 */
export function SduiRenderer({ page, components, runtime }: SduiRendererProps) {
  const merged: SduiRuntime = mergeRuntime(
    { ...runtime, state: { ...(page.state ?? {}), ...(runtime?.state ?? {}) } }
  );
  return renderNode(page.root, { components, runtime: merged }, "");
}

export function SduiNodeRenderer({
  node,
  components,
  runtime,
}: {
  node: SduiNode;
  components: SduiComponentRegistry;
  runtime?: SduiRuntime;
}) {
  return renderNode(node, { components, runtime: runtime ?? {} }, "");
}

export default SduiRenderer;
