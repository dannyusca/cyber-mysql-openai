#!/usr/bin/env node
// scripts/try-agent.js — prueba manual del asistente contra TU base y TU clave (lee el .env, que no se sube).
//   npm run build && node scripts/try-agent.js                 → chat interactivo
//   node scripts/try-agent.js "¿cuántas tablas hay?"            → una sola pregunta
//   AGENT_PROVIDER=gemini node scripts/try-agent.js             → fuerza Gemini (por defecto: Gemini si hay GEMINI_API_KEY)
// Datos personales: REDACT_PII=true node scripts/try-agent.js   (o REDACT_PII=mask)
// Cambios (apagados por defecto): TRY_WRITES=true TRY_WRITE_TABLES=tabla1,tabla2 node scripts/try-agent.js
require("dotenv").config();
const readline = require("readline");
const { CyberAgent } = require("../dist");

const env = (k) => String(process.env[k] || "").trim();
const list = (k) => env(k).split(",").map((s) => s.trim()).filter(Boolean);

const provider = env("AGENT_PROVIDER") || (env("GEMINI_API_KEY") ? "gemini" : "openai");
const apiKey = provider === "gemini" ? env("GEMINI_API_KEY") : env("OPENAI_API_KEY");
if (!apiKey) {
  console.error(`Falta la clave de ${provider}: agrégala al .env (${provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY"}).`);
  process.exit(1);
}
if (!env("DB_DATABASE")) {
  console.error("Falta DB_DATABASE (y DB_HOST, DB_USER, DB_PASSWORD) en el .env.");
  process.exit(1);
}

const writesOn = env("TRY_WRITES") === "true";
const agent = new CyberAgent({
  database: {
    host: env("DB_HOST") || "localhost",
    port: Number(env("DB_PORT") || 3306),
    user: env("DB_USER"),
    password: env("DB_PASSWORD"),
    database: env("DB_DATABASE"),
    ssl: env("DB_SSL") === "true",
  },
  ai: {
    provider,
    apiKey,
    model: provider === "gemini" ? env("GEMINI_MODEL") || undefined : env("OPENAI_MODEL") || undefined,
    ...(provider === "gemini" && env("GEMINI_FALLBACK_MODEL") ? { fallbackModel: env("GEMINI_FALLBACK_MODEL") } : {}),
    ...(provider === "gemini" && env("GEMINI_TIMEOUT_MS") ? { timeoutMs: Number(env("GEMINI_TIMEOUT_MS")) } : {}),
    ...(provider === "gemini" && env("GEMINI_API") ? { api: env("GEMINI_API") } : {}),
    ...(provider === "gemini" && env("GEMINI_THINKING") ? { thinkingLevel: env("GEMINI_THINKING") } : {}),
  },
  language: env("LANGUAGE") === "en" ? "en" : "es",
  access: {
    denyTables: list("DENY_TABLES"),
    denyColumns: list("DENY_COLUMNS"),
    // REDACT_PII=true (oculta columnas con datos personales) | mask (las consulta enmascaradas)
    redact: env("REDACT_PII") === "mask" ? { mode: "mask" } : env("REDACT_PII") === "true",
  },
  writes: writesOn
    ? { enabled: true, allowTables: list("TRY_WRITE_TABLES"), allowOperations: list("TRY_WRITE_OPS").length ? list("TRY_WRITE_OPS") : ["INSERT", "UPDATE"], audit: (e) => console.log(`   [audit] ${e.type} ${e.action}`) }
    : { enabled: false },
});

let conversationId;
async function ask(text) {
  const t0 = Date.now();
  try {
    const r = await agent.ask(text, { conversationId, context: { userId: "prueba" } });
    conversationId = r.conversationId;
    console.log(`\n${r.answer}\n`);
    console.log(`   modelo=${r.model} herramientas=[${r.toolsUsed.map((t) => `${t.name}${t.ok ? "" : "✗"}`).join(", ")}] tokens=${r.usage.total} (${Date.now() - t0} ms)`);
    for (const p of r.pendingActions) console.log(`   ⏳ pendiente ${p.id}: ${p.confirmPhrase ? `escribe exactamente «${p.confirmPhrase}»` : 'responde "sí" para aprobar'}`);
    for (const p of r.executedActions) console.log(`   ✅ ejecutado ${p.id}`);
  } catch (e) {
    console.error(`\n✗ ${e.message}\n`);
  }
}

(async () => {
  console.log(`Proveedor: ${provider} | Modelo: ${env(provider === "gemini" ? "GEMINI_MODEL" : "OPENAI_MODEL") || "(por defecto)"} | Base: ${env("DB_DATABASE")} | Cambios: ${writesOn ? "ACTIVADOS" : "apagados"} | PII: ${env("REDACT_PII") || "apagado"}`);
  const arg = process.argv.slice(2).join(" ").trim();
  if (arg) {
    await ask(arg);
    await agent.close();
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
  console.log('Escribe tu pregunta ("salir" para terminar).');
  rl.prompt();
  rl.on("line", async (line) => {
    const text = line.trim();
    if (["salir", "exit"].includes(text.toLowerCase())) return rl.close();
    if (text) await ask(text);
    rl.prompt();
  });
  rl.on("close", async () => {
    await agent.close();
    process.exit(0);
  });
})();
