#!/usr/bin/env node
// scripts/eval-agent.js — evalúa el asistente con TUS preguntas contra TU base (lee el .env).
// Sirve para madurar prompts/contexto con datos: cada cambio se mide contra las mismas preguntas.
//
//   npm run build
//   node scripts/eval-agent.js                          → usa scripts/evals.local.json (no se sube)
//   node scripts/eval-agent.js mis-evals.json --only ventas
//   node scripts/eval-agent.js cyber-agent.evals.json --config cyber-agent.config.json   (archivos del wizard)
//
// Formato del archivo (ver scripts/evals.example.json):
//   [{ "name": "total ventas", "question": "¿Cuántas ventas hay?",
//      "truthSql": "SELECT COUNT(*) n FROM sales",      // la respuesta correcta, calculada por SQL
//      "mustContain": ["ventas"], "mustNotContain": ["no puedo"], "maxTools": 2 }]
// Un caso PASA si la respuesta contiene todos los valores de truthSql (números y textos de las primeras filas)
// y cumple mustContain / mustNotContain / maxTools. Sale con código 1 si algún caso falla.
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const { CyberAgent, loadConfigFile } = require("../dist");

const env = (k) => String(process.env[k] || "").trim();
const list = (k) => env(k).split(",").map((s) => s.trim()).filter(Boolean);
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
// --config cyber-agent.config.json: usa el archivo que generó `cyber-mysql-openai-init` (las claves siguen en .env)
const configPath = args.includes("--config") ? args[args.indexOf("--config") + 1] : null;
const file = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--only" && args[i - 1] !== "--config") || path.join(__dirname, "evals.local.json");
if (!fs.existsSync(file)) {
  console.error(`No existe ${file}. Copia scripts/evals.example.json a scripts/evals.local.json y adáptalo.`);
  process.exit(1);
}
const cases = JSON.parse(fs.readFileSync(file, "utf8")).filter((c) => !only || c.name.toLowerCase().includes(only.toLowerCase()));

const provider = env("AGENT_PROVIDER") || (env("GEMINI_API_KEY") ? "gemini" : "openai");
const dbConfig = { host: env("DB_HOST") || "localhost", port: Number(env("DB_PORT") || 3306), user: env("DB_USER"), password: env("DB_PASSWORD"), database: env("DB_DATABASE") };
const agent = new CyberAgent(configPath ? { ...loadConfigFile(configPath), rateLimitPerMinute: 0 } : {
  database: dbConfig,
  ai: { provider, apiKey: provider === "gemini" ? env("GEMINI_API_KEY") : env("OPENAI_API_KEY"), model: (provider === "gemini" ? env("GEMINI_MODEL") : env("OPENAI_MODEL")) || undefined, ...(provider === "gemini" && env("GEMINI_TIMEOUT_MS") ? { timeoutMs: Number(env("GEMINI_TIMEOUT_MS")) } : {}) },
  language: env("LANGUAGE") === "en" ? "en" : "es",
  access: { denyTables: list("DENY_TABLES"), denyColumns: list("DENY_COLUMNS"), redact: env("REDACT_PII") === "mask" ? { mode: "mask" } : env("REDACT_PII") === "true" },
  rateLimitPerMinute: 0,
});

// números que aparecen en un texto, tolerando 1.234,56 / 1,234.56 / 1234.56 / 5.363
function numbersIn(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\d[\d.,]*/g)) {
    const raw = m[0].replace(/[.,]+$/, "");
    const asDecimal = raw.includes(",") && raw.includes(".") ? (raw.lastIndexOf(",") > raw.lastIndexOf(".") ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(/,/g, "")) : raw.replace(",", ".");
    const asThousands = raw.replace(/[.,]/g, "");
    for (const v of [asDecimal, asThousands]) if (v !== "" && !Number.isNaN(Number(v))) out.add(Number(v));
  }
  return out;
}
const close = (a, b) => Math.abs(a - b) <= Math.max(0.005, Math.abs(b) * 1e-9);

async function truth(sql) {
  const c = await mysql.createConnection(dbConfig); // conexión nueva por caso: las largas se cierran por inactividad
  try { const [rows] = await c.query(sql); return rows.slice(0, 10); } finally { await c.end(); }
}

(async () => {
  console.log(`Proveedor: ${provider} | Modelo: ${(provider === "gemini" ? env("GEMINI_MODEL") : env("OPENAI_MODEL")) || "(por defecto)"} | Casos: ${cases.length}\n`);
  let passed = 0;
  for (const c of cases) {
    const t0 = Date.now();
    const problems = [];
    let r = null;
    try { r = await agent.ask(c.question); } catch (e) { problems.push(`error: ${e.message}`); }
    if (r) {
      const answer = r.answer;
      const lower = answer.toLowerCase();
      if (c.truthSql) {
        try {
          const rows = await truth(c.truthSql);
          const nums = numbersIn(answer);
          for (const row of rows) for (const v of Object.values(row)) {
            if (v === null || v === undefined) continue;
            if (typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)))) {
              const n = Number(v);
              if (![...nums].some((x) => close(x, n) || close(x, Math.round(n)))) problems.push(`falta el número ${v}`);
            } else if (typeof v === "string" && !lower.includes(v.toLowerCase())) problems.push(`falta el texto "${v}"`);
          }
        } catch (e) { problems.push(`truthSql falló: ${e.message}`); }
      }
      for (const s of c.mustContain || []) if (!lower.includes(String(s).toLowerCase())) problems.push(`debe contener "${s}"`);
      for (const s of c.mustNotContain || []) if (new RegExp(s, "i").test(answer)) problems.push(`no debe contener /${s}/`);
      if (c.maxTools && r.toolsUsed.length > c.maxTools) problems.push(`usó ${r.toolsUsed.length} herramientas (máx ${c.maxTools})`);
      if (r.toolsUsed.some((t) => !t.ok)) problems.push(`${r.toolsUsed.filter((t) => !t.ok).length} herramienta(s) fallaron`);
    }
    const ok = problems.length === 0;
    if (ok) passed++;
    console.log(`${ok ? "✅" : "❌"} ${c.name}  [${r ? r.toolsUsed.map((t) => t.name).join(",") : "-"}] ${r ? r.usage.total + " tok" : ""} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    for (const p of problems) console.log(`     - ${p}`);
    if (!ok && r) console.log(`     respuesta: ${r.answer.replace(/\s+/g, " ").slice(0, 220)}`);
  }
  console.log(`\n${passed}/${cases.length} casos pasan`);
  await agent.close();
  process.exit(passed === cases.length ? 0 : 1);
})();
