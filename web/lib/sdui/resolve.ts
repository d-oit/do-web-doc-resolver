import type { SduiRuntime } from "./types";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolve a dotted path (`sidebar.open`, `providers.0.id`) against a scope object. */
export function readPath(scope: Record<string, unknown>, path: string): unknown {
  if (path === "") return scope;
  let cursor: unknown = scope;
  for (const segment of path.split(".")) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      cursor = cursor[index];
    } else if (typeof cursor === "object") {
      const record = cursor as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, segment)) return undefined;
      cursor = record[segment];
    } else {
      return undefined;
    }
  }
  return cursor;
}

function resolveList(list: unknown, runtime: SduiRuntime): unknown[] {
  return Array.isArray(list) ? list.map((item) => resolveValue(item, runtime)) : [];
}

/**
 * Resolve an SDUI expression against the runtime:
 *
 * - `{ $bind: "path" }` → state value at path
 * - `{ $action: "name", args? }` → bound action function
 * - `{ $call: "name", args? }` → helper result
 * - `{ $ref: "name" }` → runtime ref
 * - `{ $if: cond, then, else }`, `{ $and: [] }`, `{ $or: [] }`, `{ $not: v }`,
 *   `{ $eq: a, to: b }`, `{ $ne: a, to: b }`, `{ $gt: a, to: b }`,
 *   `{ $lt: a, to: b }`, `{ $includes: haystack, needle }`,
 *   `{ $length: v }`, `{ $concat: [] }`
 * - arrays and plain objects are resolved recursively
 */
export function resolveValue(value: unknown, runtime: SduiRuntime): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, runtime));
  if (!isPlainObject(value)) return value;

  if (typeof value.$bind === "string") return readPath(runtime.state ?? {}, value.$bind);

  if (typeof value.$action === "string") {
    const action = runtime.actions?.[value.$action];
    if (!action) return undefined;
    const args = resolveList(value.args, runtime);
    return (...callArgs: unknown[]) => action(...args, ...callArgs);
  }

  if (typeof value.$call === "string") {
    const helper = runtime.helpers?.[value.$call];
    if (!helper) return undefined;
    return helper(...resolveList(value.args, runtime));
  }

  if (typeof value.$ref === "string") return runtime.refs?.[value.$ref];

  if ("$if" in value) {
    return resolveValue(value.$if, runtime)
      ? resolveValue(value.then, runtime)
      : resolveValue(value.else, runtime);
  }
  if ("$and" in value) return resolveList(value.$and, runtime).every(Boolean);
  if ("$or" in value) return resolveList(value.$or, runtime).some(Boolean);
  if ("$not" in value) return !resolveValue(value.$not, runtime);
  if ("$eq" in value) {
    return resolveValue(value.$eq, runtime) === resolveValue(value.to, runtime);
  }
  if ("$ne" in value) {
    return resolveValue(value.$ne, runtime) !== resolveValue(value.to, runtime);
  }
  if ("$gt" in value) {
    return (
      (resolveValue(value.$gt, runtime) as number) >
      (resolveValue(value.to, runtime) as number)
    );
  }
  if ("$lt" in value) {
    return (
      (resolveValue(value.$lt, runtime) as number) <
      (resolveValue(value.to, runtime) as number)
    );
  }
  if ("$includes" in value) {
    const haystack = resolveValue(value.$includes, runtime);
    const needle = resolveValue(value.needle, runtime);
    if (Array.isArray(haystack)) return haystack.includes(needle);
    if (typeof haystack === "string") return haystack.includes(String(needle));
    return false;
  }
  if ("$length" in value) {
    const listValue = resolveValue(value.$length, runtime);
    return Array.isArray(listValue) || typeof listValue === "string" ? listValue.length : 0;
  }
  if ("$concat" in value) {
    return resolveList(value.$concat, runtime)
      .map((part) => (part === null || part === undefined ? "" : String(part)))
      .join("");
  }

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = resolveValue(item, runtime);
  }
  return out;
}

/** Resolve a props object, dropping undefined entries. */
export function resolveProps(
  props: Record<string, unknown> | undefined,
  runtime: SduiRuntime
): Record<string, unknown> {
  if (!props) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    const resolved = resolveValue(value, runtime);
    if (resolved !== undefined) out[key] = resolved;
  }
  return out;
}

/** Merge a runtime override on top of a base runtime (state, actions, helpers, refs). */
export function mergeRuntime(base: SduiRuntime, override?: SduiRuntime): SduiRuntime {
  if (!override) return base;
  return {
    state: { ...(base.state ?? {}), ...(override.state ?? {}) },
    actions: { ...base.actions, ...override.actions },
    helpers: { ...base.helpers, ...override.helpers },
    refs: { ...base.refs, ...override.refs },
  };
}
