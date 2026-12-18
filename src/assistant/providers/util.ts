// src/assistant/providers/util.ts
export const positiveInt = (value: unknown, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Quita `$schema` del JSON Schema de una herramienta MCP. */
export const cleanSchema = (schema: Record<string, any> | undefined) => {
  const { $schema, ...rest } = schema || { type: "object", properties: {} };
  void $schema;
  return rest;
};
