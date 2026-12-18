// src/assistant/writes.ts
// Acciones que cambian datos. Reglas que no se saltan:
//  - Apagadas por defecto (`writes.enabled`). Apagadas, el modelo ni ve las herramientas.
//  - El modelo solo PROPONE: guarda una propuesta en el servidor y recibe un id.
//  - Ejecutar exige la aprobación del usuario, verificada por el SERVIDOR (no por la IA), en un
//    turno posterior al de la propuesta. Lo delicado se aprueba escribiendo una frase exacta.
//  - Un cambio de SQL solo toca tablas permitidas, con WHERE, con un máximo de filas y en transacción.
import { randomUUID } from "crypto";
import type { DBManager } from "../db";
import type {
  AssistantContext,
  AuditEvent,
  CustomAction,
  Prepared,
  Proposal,
  ProposalStore,
  WritesConfig,
} from "./types";
import { MemoryProposalStore } from "./proposalStore";
import { hasForbiddenSyntax, parser, PARSE_OPTS, SafeQueryRunner } from "./safeQuery";

export class WriteError extends Error {}

type Operation = "INSERT" | "UPDATE" | "DELETE";

export interface WriteAnalysis {
  operation: Operation;
  table: string;
  sql: string;
  /** Filas que insertaría (INSERT) o SELECT COUNT(*) para estimar las afectadas (UPDATE/DELETE). */
  insertRows?: number;
  countSql?: string;
}

/** Verifica la aprobación del usuario para una propuesta. Distinta en el chat y en el servidor MCP. */
export type ApprovalVerifier = (proposal: Proposal) => Promise<{ ok: true } | { ok: false; reason: string }>;

const lower = (value: unknown) => String(value ?? "").toLowerCase();

/** Analiza un INSERT/UPDATE/DELETE y lo rechaza si no cumple las reglas. Pura: no toca la base. */
export function analyzeWrite(sql: string, cfg: WritesConfig, hiddenColumns: (table: string, column: string) => boolean): WriteAnalysis {
  const text = String(sql || "").trim().replace(/;\s*$/, "");
  if (!text) throw new WriteError("The statement is empty");
  if (text.length > 4000) throw new WriteError("The statement is too long");
  if (hasForbiddenSyntax(text)) throw new WriteError("The statement uses something that is not allowed");

  let parsed: any;
  try {
    parsed = parser.parse(text, PARSE_OPTS);
  } catch (error) {
    throw new WriteError(`The statement is not valid: ${String((error as Error).message).slice(0, 150)}`);
  }
  const statements = Array.isArray(parsed.ast) ? parsed.ast : [parsed.ast];
  if (statements.length !== 1) throw new WriteError("Only a single statement is allowed");
  const ast = statements[0];
  const operation = String(ast.type).toUpperCase() as Operation;
  const allowedOps = cfg.allowOperations || ["INSERT", "UPDATE"];
  if (!["INSERT", "UPDATE", "DELETE"].includes(operation) || !allowedOps.includes(operation)) {
    throw new WriteError(`Only these operations are allowed: ${allowedOps.join(", ")}`);
  }
  if (ast.returning) throw new WriteError("RETURNING is not allowed");

  const tables = Array.isArray(ast.table) ? ast.table : ast.from || [];
  const targets = operation === "DELETE" ? ast.from || ast.table || [] : ast.table || [];
  if (!Array.isArray(targets) || targets.length !== 1 || targets[0].db) throw new WriteError("The statement must change exactly one table");
  void tables;
  const table = String(targets[0].table);
  const allow = (cfg.allowTables || []).map(lower);
  if (!allow.includes(lower(table))) throw new WriteError(`Table "${table}" is not allowed for changes. Allowed: ${allow.join(", ") || "(none)"}`);

  for (const entry of parsed.tableList as string[]) {
    const [, schema] = entry.split("::");
    if (schema !== "null") throw new WriteError("Do not qualify tables with a database name");
  }
  for (const entry of parsed.columnList as string[]) {
    const [, colTable, column] = entry.split("::");
    if (column !== "(.*)" && hiddenColumns(colTable === "null" ? table : colTable, column)) {
      throw new WriteError(`The column "${column}" is not available`);
    }
  }

  const result: WriteAnalysis = { operation, table, sql: text };
  if (operation === "INSERT") {
    if (ast.values?.type !== "values") throw new WriteError("INSERT must use VALUES (INSERT ... SELECT is not allowed)");
    if (ast.on_duplicate_update) throw new WriteError("ON DUPLICATE KEY UPDATE is not allowed");
    result.insertRows = (ast.values.values || []).length;
    if (!result.insertRows) throw new WriteError("INSERT has no rows");
  } else {
    if (!ast.where) throw new WriteError(`${operation} needs a WHERE clause`);
    if (operation === "UPDATE" && !(ast.set || []).length) throw new WriteError("UPDATE has nothing to set");
    const count = {
      type: "select",
      columns: [{ expr: { type: "aggr_func", name: "COUNT", args: { expr: { type: "star", value: "*" } } }, as: "n" }],
      from: targets,
      where: ast.where,
    };
    result.countSql = parser.sqlify(count as any, PARSE_OPTS);
  }
  return result;
}

export class WriteManager {
  readonly store: ProposalStore;
  private ttlMs: number;
  private maxRows: number;
  private typed: Set<string>;
  private actions = new Map<string, CustomAction>();
  private inflight = new Set<string>();

  constructor(
    private db: DBManager,
    readonly cfg: WritesConfig,
    private runner: SafeQueryRunner,
    store?: ProposalStore,
    private viewsActive = false,
  ) {
    this.store = store || new MemoryProposalStore();
    this.ttlMs = Math.max(1, cfg.proposalTtlMinutes ?? 15) * 60_000;
    this.maxRows = Math.max(1, cfg.maxAffectedRows ?? 50);
    this.typed = new Set((cfg.typedConfirmationFor ?? ["DELETE"]).map((op) => op.toUpperCase()));
    for (const action of cfg.actions || []) this.actions.set(action.name, action);
  }

  get enabled() {
    return Boolean(this.cfg.enabled);
  }
  /** El SQL libre solo está disponible con tablas permitidas y sin vistas multi-tenant. */
  get sqlEnabled() {
    return this.enabled && !this.viewsActive && (this.cfg.allowTables || []).length > 0;
  }
  customActions(): CustomAction[] {
    return this.enabled ? [...this.actions.values()] : [];
  }

  private async audit(event: Omit<AuditEvent, "at">, ctx: AssistantContext) {
    try {
      await this.cfg.audit?.({ ...event, userId: event.userId ?? ctx.userId, at: new Date().toISOString() });
    } catch {
      /* la auditoría nunca debe romper la acción */
    }
  }

  private async assertAllowed(ctx: AssistantContext) {
    if (!this.enabled) throw new WriteError("Changes are disabled on this server");
    if (this.cfg.authorize && !(await this.cfg.authorize(ctx))) throw new WriteError("You are not allowed to make changes");
  }

  private async propose(
    p: { conversationId: string; turn: number; action: string; prepared: Prepared },
    ctx: AssistantContext,
  ): Promise<Proposal> {
    const proposal: Proposal = {
      id: randomUUID().slice(0, 8),
      conversationId: p.conversationId,
      action: p.action,
      summary: p.prepared.summary,
      payload: p.prepared.payload,
      confirmPhrase: p.prepared.confirmPhrase,
      turn: p.turn,
      expiresAt: Date.now() + this.ttlMs,
      status: "pending",
    };
    await this.store.save(proposal);
    await this.audit({ type: "prepared", proposalId: proposal.id, action: proposal.action, summary: proposal.summary }, ctx);
    return proposal;
  }

  /** Prepara un cambio de SQL: valida, estima las filas y guarda la propuesta. No cambia nada. */
  async prepareSql(sql: string, conv: { conversationId: string; turn: number }, ctx: AssistantContext): Promise<Proposal> {
    await this.assertAllowed(ctx);
    if (!this.sqlEnabled) throw new WriteError("SQL changes are not enabled (set writes.allowTables)");
    const analysis = analyzeWrite(sql, this.cfg, (table, column) => this.runner.isColumnHidden(table, column));

    let rows = analysis.insertRows ?? 0;
    if (analysis.countSql) {
      const result: any[] = await this.db.executeQuery(analysis.countSql);
      rows = Number(result[0]?.n ?? 0);
    }
    if (rows > this.maxRows) throw new WriteError(`This would change ${rows} rows; the limit is ${this.maxRows}. Narrow it down.`);
    if (rows === 0 && analysis.operation !== "INSERT") throw new WriteError("No rows match that condition: nothing would change");

    const verb = { INSERT: "insert", UPDATE: "update", DELETE: "delete" }[analysis.operation];
    const prepared: Prepared = {
      summary: `${analysis.operation} on "${analysis.table}": would ${verb} ${rows} row(s).\n${analysis.sql}`,
      payload: { kind: "sql", sql: analysis.sql, operation: analysis.operation, table: analysis.table, expectedRows: rows },
      confirmPhrase: this.typed.has(analysis.operation) ? `${analysis.operation} ${analysis.table} ${rows}` : undefined,
    };
    return this.propose({ ...conv, action: `sql_${analysis.operation.toLowerCase()}`, prepared }, ctx);
  }

  async prepareCustom(name: string, args: any, conv: { conversationId: string; turn: number }, ctx: AssistantContext): Promise<Proposal> {
    await this.assertAllowed(ctx);
    const action = this.actions.get(name);
    if (!action) throw new WriteError(`Unknown action "${name}"`);
    const prepared = await action.prepare(args, ctx);
    if (!prepared?.summary) throw new WriteError("The action did not describe what it would do");
    return this.propose({ ...conv, action: name, prepared: { ...prepared, payload: { kind: "custom", action: name, payload: prepared.payload } } }, ctx);
  }

  async cancel(id: string, conversationId: string, ctx: AssistantContext): Promise<Proposal> {
    const proposal = await this.store.get(id);
    if (!proposal || proposal.conversationId !== conversationId) throw new WriteError("Proposal not found");
    if (proposal.status !== "pending") throw new WriteError(`That proposal is already ${proposal.status}`);
    proposal.status = "cancelled";
    await this.store.update(proposal);
    await this.audit({ type: "cancelled", proposalId: id, action: proposal.action, summary: proposal.summary }, ctx);
    return proposal;
  }

  /** Ejecuta una propuesta aprobada. Devuelve el resultado, o lanza WriteError si algo no cuadra. */
  async execute(id: string, conversationId: string, verify: ApprovalVerifier, ctx: AssistantContext): Promise<{ proposal: Proposal; result: unknown }> {
    await this.assertAllowed(ctx);
    const proposal = await this.store.get(id);
    if (!proposal || proposal.conversationId !== conversationId) throw new WriteError("Proposal not found");
    if (proposal.status !== "pending") throw new WriteError(`That proposal is already ${proposal.status}`);
    if (proposal.expiresAt < Date.now()) throw new WriteError("That proposal expired: prepare it again");
    if (this.inflight.has(id)) throw new WriteError("That proposal is already being executed");
    this.inflight.add(id); // dos llamadas a la vez no pueden ejecutarla dos veces
    let rejected = false;

    try {
      const check = await verify(proposal);
      if (!check.ok) {
        await this.audit({ type: "rejected", proposalId: id, action: proposal.action, summary: proposal.summary, detail: check.reason }, ctx);
        rejected = true;
        throw new WriteError(check.reason);
      }
      proposal.status = "done"; // se marca antes de ejecutar: un reintento no puede repetirla
      await this.store.update(proposal);

      const data = proposal.payload as any;
      let result: unknown;
      if (data?.kind === "sql") result = await this.runSql(data);
      else if (data?.kind === "custom") {
        const action = this.actions.get(data.action);
        if (!action) throw new WriteError(`Unknown action "${data.action}"`);
        result = await action.execute(data.payload, ctx);
      } else throw new WriteError("Corrupt proposal");
      await this.audit({ type: "executed", proposalId: id, action: proposal.action, summary: proposal.summary }, ctx);
      return { proposal, result };
    } catch (error) {
      if (!rejected) await this.audit({ type: "failed", proposalId: id, action: proposal.action, summary: proposal.summary, detail: (error as Error).message }, ctx);
      throw error instanceof WriteError ? error : new WriteError(`The change failed: ${String((error as any).sqlMessage || (error as Error).message).slice(0, 200)}`);
    } finally {
      this.inflight.delete(id);
    }
  }

  private async runSql(data: { sql: string; operation: Operation; table: string; expectedRows: number }) {
    // se vuelve a analizar: lo guardado nunca se ejecuta sin pasar por las reglas
    const analysis = analyzeWrite(data.sql, this.cfg, (t, c) => this.runner.isColumnHidden(t, c));
    const pool = await this.db.getPool();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [res]: any = await conn.query(analysis.sql);
      const affected = Number(res?.affectedRows ?? 0);
      if (affected > this.maxRows || (analysis.operation !== "INSERT" && affected > data.expectedRows)) {
        await conn.rollback();
        throw new WriteError(`It would now change ${affected} rows instead of ${data.expectedRows}: nothing was changed. Prepare it again.`);
      }
      await conn.commit();
      return { operation: analysis.operation, table: analysis.table, affectedRows: affected, insertId: res?.insertId || undefined };
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    } finally {
      conn.release();
    }
  }
}
