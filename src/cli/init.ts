#!/usr/bin/env node
// src/cli/init.ts
// Wizard de configuración: `npx -p cyber-mysql-openai cyber-mysql-openai-init`
// Hace preguntas sobre tu negocio y genera la configuración (JSON o TS), un .env de ejemplo y un ASISTENTE.md.
// No pide ni guarda claves. Con --analyze lee SOLO metadatos de la base (nombres de tablas y columnas).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { createInterface } from "readline";
import {
  MODEL_CATALOG, TEMPLATES, TEMPLATE_IDS, analyzeSchema, defaultAnswers, defaultModel, normalizeAnswers, planFiles,
  type InitAnswers, type Lang, type SchemaAnalysis, type SchemaColumn, type TemplateId, type WriteOp,
} from "./initCore";

const HELP = `cyber-mysql-openai-init — asistente de configuración / configuration wizard

Usage:
  npx -p cyber-mysql-openai cyber-mysql-openai-init [options]

Options:
  --format ts|json      Config format (asked if omitted)
  --lang es|en          Language of the wizard and generated files
  --template <id>       ${TEMPLATE_IDS.join(" | ")}
  --out <dir>           Output folder (default: current)
  --analyze             Read table/column NAMES from the database (DB_* in .env) to suggest what to hide/document
  --answers <file.json> Non-interactive: take the answers from a JSON file
  --yes                 Do not ask anything (use defaults + --answers)
  --force               Overwrite existing files
  -h, --help            Show this help
`;

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function readSchemaNames(): Promise<SchemaColumn[]> {
  try {
    (await import("dotenv")).config();
  } catch {
    /* dotenv es opcional aquí */
  }
  const env = (n: string) => String(process.env[n] ?? "").trim();
  if (!env("DB_DATABASE")) throw new Error("--analyze needs DB_HOST, DB_USER, DB_PASSWORD and DB_DATABASE in the environment or .env");
  const mysql = await import("mysql2/promise");
  const conn = await mysql.createConnection({
    host: env("DB_HOST") || "localhost",
    port: Number(env("DB_PORT") || 3306),
    user: env("DB_USER"),
    password: env("DB_PASSWORD"),
    database: env("DB_DATABASE"),
    connectTimeout: 10000,
  });
  try {
    const [rows] = await conn.query(
      `SELECT c.table_name AS tbl, c.column_name AS col
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = DATABASE() AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name, c.ordinal_position`,
    );
    return (rows as any[]).map((r) => ({ table: String(r.tbl ?? r.TABLE_NAME), column: String(r.col ?? r.COLUMN_NAME) }));
  } finally {
    await conn.end();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(HELP);
    return;
  }
  const out = resolve(flagValue(args, "--out") || process.cwd());
  const force = args.includes("--force");
  const yes = args.includes("--yes");
  const answersFile = flagValue(args, "--answers");

  let provided: Partial<InitAnswers> = {};
  if (answersFile) provided = JSON.parse(readFileSync(answersFile, "utf8"));
  if (flagValue(args, "--format")) provided.format = flagValue(args, "--format") as any;
  if (flagValue(args, "--lang")) provided.language = flagValue(args, "--lang") as any;
  if (flagValue(args, "--template")) provided.template = flagValue(args, "--template") as any;

  let analysis: SchemaAnalysis | undefined;
  if (args.includes("--analyze")) analysis = analyzeSchema(await readSchemaNames());

  let answers: InitAnswers;
  if (yes || answersFile) {
    answers = normalizeAnswers(provided);
    if (analysis && !provided.denyTables) answers.denyTables = analysis.technicalTables;
  } else {
    answers = await interview(provided, analysis);
  }

  const files = planFiles(answers, analysis);
  mkdirSync(out, { recursive: true });
  const L = (es: string, en: string) => (answers.language === "es" ? es : en);
  console.log("");
  for (const file of files) {
    const target = join(out, file.path);
    if (existsSync(target) && !force) {
      console.log(`  ${L("omitido (ya existe, usa --force)", "skipped (exists, use --force)")}: ${file.path}`);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, "utf8");
    console.log(`  ${L("creado", "created")}: ${file.path}`);
  }
  console.log(`\n${L("Listo. Abre ASISTENTE.md: ahí está lo que falta para que responda mejor.", "Done. Open ASISTENTE.md: it lists what is left to improve the answers.")}`);
  console.log(L("Recuerda: las claves van en .env (no se escribieron en ningún archivo generado).", "Remember: secrets belong in .env (none were written to the generated files)."));
}

async function interview(provided: Partial<InitAnswers>, analysis?: SchemaAnalysis): Promise<InitAnswers> {
  // Cola de líneas propia: funciona igual con teclado y con entrada por pipe (las líneas no se pierden).
  const rl = createInterface({ input: process.stdin });
  const queue: string[] = [];
  const waiting: Array<(line: string | null) => void> = [];
  let closed = false;
  rl.on("line", (line) => (waiting.length ? waiting.shift()!(line) : queue.push(line)));
  rl.on("close", () => {
    closed = true;
    waiting.splice(0).forEach((w) => w(null));
  });
  const nextLine = (): Promise<string | null> =>
    queue.length ? Promise.resolve(queue.shift()!) : closed ? Promise.resolve(null) : new Promise((resolve) => waiting.push(resolve));
  const say = (text = "") => console.log(text);
  const ask = async (question: string, fallback = ""): Promise<string> => {
    process.stdout.write(`${question}${fallback ? ` [${fallback}]` : ""}: `);
    const line = await nextLine();
    if (line === null) process.stdout.write("\n"); // fin de la entrada: se usan los valores por defecto
    return (line ?? "").trim() || fallback;
  };
  const choose = async <T extends string>(question: string, options: Array<{ value: T; label: string }>, fallback: T): Promise<T> => {
    say(question);
    options.forEach((o, i) => say(`  ${i + 1}) ${o.label}`));
    const raw = await ask("#", String(options.findIndex((o) => o.value === fallback) + 1));
    return options[Number(raw) - 1]?.value ?? options.find((o) => o.value === raw)?.value ?? fallback;
  };
  const yesNo = async (question: string, fallback: boolean, lang: Lang): Promise<boolean> => {
    const yn = lang === "es" ? "s/n" : "y/n";
    const raw = (await ask(`${question} (${yn})`, fallback ? (lang === "es" ? "s" : "y") : "n")).toLowerCase();
    return ["s", "si", "sí", "y", "yes"].includes(raw);
  };
  const list = async (question: string, fallback: string[] = []): Promise<string[]> =>
    (await ask(question, fallback.join(", "))).split(",").map((s) => s.trim()).filter(Boolean);

  try {
    const language = (await choose<Lang>("Idioma / Language", [{ value: "es", label: "Español" }, { value: "en", label: "English" }], provided.language || "es")) as Lang;
    const L = (es: string, en: string) => (language === "es" ? es : en);
    const a = defaultAnswers("generic", language);

    say(`\n${L("Este wizard genera tu configuración. No te pedirá claves de API ni contraseñas.", "This wizard generates your configuration. It will not ask for API keys or passwords.")}\n`);
    a.format = await choose<"ts" | "json">(L("Formato de la configuración", "Configuration format"), [
      { value: "json", label: L("JSON (sin código; sirve para el CLI MCP y para `loadConfigFile`)", "JSON (no code; works with the MCP CLI and `loadConfigFile`)") },
      { value: "ts", label: L("TypeScript (puedes añadir funciones: authorize, audit, views…)", "TypeScript (lets you add functions: authorize, audit, views…)") },
    ], provided.format || "json");

    a.template = await choose<TemplateId>(L("¿Qué tipo de negocio es?", "What kind of business is it?"), TEMPLATE_IDS.map((id) => ({ value: id, label: TEMPLATES[id].label[language] })), provided.template || "generic");
    const tpl = TEMPLATES[a.template];
    a.redact = tpl.redact;
    a.rules = [];

    say(`\n${L("— Sobre tu negocio —", "— About your business —")}`);
    tpl.hints[language].forEach((h) => say(`  · ${h}`));
    a.assistantName = (await ask(L("Nombre del asistente (opcional, ej. 'el asistente de Acme')", "Assistant name (optional, e.g. 'the Acme assistant')"))) || undefined;
    a.businessDescription = await ask(L("Describe en 1-2 frases qué hace el negocio, la moneda y si los montos incluyen impuestos", "Describe in 1-2 sentences what the business does, the currency and whether amounts include tax"));

    say(`\n${L("Glosario: palabras de tu equipo que no son nombres de columna (ej. margen = columna benefit). Enter vacío para terminar.", "Glossary: your team's words that are not column names (e.g. margin = column benefit). Empty line to finish.")}`);
    for (;;) {
      const term = await ask(L("Término", "Term"));
      if (!term) break;
      const meaning = await ask(L(`¿Qué significa "${term}" en tus datos?`, `What does "${term}" mean in your data?`));
      if (meaning) a.glossary.push({ term, meaning });
    }

    const suggested = tpl.rules[language];
    for (const rule of suggested) if (await yesNo(L(`¿Aplica esta regla? "${rule}"`, `Does this rule apply? "${rule}"`), true, language)) a.rules.push(rule);
    say(L("Reglas propias (ej. 'Las filas con deleted_at no cuentan'). Enter vacío para terminar.", "Your own rules (e.g. 'Rows with deleted_at do not count'). Empty line to finish."));
    for (;;) {
      const rule = await ask(L("Regla", "Rule"));
      if (!rule) break;
      a.rules.push(rule);
    }

    if (analysis) {
      say(`\n${L(`Análisis de la base: ${analysis.tableCount} tablas, ${analysis.columnCount} columnas (solo nombres).`, `Database analysis: ${analysis.tableCount} tables, ${analysis.columnCount} columns (names only).`)}`);
      if (analysis.technicalTables.length && await yesNo(L(`¿Ocultar tablas técnicas (${analysis.technicalTables.join(", ")})?`, `Hide technical tables (${analysis.technicalTables.join(", ")})?`), true, language)) a.denyTables = analysis.technicalTables;
      const pii = Object.entries(analysis.piiColumns);
      if (pii.length) {
        say(L("Columnas que parecen datos personales:", "Columns that look like personal data:"));
        pii.slice(0, 10).forEach(([t, cols]) => say(`  · ${t}: ${cols.join(", ")}`));
        if (a.redact === "off" && await yesNo(L("¿Activar la protección de datos personales?", "Enable personal-data protection?"), true, language)) a.redact = "hide";
      }
      const status = analysis.statusColumns.slice(0, 8);
      if (status.length) {
        say(`\n${L("Columnas de estado/tipo: explica sus códigos (Enter para saltar).", "Status/type columns: explain their codes (Enter to skip).")}`);
        for (const s of status) {
          const meaning = await ask(`${s.table}.${s.column}`);
          if (meaning) a.statusColumns.push({ ...s, meaning });
        }
      }
    }

    say(`\n${L("— Privacidad y acceso —", "— Privacy and access —")}`);
    a.denyTables = [...new Set([...a.denyTables, ...(await list(L("Tablas que el asistente NO debe ver (separadas por coma)", "Tables the assistant must NOT see (comma-separated)"), a.denyTables))])];
    a.denyColumns = await list(L("Columnas que NO debe ver (ej. password_hash, token)", "Columns it must NOT see (e.g. password_hash, token)"));
    a.redact = await choose<"off" | "hide" | "mask">(L("Datos personales (correos, teléfonos, nombres…)", "Personal data (emails, phones, names…)"), [
      { value: "hide", label: L("Ocultar columnas sensibles (recomendado)", "Hide sensitive columns (recommended)") },
      { value: "mask", label: L("Permitir consultarlas, pero enmascaradas", "Allow querying them, but masked") },
      { value: "off", label: L("Sin protección", "No protection") },
    ], a.redact);

    say(`\n${L("— Modelo de IA —", "— AI model —")}`);
    a.provider = await choose<"openai" | "gemini">(L("Proveedor", "Provider"), [
      { value: "gemini", label: "Gemini (Google AI Studio)" },
      { value: "openai", label: "OpenAI" },
    ], provided.provider || "gemini");
    const models = MODEL_CATALOG[a.provider];
    const model = await choose<string>(L("Modelo", "Model"), models.map((m) => ({ value: m.id, label: `${m.id} — ${m.note[language]}` })), defaultModel(a.provider));
    a.model = model;

    say(`\n${L("— Preguntas frecuentes (suben mucho la precisión y sirven de evaluación) —", "— Frequent questions (they raise accuracy a lot and double as evaluation) —")}`);
    say(L("Escribe una pregunta real y, si la tienes, su SQL correcto. Enter vacío para terminar.", "Type a real question and, if you have it, its correct SQL. Empty line to finish."));
    for (;;) {
      const question = await ask(L("Pregunta", "Question"));
      if (!question) break;
      const sql = await ask(L("SQL correcto (opcional)", "Correct SQL (optional)"));
      a.faqs.push({ question, sql: sql || undefined });
    }

    say(`\n${L("— Cambios en la base (apagado por defecto) —", "— Database changes (off by default) —")}`);
    if (await yesNo(L("¿Quieres que el asistente pueda PROPONER cambios (INSERT/UPDATE) con tu aprobación?", "Should the assistant be able to PROPOSE changes (INSERT/UPDATE) with your approval?"), false, language)) {
      const tables = await list(L("Tablas donde se permite escribir (separadas por coma)", "Tables where writing is allowed (comma-separated)"));
      if (tables.length) {
        const ops = await list(L("Operaciones permitidas", "Allowed operations"), ["INSERT", "UPDATE"]);
        a.writes = { enabled: true, tables, operations: ops.map((o) => o.toUpperCase()).filter((o): o is WriteOp => ["INSERT", "UPDATE", "DELETE"].includes(o)) };
      }
    }
    return normalizeAnswers(a);
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error(`cyber-mysql-openai-init: ${error?.message || error}`);
  process.exit(1);
});
