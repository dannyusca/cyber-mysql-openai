// src/assistant/safeQuery.ts
// SELECT libre escrito por el modelo, con estas protecciones:
//  1. Se analiza antes de ejecutarlo: una sola instrucción, solo SELECT, solo las tablas visibles
//     (allow/deny o las "vistas" del tenant) y sin funciones peligrosas.
//  2. Con `access.views`, esas tablas no son las reales: se definen al ejecutar (WITH) ya filtradas.
//  3. Se ejecuta en una transacción de solo lectura, con tiempo máximo y límite de filas.
// La garantía real sigue siendo el usuario de MySQL: usa uno con permisos solo de lectura.
import { Parser } from "node-sql-parser/build/mariadb";
import type { DBManager } from "../db";
import type { AccessConfig, AssistantContext } from "./types";
import { Redactor } from "./redact";
import { TtlCache } from "./cache";

type RunResult = { rows: any[]; rowCount: number; truncated: boolean; executionMs: number; cached?: boolean };

export class QueryError extends Error {}

export const parser = new Parser();
export const PARSE_OPTS = { database: "MariaDB" } as const;

// Funciones y sintaxis que no tienen nada que hacer en una consulta de negocio
const FORBIDDEN =
  /\b(sleep|benchmark|load_file|get_lock|release_lock|is_free_lock|master_pos_wait|master_gtid_wait|sys_exec|sys_eval|uuid_short|connection_id|current_user|session_user|system_user|user|database|schema|version)\s*\(|@@|\binformation_schema\b|\bperformance_schema\b|\bmysql\s*\.|\bsys\s*\.|\binto\s+(outfile|dumpfile)\b|\bfor\s+update\b|\block\s+in\s+share\b/i;

const SYSTEM_SCHEMAS = /\b(information_schema|performance_schema|mysql|sys)\s*\./i;

/** Quita textos entre comillas y comentarios para revisar solo el código. */
export const codeOnly = (sql: string) =>
  sql
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.|"")*"/g, '""')
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(--|#)[^\n]*/g, " ");

export const hasForbiddenSyntax = (sql: string) => FORBIDDEN.test(codeOnly(sql));

const lower = (value: unknown) => String(value ?? "").toLowerCase();

export class SafeQueryRunner {
  private maxRows: number;
  private timeoutSeconds: number;
  private tablesCache: { at: number; tables: string[] } | null = null;
  private maria: boolean | null = null;
  private columnsCache: { at: number; map: Map<string, string[]> } | null = null;
  readonly redactor: Redactor | null;
  /** Resultados recientes: la clave es el SQL final (con las vistas del tenant ya incluidas), así que nunca se cruzan datos entre tenants. */
  readonly results: TtlCache<RunResult> | null;

  constructor(
    private db: DBManager,
    private access: AccessConfig = {},
    cache: { ttlSeconds?: number; maxEntries?: number } | null = null,
  ) {
    this.results = cache && (cache.ttlSeconds ?? 60) > 0 ? new TtlCache<RunResult>((cache.ttlSeconds ?? 60) * 1000, cache.maxEntries ?? 200) : null;
    this.maxRows = Math.max(1, access.maxRows ?? 100);
    this.timeoutSeconds = Math.max(1, access.timeoutSeconds ?? 5);
    this.redactor = access.redact ? new Redactor(access.redact === true ? {} : access.redact) : null;
  }

  /** Nombres de columnas por tabla (en caché 60 s). */
  private async columnsOf(table: string): Promise<string[]> {
    if (!this.columnsCache || Date.now() - this.columnsCache.at > 60_000) {
      const rows: any[] = await this.db.executeQuery(
        "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE()",
      );
      const map = new Map<string, string[]>();
      for (const row of rows) {
        const key = lower(row.t ?? row.T ?? row.TABLE_NAME);
        map.set(key, [...(map.get(key) || []), String(row.c ?? row.C ?? row.COLUMN_NAME)]);
      }
      this.columnsCache = { at: Date.now(), map };
    }
    return this.columnsCache.map.get(lower(table)) || [];
  }

  getMaxRows() {
    return this.maxRows;
  }

  private deniedColumns(table?: string): Set<string> {
    const deny = this.access.denyColumns;
    if (!deny) return new Set();
    if (Array.isArray(deny)) return new Set(deny.map(lower));
    const set = new Set<string>();
    for (const [name, columns] of Object.entries(deny)) {
      if (!table || lower(name) === lower(table)) columns.forEach((column) => set.add(lower(column)));
    }
    return set;
  }

  /** Columnas que el modelo no puede ver, de la tabla (o de todas). */
  isColumnHidden(table: string, column: string): boolean {
    if (this.deniedColumns(table).has(lower(column))) return true;
    return Boolean(this.redactor && this.redactor.mode === "hide" && this.redactor.isPiiColumn(column));
  }

  /** Tablas visibles para el modelo (con vistas, sus nombres; si no, las reales filtradas). */
  async visibleTables(ctx: AssistantContext = {}): Promise<string[]> {
    if (this.access.views) return Object.keys(this.access.views(ctx));
    if (!this.tablesCache || Date.now() - this.tablesCache.at > 60_000) {
      const rows: any[] = await this.db.executeQuery(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type IN ('BASE TABLE','VIEW')",
      );
      this.tablesCache = { at: Date.now(), tables: rows.map((row) => String(row.name ?? row.NAME ?? row.table_name ?? row.TABLE_NAME)) };
    }
    const allow = this.access.allowTables?.map(lower);
    const deny = new Set((this.access.denyTables || []).map(lower));
    return this.tablesCache.tables.filter((name) => (!allow || allow.includes(lower(name))) && !deny.has(lower(name)));
  }

  /** Mensaje de error si la consulta no está permitida, o null. */
  async check(sql: string, ctx: AssistantContext = {}): Promise<string | null> {
    const text = String(sql || "").trim().replace(/;\s*$/, "");
    if (!text) return "The query is empty";
    if (text.length > 4000) return "The query is too long";
    if (SYSTEM_SCHEMAS.test(codeOnly(text))) {
      return "System schemas (information_schema, mysql, ...) are not available. For structure use list_tables / describe_table (they list every table and its columns).";
    }
    if (hasForbiddenSyntax(text)) return "The query uses something that is not allowed (system functions, variables, locks or file access)";

    let parsed: any;
    try {
      parsed = parser.parse(text, PARSE_OPTS);
    } catch (error) {
      return `The query is not valid: ${String((error as Error).message).slice(0, 150)}`;
    }
    const statements = Array.isArray(parsed.ast) ? parsed.ast : [parsed.ast];
    if (statements.length !== 1 || statements[0].type !== "select") return "Only a single SELECT is allowed";
    const select = statements[0];
    if (select.into && select.into.position) return "The query uses something that is not allowed";

    const limitParts = select.limit?.value || [];
    const limit = limitParts.length ? limitParts[select.limit.seperator === "," ? limitParts.length - 1 : 0]?.value : undefined;
    if (limit !== undefined && !(Number(limit) <= this.maxRows)) return `Use LIMIT ${this.maxRows} or less`;

    const visible = await this.visibleTables(ctx);
    const ownCtes = (select.with || []).map((item: any) => lower(item.name?.value || item.name));
    const allowed = new Set([...visible.map(lower), ...ownCtes]);
    const referenced: string[] = [];
    for (const entry of parsed.tableList as string[]) {
      const [, schema, table] = entry.split("::");
      if (schema !== "null" || !allowed.has(lower(table))) {
        return `Table "${schema !== "null" ? `${schema}.` : ""}${table}" does not exist or is not available. Use only: ${visible.join(", ")}`;
      }
      referenced.push(table);
    }

    // columnas ocultas: por nombre, y `*` sobre una tabla que tiene alguna
    for (const entry of parsed.columnList as string[]) {
      const [, table, column] = entry.split("::");
      const tables = table === "null" ? referenced : [table];
      if (column === "(.*)") {
        for (const name of tables) {
          const hidden = this.deniedColumns(name).size > 0;
          const piiHidden = !hidden && this.redactor?.mode === "hide" && !this.access.views && (await this.columnsOf(name)).some((c) => this.isColumnHidden(name, c));
          if (hidden || piiHidden) return "Do not use * on a table that has hidden or protected columns: list the columns you need";
        }
      } else if (tables.some((name) => this.isColumnHidden(name, column))) {
        return `The column "${column}" is not available`;
      }
    }
    return null;
  }

  private async isMariaDb(conn: any): Promise<boolean> {
    if (this.maria === null) {
      const [rows] = await conn.query("SELECT VERSION() AS v");
      this.maria = /mariadb/i.test(String((rows as any[])[0]?.v));
    }
    return this.maria;
  }

  /** Olvida los resultados guardados (se llama al ejecutar cualquier cambio). */
  clearCache(): void {
    this.results?.clear();
  }

  /** Ejecuta la consulta. { rows, rowCount, truncated }. */
  async run(sql: string, ctx: AssistantContext = {}): Promise<RunResult> {
    const error = await this.check(sql, ctx);
    if (error) throw new QueryError(error);

    let text = String(sql).trim().replace(/;\s*$/, "");
    const parsed: any = parser.parse(text, PARSE_OPTS);
    const ast = Array.isArray(parsed.ast) ? parsed.ast[0] : parsed.ast;
    if (!ast.limit?.value?.length) text = `${text}\nLIMIT ${this.maxRows + 1}`;

    let query = text;
    if (this.access.views) {
      const own = Object.entries(this.access.views(ctx)).map(([name, body]) => `\`${name}\` AS (${body})`).join(",\n");
      const withTheirs = text.match(/^with\s+(recursive\s+)?/i);
      query = withTheirs ? `WITH ${withTheirs[1] || ""}${own},\n${text.slice(withTheirs[0].length)}` : `WITH ${own}\n${text}`;
    }

    const hit = this.results?.get(query);
    if (hit) return { ...hit, executionMs: 0, cached: true };

    const pool = await this.db.getPool();
    const conn = await pool.getConnection();
    let rows: any[];
    const startedAt = Date.now();
    try {
      const maria = await this.isMariaDb(conn);
      await conn.query("START TRANSACTION READ ONLY");
      try {
        if (maria) {
          [rows] = (await conn.query({ sql: `SET STATEMENT max_statement_time=${this.timeoutSeconds} FOR ${query}`, timeout: (this.timeoutSeconds + 3) * 1000 })) as any;
        } else {
          await conn.query(`SET SESSION max_execution_time=${this.timeoutSeconds * 1000}`);
          try {
            [rows] = (await conn.query({ sql: query, timeout: (this.timeoutSeconds + 3) * 1000 })) as any;
          } finally {
            await conn.query("SET SESSION max_execution_time=0").catch(() => {});
          }
        }
      } finally {
        await conn.query("ROLLBACK").catch(() => {});
      }
    } catch (err: any) {
      const timeout = /max_statement_time|max_execution_time|interrupted|ER_QUERY_TIMEOUT|PROTOCOL_SEQUENCE_TIMEOUT|3024|1969/i.test(
        `${err.code} ${err.errno} ${err.message}`,
      );
      throw new QueryError(
        timeout ? "The query took too long: simplify it" : `The database rejected the query: ${String(err.sqlMessage || err.message).slice(0, 200)}`,
      );
    } finally {
      conn.release();
    }
    const executionMs = Date.now() - startedAt;
    const list = Array.isArray(rows) ? rows : [];
    const kept = list.slice(0, this.maxRows);
    const result: RunResult = {
      rows: this.redactor ? this.redactor.redact(kept) : kept,
      rowCount: kept.length,
      truncated: list.length > this.maxRows,
      executionMs,
    };
    this.results?.set(query, result);
    return result;
  }
}
