import { z } from "zod";

/**
 * JSON Schema (draft 2020-12) for an SDUI page descriptor.
 *
 * This is the structural contract served by `/api/ui`.
 */
export const SDUI_PAGE_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://do-web-doc-resolver/ui/sdui-page.schema.json",
  title: "SDUIPage",
  description: "Server-driven UI page descriptor rendered by the web UI.",
  type: "object",
  required: ["id", "version", "root"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    version: { type: "integer", minimum: 1 },
    title: { type: "string" },
    state: { type: "object" },
    root: { $ref: "#/$defs/node" },
  },
  $defs: {
    expression: {
      description:
        "Literal value or expression object ($bind, $action, $call, $ref, $if, $and, $or, $not, $eq, $ne, $gt, $lt, $includes, $length, $concat).",
    },
    child: {
      oneOf: [
        { $ref: "#/$defs/node" },
        { type: ["string", "number", "boolean", "null"] },
      ],
    },
    node: {
      type: "object",
      properties: {
        when: { $ref: "#/$defs/expression" },
        el: { type: "string" },
        props: { type: "object" },
        c: { type: "string" },
        slots: { type: "object" },
        each: { $ref: "#/$defs/expression" },
        as: { type: "string" },
        text: { $ref: "#/$defs/expression" },
        fragment: {
          type: "array",
          items: { $ref: "#/$defs/child" },
        },
        children: {
          type: "array",
          items: { $ref: "#/$defs/child" },
        },
      },
      anyOf: [
        { required: ["el"] },
        { required: ["c"] },
        { required: ["each"] },
        { required: ["text"] },
        { required: ["fragment"] },
      ],
    },
  },
} as const;

const nodeSchema = z.object({
  el: z.string().optional(),
  c: z.string().optional(),
  each: z.unknown().optional(),
  as: z.string().optional(),
  text: z.unknown().optional(),
  fragment: z.array(z.unknown()).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  slots: z.record(z.string(), z.unknown()).optional(),
  children: z.array(z.unknown()).optional(),
  when: z.unknown().optional(),
});

export const SduiPageSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  title: z.string().optional(),
  state: z.record(z.string(), z.unknown()).optional(),
  root: nodeSchema,
});

/** Validate an arbitrary value as an SDUI page descriptor. */
export function validateSduiPage(data: unknown) {
  return SduiPageSchema.safeParse(data);
}
