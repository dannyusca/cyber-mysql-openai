// src/assistant/mcpServer.ts
// Servidor MCP genérico para cualquier base MySQL: manual (recursos) + herramientas.
// Se crea uno por petición con su contexto (usuario/tenant). Lo usa el agente en memoria
// y, si lo expones, cualquier cliente MCP (stdio o HTTP).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { DBManager } from "../db";
import type { AssistantConfig, AssistantContext, Proposal } from "./types";
import { QueryError, SafeQueryRunner } from "./safeQuery";
import { WriteError, WriteManager, type ApprovalVerifier } from "./writes";
import { buildManual, describeTable, formatTable, loadSchema, loadViewSchema, tableContextText } from "./manual";

export const MAX_RESULT_CHARS = 12000;

export interface ServerDeps {
  db: DBManager;
  runner: SafeQueryRunner;
  writes: WriteManager | null;
  config: AssistantConfig;
  version: string;
}

/** Estado de la conversación que ve el servidor (en el chat del agente o por cliente MCP). */
export interface Session {
  conversationId: string;
  turn: number;
  /** Cómo se verifica la aprobación. Si no se da, se pide al usuario del cliente MCP (elicitation). */
  approval?: ApprovalVerifier;
  prepared: Proposal[];
  executed: Proposal[];
  /** Solo para el servidor expuesto: false = no ofrece herramientas de cambio. */
  exposeWrites?: boolean;
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

function toResult(data: unknown) {
  const json = JSON.stringify(data);
  if (json.length <= MAX_RESULT_CHARS) return text(json);
  return text(`${json.slice(0, MAX_RESULT_CHARS)}… [result truncated: ask for less data or a shorter period]`);
}

function errorText(error: unknown): string {
  if (error instanceof QueryError || error instanceof WriteError) return error.message;
  console.error("[cyber-mysql-openai] tool error:", error);
  return "The request failed because of an internal error";
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE_HINT = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export function createAssistantServer(deps: ServerDeps, ctx: AssistantContext, session: Session): McpServer {
  const { db, runner, writes, config, version } = deps;
  const language = config.language || "en";
  const viewsActive = Boolean(config.access?.views);
  const server = new McpServer(
    { name: "cyber-mysql", title: "cyber-mysql-openai", version },
    { instructions: "Query a MySQL database in natural language with safe, read-only tools. Read the schema resource first." },
  );

  // el tipado genérico de registerTool (zod) es muy profundo para el compilador: se acota aquí
  const registerTool = (name: string, config: Record<string, any>, handler: (args: any, extra: any) => Promise<any>) =>
    (server as any).registerTool(name, config, handler);

  // ---- manual
  server.registerResource("schema", "db://schema", { title: "Database schema and business context", mimeType: "text/markdown" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: await buildManual(db, runner, config.context, ctx, language, viewsActive) }],
  }));

  // ---- lectura
  registerTool(
    "list_tables",
    { title: "List tables", description: "Lists the tables you can query, with table_count, each table's column_count, its columns and foreign keys. Counts are exact: use them instead of counting yourself.", inputSchema: {}, annotations: READ_ONLY },
    async () => {
      try {
        if (viewsActive) return toResult({ tables: await runner.visibleTables(ctx) });
        const schema = await loadSchema(db, runner, ctx);
        // los conteos los calcula el código: el modelo no debe contar de memoria
        return toResult({
          table_count: schema.length,
          tables: schema.map((table) => ({ name: table.name, column_count: table.columns.length, definition: formatTable(table) })),
        });
      } catch (error) {
        return { ...text(errorText(error)), isError: true };
      }
    },
  );

  registerTool(
    "describe_table",
    {
      title: "Describe a table",
      description: "Full detail of one table: column types, nullability, defaults and comments, indexes, foreign keys, approximate row count and size, and its business meaning. Check the indexes and row count before filtering or joining large tables.",
      inputSchema: { table: z.string().min(1).max(100).describe("Table name") },
      annotations: READ_ONLY,
    },
    async ({ table }) => {
      try {
        if (viewsActive) {
          const info = await loadViewSchema(runner, ctx, table);
          if (!info) return { ...text(`Table "${table}" does not exist or is not available`), isError: true };
          return toResult({ table: formatTable(info), meaning: tableContextText(config.context, info.name) || undefined });
        }
        const details = await describeTable(db, runner, ctx, table);
        if (!details) return { ...text(`Table "${table}" does not exist or is not available`), isError: true };
        return toResult({ ...details, meaning: tableContextText(config.context, details.name) || undefined });
      } catch (error) {
        return { ...text(errorText(error)), isError: true };
      }
    },
  );

  registerTool(
    "run_query",
    {
      title: "Run a SELECT",
      description:
        `Runs ONE read-only SELECT (MySQL/MariaDB syntax) and returns up to ${runner.getMaxRows()} rows plus execution_ms. Only visible tables are allowed. ` +
        "Aggregate in SQL (COUNT/SUM/GROUP BY) instead of fetching rows; do not add filters the user did not ask for.",
      inputSchema: { sql: z.string().min(1).max(4000).describe("A single SELECT statement") },
      annotations: READ_ONLY,
    },
    async ({ sql }) => {
      try {
        const result = await runner.run(sql, ctx);
        return toResult({ rows: result.rows, row_count: result.rowCount, truncated: result.truncated, execution_ms: result.executionMs, ...(result.cached ? { cached: true } : {}) });
      } catch (error) {
        return { ...text(errorText(error)), isError: true };
      }
    },
  );

  // ---- cambios (solo si están habilitados, y en el servidor expuesto solo si se pidió)
  const writesOn = Boolean(writes?.enabled) && session.exposeWrites !== false;
  if (writes && writesOn) {
    const conv = () => ({ conversationId: session.conversationId, turn: session.turn });
    const present = (p: Proposal) => ({
      proposal_id: p.id,
      summary: p.summary,
      status: "PENDING_APPROVAL: nothing has been changed yet",
      next: p.confirmPhrase
        ? `Ask the user to type exactly: "${p.confirmPhrase}". Then call execute_action with proposal_id.`
        : 'Ask the user to approve (e.g. "yes"). Then, in a later message, call execute_action with proposal_id.',
      confirmation_phrase: p.confirmPhrase,
    });

    if (writes.sqlEnabled) {
      registerTool(
        "propose_change",
        {
          title: "Propose a data change",
          description:
            "Proposes ONE INSERT, UPDATE or DELETE (with WHERE). It does NOT change anything: it returns a proposal that the user must approve before execute_action.",
          inputSchema: { sql: z.string().min(1).max(4000).describe("A single INSERT/UPDATE/DELETE statement") },
          annotations: WRITE_HINT,
        },
        async ({ sql }) => {
          try {
            const proposal = await writes.prepareSql(sql, conv(), ctx);
            session.prepared.push(proposal);
            return toResult(present(proposal));
          } catch (error) {
            return { ...text(errorText(error)), isError: true };
          }
        },
      );
    }

    for (const action of writes.customActions()) {
      registerTool(
        `prepare_${action.name}`,
        { title: `Prepare: ${action.name}`, description: `${action.description} It does NOT change anything: it returns a proposal that the user must approve.`, inputSchema: action.input, annotations: WRITE_HINT },
        async (args: any) => {
          try {
            const proposal = await writes.prepareCustom(action.name, args, conv(), ctx);
            session.prepared.push(proposal);
            return toResult(present(proposal));
          } catch (error) {
            return { ...text(errorText(error)), isError: true };
          }
        },
      );
    }

    registerTool(
      "execute_action",
      {
        title: "Execute an approved proposal",
        description: "Executes a proposal ONLY after the user approved it in a later message. The server verifies the approval and refuses otherwise.",
        inputSchema: { proposal_id: z.string().min(1).max(40) },
        annotations: WRITE_HINT,
      },
      async ({ proposal_id }, extra) => {
        try {
          const verifier: ApprovalVerifier = session.approval || elicitationVerifier(server, extra);
          const { proposal, result } = await writes.execute(proposal_id, session.conversationId, verifier, ctx);
          session.executed.push(proposal);
          runner.clearCache(); // los datos cambiaron: nada de lo guardado vale ya
          return toResult({ status: "DONE", summary: proposal.summary, result });
        } catch (error) {
          return { ...text(errorText(error)), isError: true };
        }
      },
    );

    registerTool(
      "cancel_action",
      {
        title: "Cancel a proposal",
        description: "Cancels a pending proposal (the user said no or changed their mind).",
        inputSchema: { proposal_id: z.string().min(1).max(40) },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ proposal_id }) => {
        try {
          await writes.cancel(proposal_id, session.conversationId, ctx);
          return toResult({ status: "CANCELLED" });
        } catch (error) {
          return { ...text(errorText(error)), isError: true };
        }
      },
    );
  }

  return server;
}

/** Aprobación para clientes MCP externos: se le pregunta al usuario humano del cliente (elicitation). */
function elicitationVerifier(server: McpServer, extra: any): ApprovalVerifier {
  return async (proposal) => {
    const caps = server.server.getClientCapabilities();
    if (!caps?.elicitation) {
      return { ok: false, reason: "This MCP client cannot ask the user for confirmation, so changes are refused. Use a client with elicitation support." };
    }
    const properties: Record<string, any> = proposal.confirmPhrase
      ? { phrase: { type: "string", description: `Type exactly: ${proposal.confirmPhrase}` } }
      : { confirm: { type: "boolean", title: "Apply this change", description: "Check to approve" } };
    // por el stream de ESTA petición: funciona también con HTTP
    const answer: any = await extra.sendRequest(
      {
        method: "elicitation/create",
        params: {
          message: `Approve this change?\n\n${proposal.summary}`,
          requestedSchema: { type: "object", properties, required: [proposal.confirmPhrase ? "phrase" : "confirm"] },
        },
      },
      ElicitResultSchema,
    );
    if (answer.action !== "accept") return { ok: false, reason: "The user declined the change." };
    const content: any = answer.content || {};
    if (proposal.confirmPhrase) {
      const typed = String(content.phrase || "").trim().toLowerCase();
      return typed === proposal.confirmPhrase.toLowerCase() ? { ok: true } : { ok: false, reason: "The confirmation phrase did not match." };
    }
    return content.confirm === true ? { ok: true } : { ok: false, reason: "The user did not approve the change." };
  };
}
