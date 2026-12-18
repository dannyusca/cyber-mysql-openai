import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildConfigFromFile, loadConfigFile } from "../../src/assistant/configFile";
import {
  analyzeSchema, buildConfigFile, defaultAnswers, normalizeAnswers, planFiles, renderGuide, renderTs,
} from "../../src/cli/initCore";

const env = { DB_HOST: "h", DB_USER: "u", DB_PASSWORD: "pw", DB_DATABASE: "shop", GEMINI_API_KEY: "g-key" } as NodeJS.ProcessEnv;

describe("analyzeSchema", () => {
  const analysis = analyzeSchema([
    { table: "orders", column: "id" }, { table: "orders", column: "status_id" }, { table: "orders", column: "order_type" },
    { table: "users", column: "email" }, { table: "users", column: "password_hash" }, { table: "users", column: "name" },
    { table: "migrations", column: "id" }, { table: "sessions", column: "payload" },
  ]);
  it("counts, flags technical tables, PII and status columns", () => {
    expect(analysis.tableCount).toBe(4);
    expect(analysis.technicalTables).toEqual(["migrations", "sessions"]);
    expect(analysis.piiColumns.users).toEqual(["email", "password_hash"]);
    expect(analysis.statusColumns.map((s) => s.column)).toEqual(["status_id", "order_type"]);
  });
});

describe("normalizeAnswers / buildConfigFile", () => {
  it("fills defaults and turns writes off without tables", () => {
    const a = normalizeAnswers({ writes: { enabled: true, tables: [], operations: ["INSERT"] } });
    expect(a.writes.enabled).toBe(false);
    expect(a.format).toBe("json");
    expect(a.provider).toBe("gemini");
  });
  it("builds context from glossary, status columns, rules and faqs", () => {
    const a = normalizeAnswers({
      template: "retail", businessDescription: "Tienda en USD", glossary: [{ term: "margen", meaning: "columna benefit" }],
      statusColumns: [{ table: "sales", column: "status_id", meaning: "1=pendiente, 2=pagada" }],
      faqs: [{ question: "¿Ventas hoy?", sql: "SELECT 1" }, { question: "sin sql" }], denyTables: ["sessions"], redact: "mask",
    });
    const file = buildConfigFile(a);
    expect(file.context?.tables?.sales.columns?.status_id).toBe("1=pendiente, 2=pagada");
    expect(file.context?.examples).toEqual([{ question: "¿Ventas hoy?", sql: "SELECT 1" }]);
    expect(file.context?.customInstructions?.some((r) => r.includes('"margen" significa'))).toBe(true);
    expect(file.context?.customInstructions?.[0]).toMatch(/anuladas/); // regla de la plantilla
    expect(file.access).toEqual({ denyTables: ["sessions"], redact: { mode: "mask" } });
    expect(file.writes).toBeUndefined();
  });
  it("enables writes only when asked, with tables", () => {
    const file = buildConfigFile(normalizeAnswers({ writes: { enabled: true, tables: ["notes"], operations: ["INSERT"] } }));
    expect(file.writes).toMatchObject({ enabled: true, allowTables: ["notes"], allowOperations: ["INSERT"] });
  });
});

describe("generated files", () => {
  const answers = normalizeAnswers({ format: "ts", provider: "openai", businessDescription: "x", faqs: [{ question: "q?", sql: "SELECT 1" }] });
  it("renders TS reading secrets from the environment, never inline", () => {
    const ts = renderTs(buildConfigFile(answers));
    expect(ts).toContain("process.env.OPENAI_API_KEY!");
    expect(ts).toContain("process.env.DB_PASSWORD!");
    expect(ts).toContain('"businessDescription": "x"');
  });
  it("plans config, env, evals and guide; json variant has no secrets", () => {
    const files = planFiles({ ...answers, format: "json" });
    expect(files.map((f) => f.path)).toEqual(["cyber-agent.config.json", "cyber-agent.env.example", "cyber-agent.evals.json", "ASISTENTE.md"]);
    for (const f of files) expect(f.content).not.toMatch(/sk-[A-Za-z0-9]{10,}|AIza/);
    const evals = JSON.parse(files[2].content);
    expect(evals.some((c: any) => c.truthSql === "SELECT 1")).toBe(true);
  });
  it("guide lists pending work from the analysis, in the chosen language", () => {
    const analysis = analyzeSchema([{ table: "sales", column: "status_id" }, { table: "users", column: "email" }, { table: "sessions", column: "id" }]);
    const es = renderGuide(normalizeAnswers({ redact: "off" }), analysis);
    expect(es).toContain("`sales.status_id`");
    expect(es).toContain("`sessions`");
    expect(es).toContain("access.redact");
    expect(es).toContain("npx -p cyber-mysql-openai cyber-mysql-openai-ask"); // npx sin instalar necesita -p
    expect(es).toMatch(/"-p",\s+"cyber-mysql-openai",\s+"cyber-mysql-openai-mcp"/);
    const en = renderGuide(normalizeAnswers({ language: "en" }), analysis);
    expect(en).toContain("What is left to answer better");
  });
  it("defaultAnswers uses the template's redact recommendation", () => {
    expect(defaultAnswers("clinic").redact).toBe("hide");
    expect(defaultAnswers("generic").redact).toBe("off");
  });
});

describe("loadConfigFile", () => {
  it("builds an AssistantConfig taking secrets from env", () => {
    const cfg = buildConfigFromFile({ language: "es", ai: { provider: "gemini", model: "m" }, access: { redact: { mode: "mask", patterns: [{ regex: "\\d{4}", replace: "####" }] } } }, env);
    expect(cfg.database).toMatchObject({ host: "h", user: "u", password: "pw", database: "shop" });
    expect(cfg.ai).toMatchObject({ provider: "gemini", apiKey: "g-key", model: "m" });
    expect((cfg.access!.redact as any).patterns[0].regex).toBeInstanceOf(RegExp);
  });
  it("rejects files that contain secrets", () => {
    expect(() => buildConfigFromFile({ ai: { provider: "openai", apiKey: "sk-x" } } as any, env)).toThrow(/must not contain/);
    expect(() => buildConfigFromFile({ database: { password: "x" } } as any, env)).toThrow(/must not contain/);
  });
  it("round-trips the generated JSON file", () => {
    const dir = mkdtempSync(join(tmpdir(), "cyber-"));
    const path = join(dir, "c.json");
    writeFileSync(path, planFiles(normalizeAnswers({ businessDescription: "hola", redact: "hide" }))[0].content);
    const cfg = loadConfigFile(path, env);
    expect(cfg.context?.businessDescription).toBe("hola");
    expect(cfg.access?.redact).toBe(true);
  });
  it("gives clear errors for missing/invalid files and missing database", () => {
    expect(() => loadConfigFile("/no/existe.json", env)).toThrow(/Cannot read/);
    const dir = mkdtempSync(join(tmpdir(), "cyber-"));
    writeFileSync(join(dir, "bad.json"), "{nope");
    expect(() => loadConfigFile(join(dir, "bad.json"), env)).toThrow(/not valid JSON/);
    expect(() => buildConfigFromFile({}, { GEMINI_API_KEY: "k" } as NodeJS.ProcessEnv)).toThrow(/Database name/);
  });
});

describe("PACKAGE_VERSION", () => {
  it("matches package.json (it is what the MCP handshake reports)", () => {
    const { PACKAGE_VERSION } = require("../../src/assistant/version");
    expect(PACKAGE_VERSION).toBe(JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")).version);
    expect(PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
