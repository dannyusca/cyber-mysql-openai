#!/usr/bin/env node
// src/cli/mcp.ts
// Servidor MCP listo para usar: `npx -p cyber-mysql-openai cyber-mysql-openai-mcp` (stdio) o con --http.
// Configuración por variables de entorno (ver README). Nunca imprime en stdout: lo usa el protocolo.
import { CyberAgent } from "../assistant/agent";
import { CyberMcpServer } from "../assistant/mcpTransport";
import { loadConfigFile } from "../assistant/configFile";
import type { AssistantConfig, ProviderConfig } from "../assistant/types";

const env = (name: string) => String(process.env[name] ?? "").trim();
const list = (name: string) => env(name).split(",").map((s) => s.trim()).filter(Boolean);
const flag = (name: string) => ["1", "true", "yes", "on"].includes(env(name).toLowerCase());

function fail(message: string): never {
  console.error(`cyber-mysql-openai-mcp: ${message}`);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const http = args.includes("--http");
  if (args.includes("--help") || args.includes("-h")) {
    console.error(
      "Usage: cyber-mysql-openai-mcp [--http] [--config cyber-agent.config.json]\n" +
        "  --config reads the JSON made by cyber-mysql-openai-init (secrets still come from env: DB_PASSWORD, *_API_KEY)\n" +
        "Env: DB_HOST DB_PORT DB_USER DB_PASSWORD DB_DATABASE | ALLOW_TABLES DENY_TABLES DENY_COLUMNS REDACT_PII=true|mask\n" +
        "     MCP_WRITES=true MCP_WRITE_TABLES=a,b | MCP_TOKEN (http) MCP_PORT MCP_HOST\n" +
        "     OPENAI_API_KEY or GEMINI_API_KEY (only needed for chat; MCP tools do not call an AI)",
    );
    return;
  }
  const configIndex = args.indexOf("--config");
  const configPath = configIndex >= 0 ? args[configIndex + 1] : "";
  if (configIndex >= 0 && !configPath) fail("--config needs a file path");
  if (!configPath && !env("DB_DATABASE")) fail("DB_DATABASE is required (see --help)");

  // El servidor MCP no llama a ninguna IA: el cliente MCP trae la suya. La clave es opcional.
  const ai: ProviderConfig = env("GEMINI_API_KEY") && !env("OPENAI_API_KEY")
    ? { provider: "gemini", apiKey: env("GEMINI_API_KEY") }
    : { provider: "openai", apiKey: env("OPENAI_API_KEY") || "unused" };

  const fromFile: AssistantConfig | undefined = configPath ? loadConfigFile(configPath) : undefined;
  const writesOn = fromFile ? Boolean(fromFile.writes?.enabled) : flag("MCP_WRITES");
  const config: AssistantConfig = fromFile ?? {
    database: {
      host: env("DB_HOST") || "localhost",
      port: Number(env("DB_PORT") || 3306),
      user: env("DB_USER") || "root",
      password: env("DB_PASSWORD"),
      database: env("DB_DATABASE"),
    },
    ai,
    language: env("LANGUAGE") === "es" ? "es" : "en",
    access: {
      allowTables: list("ALLOW_TABLES").length ? list("ALLOW_TABLES") : undefined,
      denyTables: list("DENY_TABLES"),
      denyColumns: list("DENY_COLUMNS"),
      // REDACT_PII=true (oculta columnas sensibles) | mask (las consulta enmascaradas)
      redact: env("REDACT_PII") === "mask" ? { mode: "mask" as const } : flag("REDACT_PII"),
    },
    writes: writesOn
      ? { enabled: true, allowTables: list("MCP_WRITE_TABLES"), allowOperations: (list("MCP_WRITE_OPS").length ? list("MCP_WRITE_OPS") : ["INSERT", "UPDATE"]) as any }
      : { enabled: false },
  };

  const agent = new CyberAgent(config);
  const mcp = new CyberMcpServer(agent, {
    exposeWrites: writesOn,
    authToken: env("MCP_TOKEN") || undefined,
  });

  if (http) {
    if (!env("MCP_TOKEN") && env("MCP_HOST") && !["127.0.0.1", "localhost"].includes(env("MCP_HOST"))) fail("MCP_TOKEN is required to listen outside localhost");
    const mcpLocal = env("MCP_TOKEN") ? mcp : new CyberMcpServer(agent, { exposeWrites: writesOn, allowUnauthenticated: true });
    const server = await mcpLocal.listen(Number(env("MCP_PORT") || 3333), env("MCP_HOST") || "127.0.0.1");
    console.error(`cyber-mysql-openai-mcp listening on ${JSON.stringify(server.address())} (/mcp)`);
  } else {
    await mcp.serveStdio();
  }
}

main().catch((error) => fail(error?.message || String(error)));
