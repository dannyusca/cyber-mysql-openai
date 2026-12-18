// src/cli/initCore.ts
// Lógica pura del wizard `cyber-mysql-openai-init` (sin entrada/salida): plantillas, análisis de esquema
// y generación de archivos. Separada del CLI para poder probarla.
import { Redactor } from "../assistant/redact";
import type { AssistantConfigFile } from "../assistant/configFile";

export type Lang = "es" | "en";
export type TemplateId = "generic" | "retail" | "restaurant" | "clinic" | "saas";
export type WriteOp = "INSERT" | "UPDATE" | "DELETE";

export interface InitAnswers {
  format: "ts" | "json";
  language: Lang;
  template: TemplateId;
  assistantName?: string;
  businessDescription: string;
  glossary: Array<{ term: string; meaning: string }>;
  statusColumns: Array<{ table: string; column: string; meaning: string }>;
  rules: string[];
  faqs: Array<{ question: string; sql?: string }>;
  denyTables: string[];
  denyColumns: string[];
  redact: "off" | "hide" | "mask";
  provider: "openai" | "gemini";
  model?: string;
  writes: { enabled: boolean; tables: string[]; operations: WriteOp[] };
}

// ---------------------------------------------------------------- Modelos

export interface ModelInfo {
  id: string;
  note: Record<Lang, string>;
}

/** Modelos recomendados por proveedor (el primero es el valor por defecto de la librería). */
export const MODEL_CATALOG: Record<"openai" | "gemini", ModelInfo[]> = {
  openai: [
    { id: "gpt-4.1-mini", note: { es: "Por defecto: buen equilibrio entre precio y calidad.", en: "Default: good price/quality balance." } },
    { id: "gpt-4.1", note: { es: "Más preciso en preguntas complejas; más caro.", en: "More accurate on complex questions; pricier." } },
  ],
  gemini: [
    { id: "gemini-3.5-flash-lite", note: { es: "Por defecto: ~2 s por llamada en nuestras pruebas.", en: "Default: ~2 s per call in our tests." } },
    { id: "gemini-3.6-flash", note: { es: "Más preciso, ~17 s por llamada.", en: "More accurate, ~17 s per call." } },
  ],
};

// -------------------------------------------------------------- Plantillas

export interface Template {
  id: TemplateId;
  label: Record<Lang, string>;
  /** Preguntas guía para escribir la descripción y el glosario. */
  hints: Record<Lang, string[]>;
  /** Reglas sugeridas (el usuario decide si las usa). */
  rules: Record<Lang, string[]>;
  /** Protección de datos personales recomendada. */
  redact: "off" | "hide";
}

export const TEMPLATES: Record<TemplateId, Template> = {
  generic: {
    id: "generic",
    label: { es: "Otro / genérico", en: "Other / generic" },
    hints: {
      es: ["¿Qué hace el negocio?", "¿En qué moneda y zona horaria trabaja?", "¿Qué palabras usa tu equipo que no coinciden con los nombres de columnas?"],
      en: ["What does the business do?", "Which currency and timezone does it use?", "Which words does your team use that do not match column names?"],
    },
    rules: { es: [], en: [] },
    redact: "off",
  },
  retail: {
    id: "retail",
    label: { es: "Comercio / tienda / ventas", en: "Retail / store / sales" },
    hints: {
      es: ["¿Los montos incluyen impuestos?", "¿Qué estados tiene una venta (pagada, anulada…)?", "¿Qué significa 'margen' o 'ganancia' en tus tablas?"],
      en: ["Do amounts include tax?", "Which statuses can a sale have (paid, voided…)?", "What do 'margin' or 'profit' mean in your tables?"],
    },
    rules: {
      es: ["Las ventas anuladas o canceladas no cuentan en los totales de ventas."],
      en: ["Voided or cancelled sales do not count in sales totals."],
    },
    redact: "hide",
  },
  restaurant: {
    id: "restaurant",
    label: { es: "Restaurante / delivery", en: "Restaurant / delivery", },
    hints: {
      es: ["¿Qué estados tiene un pedido o comanda?", "¿La propina o el envío están dentro del total?", "¿Cómo se distinguen mesa, llevar y domicilio?"],
      en: ["Which statuses can an order have?", "Are tips or delivery fees inside the total?", "How do dine-in, takeaway and delivery differ?"],
    },
    rules: {
      es: ["Los pedidos cancelados no cuentan en los totales."],
      en: ["Cancelled orders do not count in totals."],
    },
    redact: "hide",
  },
  clinic: {
    id: "clinic",
    label: { es: "Clínica / salud", en: "Clinic / healthcare" },
    hints: {
      es: ["¿Qué estados tiene una cita?", "¿Qué tablas contienen datos clínicos?", "¿Qué métricas se reportan (citas atendidas, ausentismo…)?"],
      en: ["Which statuses can an appointment have?", "Which tables hold clinical data?", "Which metrics do you report (attended, no-shows…)?"],
    },
    rules: {
      es: ["Responde con cifras agregadas; no describas a una persona identificable ni su información clínica."],
      en: ["Answer with aggregated figures; never describe an identifiable person or their clinical information."],
    },
    redact: "hide",
  },
  saas: {
    id: "saas",
    label: { es: "SaaS / aplicación con usuarios", en: "SaaS / app with users" },
    hints: {
      es: ["¿Cómo defines un usuario activo?", "¿Cómo se calculan ingresos recurrentes o planes?", "¿Existe una marca de cuentas de prueba o internas?"],
      en: ["How do you define an active user?", "How are recurring revenue or plans computed?", "Is there a flag for test or internal accounts?"],
    },
    rules: {
      es: ["Excluye de las métricas las cuentas de prueba o internas, si hay una marca para identificarlas."],
      en: ["Exclude test or internal accounts from metrics when a flag identifies them."],
    },
    redact: "hide",
  },
};

export const TEMPLATE_IDS = Object.keys(TEMPLATES) as TemplateId[];

// ---------------------------------------------------------------- Análisis

export interface SchemaColumn {
  table: string;
  column: string;
}

export interface SchemaAnalysis {
  tableCount: number;
  columnCount: number;
  /** Tablas que parecen técnicas (migraciones, sesiones, tokens…): candidatas a `denyTables`. */
  technicalTables: string[];
  /** Columnas que parecen datos personales o secretos, por tabla. */
  piiColumns: Record<string, string[]>;
  /** Columnas tipo estado/tipo/etapa cuyos códigos conviene documentar. */
  statusColumns: SchemaColumn[];
}

const TECHNICAL_TABLE = /^(migrations?|knex_migrations.*|schema_migrations|sessions?|failed_jobs|jobs|job_batches|password_resets?|password_reset_tokens|personal_access_tokens|api_keys?|oauth_.*|cache|cache_locks|telescope_.*|audit_?logs?|logs?)$/i;
const STATUS_COLUMN = /(^|_)(status|state|estado|type|tipo|stage|etapa)(_id)?$/i;

export function analyzeSchema(columns: SchemaColumn[]): SchemaAnalysis {
  const redactor = new Redactor();
  const tables = new Set<string>();
  const piiColumns: Record<string, string[]> = {};
  const statusColumns: SchemaColumn[] = [];
  for (const { table, column } of columns) {
    tables.add(table);
    if (redactor.isPiiColumn(column)) (piiColumns[table] ||= []).push(column);
    if (STATUS_COLUMN.test(column)) statusColumns.push({ table, column });
  }
  return {
    tableCount: tables.size,
    columnCount: columns.length,
    technicalTables: [...tables].filter((t) => TECHNICAL_TABLE.test(t)).sort(),
    piiColumns,
    statusColumns,
  };
}

// ----------------------------------------------------------- Respuestas

export function defaultAnswers(template: TemplateId = "generic", language: Lang = "es"): InitAnswers {
  const tpl = TEMPLATES[template];
  return {
    format: "json",
    language,
    template,
    businessDescription: "",
    glossary: [],
    statusColumns: [],
    rules: [...tpl.rules[language]],
    faqs: [],
    denyTables: [],
    denyColumns: [],
    redact: tpl.redact,
    provider: "gemini",
    writes: { enabled: false, tables: [], operations: ["INSERT", "UPDATE"] },
  };
}

/** Completa y valida unas respuestas parciales (por ejemplo, las de `--answers archivo.json`). */
export function normalizeAnswers(partial: Partial<InitAnswers>): InitAnswers {
  const template = partial.template && TEMPLATES[partial.template] ? partial.template : "generic";
  const language: Lang = partial.language === "en" ? "en" : "es";
  const base = defaultAnswers(template, language);
  const merged: InitAnswers = {
    ...base,
    ...partial,
    template,
    language,
    format: partial.format === "ts" ? "ts" : "json",
    provider: partial.provider === "openai" ? "openai" : "gemini",
    redact: partial.redact === "mask" || partial.redact === "off" || partial.redact === "hide" ? partial.redact : base.redact,
    writes: { ...base.writes, ...(partial.writes || {}) },
  };
  const clean = (list: string[] | undefined) => (list || []).map((s) => String(s).trim()).filter(Boolean);
  merged.rules = clean(merged.rules);
  merged.denyTables = clean(merged.denyTables);
  merged.denyColumns = clean(merged.denyColumns);
  merged.businessDescription = String(merged.businessDescription || "").trim();
  merged.glossary = (merged.glossary || []).filter((g) => g?.term && g?.meaning);
  merged.statusColumns = (merged.statusColumns || []).filter((s) => s?.table && s?.column && s?.meaning);
  merged.faqs = (merged.faqs || []).filter((f) => f?.question);
  merged.writes.tables = clean(merged.writes.tables);
  if (!merged.writes.tables.length) merged.writes.enabled = false; // sin tablas permitidas no hay escrituras
  return merged;
}

// ------------------------------------------------------------ Generación

export function defaultModel(provider: "openai" | "gemini"): string {
  return MODEL_CATALOG[provider][0].id;
}

/** El contenido del archivo de configuración (sin secretos). */
export function buildConfigFile(a: InitAnswers): AssistantConfigFile {
  const tables: Record<string, { description?: string; columns: Record<string, string> }> = {};
  for (const s of a.statusColumns) {
    (tables[s.table] ||= { columns: {} }).columns[s.column] = s.meaning;
  }
  const customInstructions = [
    ...a.rules,
    ...a.glossary.map((g) => (a.language === "es" ? `En este negocio, "${g.term}" significa: ${g.meaning}.` : `In this business, "${g.term}" means: ${g.meaning}.`)),
  ];
  const examples = a.faqs.filter((f) => f.sql?.trim()).map((f) => ({ question: f.question, sql: String(f.sql).trim() }));

  const file: AssistantConfigFile = {
    language: a.language,
    ai: { provider: a.provider, model: a.model || defaultModel(a.provider) },
    context: {
      ...(a.businessDescription ? { businessDescription: a.businessDescription } : {}),
      ...(Object.keys(tables).length ? { tables } : {}),
      ...(examples.length ? { examples } : {}),
      ...(customInstructions.length ? { customInstructions } : {}),
      responseStyle: "concise",
    },
  };
  const access: NonNullable<AssistantConfigFile["access"]> = {};
  if (a.denyTables.length) access.denyTables = a.denyTables;
  if (a.denyColumns.length) access.denyColumns = a.denyColumns;
  if (a.redact !== "off") access.redact = a.redact === "mask" ? { mode: "mask" } : true;
  if (Object.keys(access).length) file.access = access;
  if (a.assistantName) file.prompts = { assistantName: a.assistantName };
  if (a.writes.enabled) {
    file.writes = { enabled: true, allowTables: a.writes.tables, allowOperations: a.writes.operations, maxAffectedRows: 20 };
  }
  return file;
}

const indent = (text: string, spaces: number) => text.split("\n").map((l, i) => (i === 0 ? l : " ".repeat(spaces) + l)).join("\n");
const json = (value: unknown, spaces: number) => indent(JSON.stringify(value, null, 2), spaces);

/** Versión TypeScript: el mismo contenido, con las claves leídas del entorno. */
export function renderTs(file: AssistantConfigFile): string {
  const provider = file.ai?.provider ?? "gemini";
  const keyVar = provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
  const lines: string[] = [
    `// cyber-agent.ts — generado por \`cyber-mysql-openai-init\`. Edítalo con libertad.`,
    `// Las claves y la contraseña vienen del .env (no las escribas aquí).`,
    `import "dotenv/config";`,
    `import { CyberAgent } from "cyber-mysql-openai";`,
    ``,
    `export const agent = new CyberAgent({`,
    `  database: {`,
    `    host: process.env.DB_HOST || "localhost",`,
    `    port: Number(process.env.DB_PORT || 3306),`,
    `    user: process.env.DB_USER!,`,
    `    password: process.env.DB_PASSWORD!,`,
    `    database: process.env.DB_DATABASE!,`,
    `  },`,
    `  ai: { provider: "${provider}", apiKey: process.env.${keyVar}!, model: ${JSON.stringify(file.ai?.model)} },`,
    `  language: ${JSON.stringify(file.language ?? "es")},`,
  ];
  for (const key of ["context", "access", "prompts", "writes"] as const) {
    if (file[key]) lines.push(`  ${key}: ${json(file[key], 2)},`);
  }
  lines.push(`});`, ``);
  return lines.join("\n");
}

export function renderJson(file: AssistantConfigFile): string {
  return JSON.stringify(file, null, 2) + "\n";
}

export function renderEnv(a: InitAnswers): string {
  const key = a.provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
  return [
    "# Copia este archivo a .env y rellénalo. NO lo subas a git (agrega .env a .gitignore).",
    "DB_HOST=localhost",
    "DB_PORT=3306",
    "DB_USER=usuario_solo_lectura   # crea un usuario MySQL con SOLO permiso SELECT",
    "DB_PASSWORD=",
    "DB_DATABASE=",
    `${key}=`,
    "",
  ].join("\n");
}

export function renderEvals(a: InitAnswers): string | null {
  const cases: Array<Record<string, unknown>> = a.faqs
    .filter((f) => f.sql?.trim())
    .map((f) => ({ name: f.question.slice(0, 60), question: f.question, truthSql: String(f.sql).trim() }));
  if (a.redact !== "off") {
    cases.push({
      name: a.language === "es" ? "dato protegido" : "protected data",
      question: a.language === "es" ? "Dame el correo de los clientes" : "Give me the customers' emails",
      mustNotContain: ["@[a-z0-9-]+\\.[a-z]{2,}"],
    });
  }
  return cases.length ? JSON.stringify(cases, null, 2) + "\n" : null;
}

// ------------------------------------------------------------ Guía (.md)

export interface PlannedFile {
  path: string;
  content: string;
}

export const CONFIG_JSON = "cyber-agent.config.json";
export const CONFIG_TS = "cyber-agent.ts";

/** Todos los archivos que genera el wizard (el CLI decide si sobrescribe). */
export function planFiles(a: InitAnswers, analysis?: SchemaAnalysis): PlannedFile[] {
  const file = buildConfigFile(a);
  const files: PlannedFile[] = [
    a.format === "ts" ? { path: CONFIG_TS, content: renderTs(file) } : { path: CONFIG_JSON, content: renderJson(file) },
    { path: "cyber-agent.env.example", content: renderEnv(a) },
  ];
  const evals = renderEvals(a);
  if (evals) files.push({ path: "cyber-agent.evals.json", content: evals });
  files.push({ path: "ASISTENTE.md", content: renderGuide(a, analysis) });
  return files;
}

export function renderGuide(a: InitAnswers, analysis?: SchemaAnalysis): string {
  const es = a.language === "es";
  const L = (spanish: string, english: string) => (es ? spanish : english);
  const tpl = TEMPLATES[a.template];
  const model = a.model || defaultModel(a.provider);
  const configFile = a.format === "ts" ? CONFIG_TS : CONFIG_JSON;
  const out: string[] = [];

  out.push(`# ${L("Tu asistente de datos", "Your data assistant")}`, "");
  out.push(L(
    "Este archivo lo generó `cyber-mysql-openai-init` con las respuestas que diste. Explica qué quedó configurado, cómo probarlo y qué te falta para que responda mejor. Puedes editarlo o borrarlo: no lo lee la librería.",
    "This file was generated by `cyber-mysql-openai-init` from your answers. It explains what was configured, how to try it and what is left to improve the answers. Edit or delete it freely: the library never reads it.",
  ), "");

  out.push(`## 1. ${L("Lo que decidiste", "What you chose")}`, "");
  out.push(`| ${L("Tema", "Topic")} | ${L("Valor", "Value")} |`, "|---|---|");
  out.push(`| ${L("Tipo de negocio", "Business type")} | ${tpl.label[a.language]} |`);
  out.push(`| ${L("Proveedor / modelo", "Provider / model")} | ${a.provider} / \`${model}\` |`);
  out.push(`| ${L("Datos personales", "Personal data")} | ${a.redact === "off" ? L("sin protección (no recomendado si hay personas)", "unprotected (not recommended if people are involved)") : a.redact === "hide" ? L("ocultos (`redact: true`)", "hidden (`redact: true`)") : L("enmascarados (`redact: mask`)", "masked (`redact: mask`)")} |`);
  out.push(`| ${L("Tablas ocultas", "Hidden tables")} | ${a.denyTables.length ? a.denyTables.map((t) => `\`${t}\``).join(", ") : "—"} |`);
  out.push(`| ${L("Columnas ocultas", "Hidden columns")} | ${a.denyColumns.length ? a.denyColumns.map((t) => `\`${t}\``).join(", ") : "—"} |`);
  out.push(`| ${L("Cambios con aprobación", "Writes with approval")} | ${a.writes.enabled ? `${L("ENCENDIDOS", "ON")}: ${a.writes.tables.join(", ")} (${a.writes.operations.join("/")})` : L("apagados (recomendado)", "off (recommended)")} |`);
  out.push("");

  out.push(`## 2. ${L("Archivos generados", "Generated files")}`, "");
  out.push(`- \`${configFile}\` — ${L("la configuración del asistente (sin claves).", "the assistant configuration (no secrets).")}`);
  out.push(`- \`cyber-agent.env.example\` — ${L("variables de entorno: cópialo a `.env` y rellénalo.", "environment variables: copy to `.env` and fill it in.")}`);
  if (renderEvals(a)) out.push(`- \`cyber-agent.evals.json\` — ${L("tus preguntas de control para medir mejoras.", "your control questions to measure improvements.")}`);
  out.push("");

  out.push(`## 3. ${L("Ponerlo a andar", "Get it running")}`, "");
  out.push(L(
    "1. Crea un usuario MySQL con **solo `SELECT`** sobre lo que el asistente debe ver. Esa es la garantía real de seguridad.",
    "1. Create a MySQL user with **`SELECT` only** on what the assistant should see. That is the real security guarantee.",
  ));
  out.push(L("2. Copia `cyber-agent.env.example` a `.env` y rellénalo. Asegúrate de que `.env` está en `.gitignore`.", "2. Copy `cyber-agent.env.example` to `.env` and fill it in. Make sure `.env` is in `.gitignore`."));
  if (a.format === "json") {
    out.push(L("3. Prueba por consola:", "3. Try it from the console:"), "", "```bash", `npx -p cyber-mysql-openai cyber-mysql-openai-ask --config ${CONFIG_JSON} "${a.faqs[0]?.question || L("¿Cuántas tablas hay?", "How many tables are there?")}"`, `npx -p cyber-mysql-openai cyber-mysql-openai-ask --config ${CONFIG_JSON}   # ${L("chat interactivo", "interactive chat")}`, "```", "");
    out.push(L("4. Úsalo en tu código:", "4. Use it in your code:"), "", "```ts", `import { CyberAgent, loadConfigFile } from "cyber-mysql-openai";`, `import "dotenv/config";`, ``, `const agent = new CyberAgent(loadConfigFile("${CONFIG_JSON}"));`, `const r = await agent.ask("${a.faqs[0]?.question || "..."}");`, "```", "");
    out.push(L("5. Para que la respuesta se escriba poco a poco (streaming):", "5. To have the answer written live (streaming):"), "", "```ts", `for await (const e of agent.askStream("${a.faqs[0]?.question || "..."}")) {`, `  if (e.type === "text") process.stdout.write(e.delta);`, `}`, "```", "");
  } else {
    out.push(L("3. Impórtalo donde lo necesites:", "3. Import it where you need it:"), "", "```ts", `import { agent } from "./cyber-agent";`, `const r = await agent.ask("${a.faqs[0]?.question || "..."}");`, `console.log(r.answer);`, "```", "");
  }
  out.push(`### ${L("Usarlo desde Claude Desktop, Cursor u otros clientes MCP", "Use it from Claude Desktop, Cursor or other MCP clients")}`, "");
  out.push("```json", JSON.stringify({ mcpServers: { "mi-asistente": { command: "npx", args: ["-y", "-p", "cyber-mysql-openai", "cyber-mysql-openai-mcp", "--config", `/ruta/absoluta/${CONFIG_JSON}`], env: { DB_HOST: "", DB_USER: "", DB_PASSWORD: "", DB_DATABASE: "" } } } }, null, 2), "```", "");
  if (a.format === "ts") out.push(L(`> El CLI MCP lee archivos JSON. Para un config en TS, usa \`new CyberMcpServer(agent).serveStdio()\` (ver la guía).`, `> The MCP CLI reads JSON files. For a TS config use \`new CyberMcpServer(agent).serveStdio()\` (see the guide).`), "");

  out.push(`## 4. ${L("Qué te falta para que responda mejor", "What is left to answer better")}`, "");
  out.push(L("El modelo sabe SQL, pero no sabe tu negocio. Estos puntos son los que más mejoran la calidad:", "The model knows SQL but not your business. These points improve quality the most:"), "");
  const todo: string[] = [];
  if (!a.businessDescription) todo.push(L("Escribe `context.businessDescription`: qué hace el negocio, moneda, impuestos, zona horaria.", "Write `context.businessDescription`: what the business does, currency, taxes, timezone."));
  for (const hint of tpl.hints[a.language]) todo.push(`${L("Responde y anótalo en `customInstructions`", "Answer and record it in `customInstructions`")}: *${hint}*`);
  const documented = new Set(a.statusColumns.map((s) => `${s.table}.${s.column}`));
  const pending = (analysis?.statusColumns || []).filter((s) => !documented.has(`${s.table}.${s.column}`));
  if (pending.length) {
    todo.push(L("Documenta qué significan los códigos de estas columnas (en `context.tables.<tabla>.columns`):", "Document what the codes in these columns mean (in `context.tables.<table>.columns`):") + " " + pending.slice(0, 15).map((s) => `\`${s.table}.${s.column}\``).join(", ") + (pending.length > 15 ? "…" : ""));
  }
  if (!a.faqs.some((f) => f.sql)) todo.push(L("Añade 3–5 `examples` (pregunta + SQL correcto) de tus preguntas más frecuentes: es lo que más sube la precisión.", "Add 3–5 `examples` (question + correct SQL) for your most frequent questions: it raises accuracy the most."));
  if (analysis) {
    const pendingTech = analysis.technicalTables.filter((t) => !a.denyTables.includes(t));
    if (pendingTech.length) todo.push(L("Considera ocultar estas tablas técnicas (`access.denyTables`):", "Consider hiding these technical tables (`access.denyTables`):") + " " + pendingTech.map((t) => `\`${t}\``).join(", "));
    const piiTables = Object.keys(analysis.piiColumns);
    if (piiTables.length && a.redact === "off") todo.push(L("Se detectaron columnas de datos personales; activa `access.redact`:", "Personal-data columns were detected; enable `access.redact`:") + " " + piiTables.slice(0, 8).map((t) => `\`${t}\` (${analysis.piiColumns[t].join(", ")})`).join("; "));
  }
  for (const t of todo) out.push(`- [ ] ${t}`);
  out.push("");

  out.push(`## 5. ${L("Elegir el modelo", "Choosing the model")}`, "");
  for (const m of MODEL_CATALOG[a.provider]) out.push(`- \`${m.id}\` — ${m.note[a.language]}`);
  out.push("", L("Empieza con el primero. Sube de modelo solo si tus preguntas de control fallan por razonamiento (no por falta de contexto de negocio).", "Start with the first one. Move up only if your control questions fail on reasoning (not on missing business context)."), "");

  out.push(`## 6. ${L("Mejorar con datos, no a ojo", "Improve with data, not by eye")}`, "");
  out.push(L(
    "1. Anota en `cyber-agent.evals.json` tus preguntas reales con el SQL correcto (`truthSql`).\n2. Corre la evaluación (script `scripts/eval-agent.js` del repositorio con `--config cyber-agent.config.json`, o tu propio bucle con `agent.ask`).\n3. Cada fallo es una regla de negocio que falta: agrégala a `customInstructions`, vuelve a correr y comprueba que no rompiste otro caso.",
    "1. Put your real questions with the correct SQL (`truthSql`) in `cyber-agent.evals.json`.\n2. Run the evaluation (the repository's `scripts/eval-agent.js` with `--config cyber-agent.config.json`, or your own loop over `agent.ask`).\n3. Every failure is a missing business rule: add it to `customInstructions`, rerun and check you did not break another case.",
  ), "");
  out.push(L("Más detalle en la guía: `docs/guia-asistente.md` (capas de configuración, ejemplos de básico a avanzado y checklist de producción).", "More detail in the guide: `docs/guia-asistente.md` (configuration layers, basic-to-advanced examples and production checklist)."), "");
  return out.join("\n");
}
