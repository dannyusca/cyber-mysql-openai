// src/assistant/configFile.ts
// Carga la configuración del asistente desde un archivo JSON (lo que genera el wizard `cyber-mysql-openai-init`).
// Las CLAVES y la contraseña nunca van en el archivo: se leen de variables de entorno (DB_*, OPENAI_API_KEY, GEMINI_API_KEY).
import { readFileSync } from "fs";
import type { AssistantConfig, AccessConfig, ProviderConfig, RedactConfig, WritesConfig } from "./types";
import type { SchemaContext } from "../types";

/** Forma del archivo JSON: la parte de `AssistantConfig` que se puede escribir como texto. */
export interface AssistantConfigFile {
  language?: "es" | "en";
  database?: { host?: string; port?: number; user?: string; database?: string; ssl?: boolean };
  ai?: { provider?: "openai" | "gemini"; model?: string; fallbackModel?: string; timeoutMs?: number };
  context?: SchemaContext;
  access?: {
    allowTables?: string[];
    denyTables?: string[];
    denyColumns?: string[] | Record<string, string[]>;
    redact?: boolean | (Omit<RedactConfig, "patterns"> & { patterns?: Array<{ regex: string; flags?: string; replace?: string }> });
    maxRows?: number;
    timeoutSeconds?: number;
  };
  prompts?: { assistantName?: string; extraRules?: string[]; defaultPolicies?: boolean; policies?: string[]; system?: string };
  writes?: Pick<WritesConfig, "enabled" | "allowTables" | "allowOperations" | "maxAffectedRows">;
  rateLimitPerMinute?: number;
  maxRounds?: number;
  maxToolCalls?: number;
}

const FORBIDDEN_KEYS = ["password", "apiKey", "api_key", "token"];

function assertNoSecrets(value: unknown, path = ""): void {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.includes(key)) {
      throw new Error(`Config file must not contain "${path}${key}": put secrets in environment variables (.env), not in the file.`);
    }
    assertNoSecrets(child, `${path}${key}.`);
  }
}

/** Convierte el contenido (ya parseado) del archivo en un `AssistantConfig` listo para `new CyberAgent(...)`. */
export function buildConfigFromFile(file: AssistantConfigFile, env: NodeJS.ProcessEnv = process.env): AssistantConfig {
  assertNoSecrets(file);
  const get = (name: string) => String(env[name] ?? "").trim();
  const provider = file.ai?.provider ?? (get("GEMINI_API_KEY") && !get("OPENAI_API_KEY") ? "gemini" : "openai");
  const apiKey = provider === "gemini" ? get("GEMINI_API_KEY") : get("OPENAI_API_KEY");
  const ai = {
    provider,
    apiKey,
    ...(file.ai?.model ? { model: file.ai.model } : {}),
    ...(provider === "gemini" && file.ai?.fallbackModel ? { fallbackModel: file.ai.fallbackModel } : {}),
    ...(provider === "gemini" && file.ai?.timeoutMs ? { timeoutMs: file.ai.timeoutMs } : {}),
  } as ProviderConfig;

  const database = {
    host: get("DB_HOST") || file.database?.host || "localhost",
    port: Number(get("DB_PORT") || file.database?.port || 3306),
    user: get("DB_USER") || file.database?.user || "root",
    password: get("DB_PASSWORD"),
    database: get("DB_DATABASE") || file.database?.database || "",
    ...(file.database?.ssl ? { ssl: true } : {}),
  };
  if (!database.database) throw new Error("Database name is missing: set DB_DATABASE (or database.database in the config file).");

  let access: AccessConfig | undefined;
  if (file.access) {
    const { redact, ...rest } = file.access;
    access = { ...rest } as AccessConfig;
    if (redact !== undefined) {
      access.redact =
        typeof redact === "object"
          ? ({
              ...redact,
              patterns: redact.patterns?.map((p) => ({ regex: new RegExp(p.regex, p.flags), replace: p.replace })),
            } as RedactConfig)
          : redact;
    }
  }

  return {
    database,
    ai,
    language: file.language,
    context: file.context,
    access,
    prompts: file.prompts,
    writes: file.writes ? { ...file.writes } : undefined,
    rateLimitPerMinute: file.rateLimitPerMinute,
    maxRounds: file.maxRounds,
    maxToolCalls: file.maxToolCalls,
  };
}

/** Lee un archivo JSON de configuración. Las claves y la contraseña vienen del entorno. */
export function loadConfigFile(path: string, env: NodeJS.ProcessEnv = process.env): AssistantConfig {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error: any) {
    throw new Error(`Cannot read config file "${path}": ${error?.message || error}`);
  }
  let parsed: AssistantConfigFile;
  try {
    parsed = JSON.parse(raw);
  } catch (error: any) {
    throw new Error(`Config file "${path}" is not valid JSON: ${error?.message || error}`);
  }
  return buildConfigFromFile(parsed, env);
}
