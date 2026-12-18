// src/assistant/manual.ts
// El "manual" que lee el modelo: esquema visible + contexto de negocio. Se genera solo.
import type { DBManager } from "../db";
import type { SchemaContext } from "../types";
import type { AssistantContext, AssistantLanguage } from "./types";
import type { SafeQueryRunner } from "./safeQuery";

export interface TableInfo {
  name: string;
  comment?: string;
  approxRows?: number;
  columns: Array<{ name: string; type: string; key?: string; nullable?: boolean }>;
  foreignKeys: Array<{ column: string; references: string }>;
}

/** Esquema de las tablas visibles, sin las columnas ocultas. */
export async function loadSchema(db: DBManager, runner: SafeQueryRunner, ctx: AssistantContext, only?: string): Promise<TableInfo[]> {
  const visible = await runner.visibleTables(ctx);
  const names = only ? visible.filter((name) => name.toLowerCase() === only.toLowerCase()) : visible;
  if (!names.length) return [];
  const columns: any[] = await db.executeQuery(
    "SELECT table_name AS t, column_name AS c, data_type AS d, column_key AS k, is_nullable AS n FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position",
  );
  const fks: any[] = await db.executeQuery(
    "SELECT table_name AS t, column_name AS c, referenced_table_name AS rt, referenced_column_name AS rc FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL",
  );
  const meta: any[] = await db.executeQuery(
    "SELECT table_name AS t, table_comment AS cm, table_rows AS r FROM information_schema.tables WHERE table_schema = DATABASE()",
  );
  const pick = (row: any, key: string) => row[key] ?? row[key.toUpperCase()];
  return names.map((name) => ({
    name,
    comment: String(pick(meta.find((row) => String(pick(row, "t")).toLowerCase() === name.toLowerCase()) || {}, "cm") || "").trim() || undefined,
    approxRows: (() => {
      const value = pick(meta.find((row) => String(pick(row, "t")).toLowerCase() === name.toLowerCase()) || {}, "r");
      return value === null || value === undefined || Number.isNaN(Number(value)) ? undefined : Number(value);
    })(),
    columns: columns
      .filter((row) => String(pick(row, "t")).toLowerCase() === name.toLowerCase() && !runner.isColumnHidden(name, String(pick(row, "c"))))
      .map((row) => ({ name: String(pick(row, "c")), type: String(pick(row, "d")), key: pick(row, "k") || undefined, nullable: pick(row, "n") === "YES" })),
    foreignKeys: fks
      .filter((row) => String(pick(row, "t")).toLowerCase() === name.toLowerCase())
      .map((row) => ({ column: String(pick(row, "c")), references: `${pick(row, "rt")}.${pick(row, "rc")}` })),
  }));
}

/** Con `access.views` no hay tablas reales que describir: se describen sus columnas con un LIMIT 0. */
export async function loadViewSchema(runner: SafeQueryRunner, ctx: AssistantContext, name: string): Promise<TableInfo | null> {
  try {
    const result = await runner.run(`SELECT * FROM \`${name.replace(/`/g, "")}\` LIMIT 1`, ctx);
    const sample = result.rows[0];
    if (!sample) return { name, columns: [], foreignKeys: [] };
    return { name, columns: Object.keys(sample).filter((c) => !runner.isColumnHidden(name, c)).map((c) => ({ name: c, type: typeof sample[c] })), foreignKeys: [] };
  } catch {
    return null;
  }
}

export function formatTable(table: TableInfo): string {
  const cols = table.columns.map((c) => `${c.name} ${c.type}${c.key === "PRI" ? " PK" : ""}`).join(", ");
  const fks = table.foreignKeys.length ? ` | FK: ${table.foreignKeys.map((f) => `${f.column}→${f.references}`).join(", ")}` : "";
  const rows = table.approxRows !== undefined ? `, ~${table.approxRows} rows` : "";
  const comment = table.comment ? ` -- ${table.comment}` : "";
  return `${table.name} [${table.columns.length} columns${rows}](${cols})${fks}${comment}`;
}

/** Contexto de negocio de una tabla (descripciones de tabla y columnas). */
export function tableContextText(context: SchemaContext | undefined, table: string): string {
  const info = context?.tables?.[table];
  if (!info) return "";
  const lines: string[] = [];
  if (info.description) lines.push(info.description);
  for (const [column, text] of Object.entries(info.columns || {})) lines.push(`- ${column}: ${text}`);
  return lines.join("\n");
}

export async function buildManual(
  db: DBManager,
  runner: SafeQueryRunner,
  context: SchemaContext | undefined,
  ctx: AssistantContext,
  language: AssistantLanguage,
  viewsActive: boolean,
): Promise<string> {
  const heading = language === "es" ? "## Datos disponibles" : "## Available data";
  let schemaText = "";
  if (viewsActive) {
    const tables = await runner.visibleTables(ctx);
    schemaText = tables.join(", ");
  } else {
    const schema = await loadSchema(db, runner, ctx);
    schemaText = `${schema.length} tables\n${schema.map(formatTable).join("\n")}`;
  }
  const parts = [`${heading}\n${schemaText}`];

  const described = Object.keys(context?.tables || {});
  if (described.length) {
    const lines = described.map((name) => `### ${name}\n${tableContextText(context, name)}`).filter((s) => s.includes("\n") && s.split("\n")[1]);
    if (lines.length) parts.push(`${language === "es" ? "## Significado de las tablas" : "## What the tables mean"}\n${lines.join("\n")}`);
  }
  if (context?.examples?.length) {
    const examples = context.examples.slice(0, 10).map((e) => `Q: ${e.question}\nSQL: ${e.sql}`).join("\n\n");
    parts.push(`${language === "es" ? "## Ejemplos" : "## Examples"}\n${examples}`);
  }
  return parts.join("\n\n");
}

export interface TableDetails {
  name: string;
  comment?: string;
  approxRows?: number;
  sizeMb?: number;
  columns: Array<{ name: string; type: string; nullable: boolean; key?: string; default?: string | null; comment?: string }>;
  indexes: Array<{ name: string; unique: boolean; columns: string[] }>;
  foreignKeys: Array<{ column: string; references: string }>;
}

/** Ficha completa de una tabla: comentarios, tipos, índices y filas aproximadas. Sin las columnas ocultas. */
export async function describeTable(db: DBManager, runner: SafeQueryRunner, ctx: AssistantContext, name: string): Promise<TableDetails | null> {
  const visible = await runner.visibleTables(ctx);
  const table = visible.find((item) => item.toLowerCase() === name.toLowerCase());
  if (!table) return null;
  const pick = (row: any, key: string) => row[key] ?? row[key.toUpperCase()];
  const [columns, indexes, fks, meta]: any[][] = await Promise.all([
    db.executeQuery(
      "SELECT column_name AS c, column_type AS ty, is_nullable AS n, column_key AS k, column_default AS d, column_comment AS cm FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position",
      [table],
    ),
    db.executeQuery(
      "SELECT index_name AS i, non_unique AS nu, column_name AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name, seq_in_index",
      [table],
    ),
    db.executeQuery(
      "SELECT column_name AS c, referenced_table_name AS rt, referenced_column_name AS rc FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND table_name = ? AND referenced_table_name IS NOT NULL",
      [table],
    ),
    db.executeQuery(
      "SELECT table_comment AS cm, table_rows AS r, data_length AS dl, index_length AS il FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
      [table],
    ),
  ]);
  const hidden = (column: string) => runner.isColumnHidden(table, column);
  const byIndex = new Map<string, { unique: boolean; columns: string[] }>();
  for (const row of indexes) {
    const index = String(pick(row, "i"));
    const entry = byIndex.get(index) || { unique: Number(pick(row, "nu")) === 0, columns: [] };
    const column = String(pick(row, "c"));
    if (!hidden(column)) entry.columns.push(column);
    byIndex.set(index, entry);
  }
  const info = meta[0] || {};
  const rows = pick(info, "r");
  const bytes = Number(pick(info, "dl") || 0) + Number(pick(info, "il") || 0);
  return {
    name: table,
    comment: String(pick(info, "cm") || "").trim() || undefined,
    approxRows: rows === null || rows === undefined || Number.isNaN(Number(rows)) ? undefined : Number(rows),
    sizeMb: bytes ? Math.round((bytes / 1048576) * 100) / 100 : undefined,
    columns: columns
      .filter((row) => !hidden(String(pick(row, "c"))))
      .map((row) => ({
        name: String(pick(row, "c")),
        type: String(pick(row, "ty")),
        nullable: pick(row, "n") === "YES",
        key: pick(row, "k") || undefined,
        default: pick(row, "d") ?? undefined,
        comment: String(pick(row, "cm") || "").trim() || undefined,
      })),
    indexes: [...byIndex.entries()].filter(([, v]) => v.columns.length).map(([indexName, v]) => ({ name: indexName, ...v })),
    foreignKeys: fks.filter((row) => !hidden(String(pick(row, "c")))).map((row) => ({ column: String(pick(row, "c")), references: `${pick(row, "rt")}.${pick(row, "rc")}` })),
  };
}
