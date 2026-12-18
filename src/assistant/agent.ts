// src/assistant/agent.ts
// CyberAgent: une la IA (OpenAI/Gemini/propia) con el servidor MCP de tu base de datos.
//   mensaje -> IA (con las herramientas MCP) -> la IA pide herramientas -> se ejecutan en el MCP
//   -> la IA responde. El servidor MCP va en el mismo proceso (sin abrir puertos).
import { randomUUID } from "crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DBManager } from "../db";
import Logger from "../utils";
import { DEFAULT_DB_CONFIG } from "../config";
import { createProvider } from "./providers";
import { SafeQueryRunner } from "./safeQuery";
import { WriteManager, type ApprovalVerifier } from "./writes";
import { createAssistantServer, type ServerDeps, type Session } from "./mcpServer";
import { buildManual } from "./manual";
import { buildInstructions } from "./instructions";
import { isApproval, matchesPhrase } from "./approval";
import { TtlCache, estimateCostUsd } from "./cache";
import { PACKAGE_VERSION } from "./version";
import type {
  AIProvider,
  AskEvent,
  AskHistoryItem,
  AskStats,
  AskOptions,
  AskResult,
  AssistantConfig,
  AssistantContext,
  ProviderInputItem,
  ToolUsed,
} from "./types";

const VERSION = PACKAGE_VERSION;
const MAX_MESSAGE_CHARS = 4000;
const HISTORY_MESSAGE_CHARS = 4000;
const CONVERSATION_TTL_MS = 60 * 60 * 1000;
const MAX_CONVERSATIONS = 1000;

class AskError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

interface Conversation {
  id: string;
  turn: number;
  messages: Array<{ role: "user" | "assistant"; text: string }>;
  touched: number;
}

export class CyberAgent {
  readonly provider: AIProvider;
  private db: DBManager;
  private runner: SafeQueryRunner;
  private writes: WriteManager | null;
  private deps: ServerDeps;
  private conversations = new Map<string, Conversation>();
  private recent = new Map<string, number[]>();
  private manualCache: TtlCache<string> | null;
  private statsData = { asks: 0, errors: 0, totalMs: 0, input: 0, cached: 0, output: 0, cost: 0, costKnown: true, toolCalls: 0 };
  private historyData: AskHistoryItem[] = [];

  constructor(private config: AssistantConfig) {
    if (!config?.database) throw new Error("CyberAgent: `database` is required");
    if (!config.ai) throw new Error("CyberAgent: `ai` is required (provider config or provider instance)");
    this.provider = createProvider(config.ai);
    const logger = new Logger(config.logLevel || "error", undefined, false);
    this.db = new DBManager({ ...DEFAULT_DB_CONFIG, ...config.database }, logger);
    const cache = config.cache === false ? null : config.cache || {};
    const resultsOpt = cache ? cache.results : false;
    this.runner = new SafeQueryRunner(this.db, config.access, resultsOpt === false ? null : typeof resultsOpt === "object" ? resultsOpt : {});
    const schemaSeconds = cache ? (cache.schemaSeconds ?? 300) : 0;
    this.manualCache = schemaSeconds > 0 ? new TtlCache<string>(schemaSeconds * 1000, 8) : null;
    this.writes = config.writes?.enabled
      ? new WriteManager(this.db, config.writes, this.runner, config.proposalStore, Boolean(config.access?.views))
      : null;
    this.deps = { db: this.db, runner: this.runner, writes: this.writes, config, version: VERSION };
  }

  /** Dependencias para exponer el mismo servidor por MCP (stdio/HTTP). */
  getServerDeps(): ServerDeps {
    return this.deps;
  }

  async close(): Promise<void> {
    await this.db.closePool();
  }

  private checkRate(key: string) {
    const limit = this.config.rateLimitPerMinute ?? 15;
    if (limit <= 0) return;
    const now = Date.now();
    const times = (this.recent.get(key) || []).filter((time) => now - time < 60_000);
    if (times.length >= limit) throw new AskError("Too many messages in a row. Wait a minute and try again.", 429);
    times.push(now);
    this.recent.set(key, times);
  }

  private conversation(id?: string, history?: AskOptions["history"]): Conversation {
    const now = Date.now();
    for (const [key, item] of this.conversations) if (now - item.touched > CONVERSATION_TTL_MS) this.conversations.delete(key);
    if (this.conversations.size >= MAX_CONVERSATIONS) this.conversations.delete(this.conversations.keys().next().value as string);
    let conv = id ? this.conversations.get(id) : undefined;
    if (!conv) {
      conv = { id: id || randomUUID(), turn: 0, messages: [], touched: now };
      this.conversations.set(conv.id, conv);
    }
    if (history) conv.messages = history.map((m) => ({ role: m.role, text: m.text }));
    conv.touched = now;
    return conv;
  }

  /** Hace una pregunta (y, si hay cambios habilitados, también aprueba o rechaza propuestas). */
  async ask(message: string, options: AskOptions = {}): Promise<AskResult> {
    return this.run(message, options);
  }

  /**
   * Como `ask`, pero entrega eventos mientras trabaja: avance (`status`), herramientas, la respuesta
   * escrita poco a poco (`text`) y al final `done` con el resultado completo.
   *
   *   for await (const e of agent.askStream("¿Cuánto vendimos?")) {
   *     if (e.type === "text") process.stdout.write(e.delta);
   *   }
   *
   * Si dejas de leer (`break`), la pregunta se cancela y no se gastan más tokens.
   */
  async *askStream(message: string, options: AskOptions = {}): AsyncGenerator<AskEvent, void, void> {
    const queue: AskEvent[] = [];
    let wake: (() => void) | null = null;
    let finished = false;
    let failure: unknown = null;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) controller.abort();
    const push = (event: AskEvent) => {
      queue.push(event);
      wake?.();
    };
    void this.run(message, { ...options, signal: controller.signal }, push)
      .then((result) => push({ type: "done", result }))
      .catch((error) => {
        failure = error;
      })
      .finally(() => {
        finished = true;
        wake?.();
      });
    try {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        if (finished) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (queue.length || finished) resolve();
        });
        wake = null;
      }
      if (failure) throw failure;
    } finally {
      controller.abort(); // el consumidor dejó de leer: se corta el trabajo pendiente
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Cifras acumuladas desde que se creó el agente: preguntas, tiempos, tokens, costo estimado y aciertos de caché. */
  getStats(): AskStats {
    const d = this.statsData;
    return {
      asks: d.asks,
      errors: d.errors,
      avgMs: d.asks ? Math.round(d.totalMs / d.asks) : 0,
      tokens: { input: d.input, cached: d.cached, output: d.output, total: d.input + d.output },
      estimatedCostUsd: d.costKnown ? Math.round(d.cost * 1e6) / 1e6 : null,
      toolCalls: d.toolCalls,
      cache: { resultHits: this.runner.results?.hits ?? 0, resultMisses: this.runner.results?.misses ?? 0 },
    };
  }

  /** Últimas preguntas (en memoria; máximo 100). Pensado para depurar: no lo expongas a otros usuarios. */
  getHistory(limit = 20): AskHistoryItem[] {
    return this.historyData.slice(-Math.max(1, limit)).reverse();
  }

  /** Olvida el esquema y los resultados guardados (por ejemplo, tras cambiar la estructura de la base). */
  clearCaches(): void {
    this.manualCache?.clear();
    this.runner.clearCache();
  }

  private record(item: AskHistoryItem, usage: { input: number; cached: number; output: number }, model: string, toolCalls: number, ok: boolean) {
    const d = this.statsData;
    d.asks += 1;
    if (!ok) d.errors += 1;
    d.totalMs += item.ms;
    d.input += usage.input;
    d.cached += usage.cached;
    d.output += usage.output;
    d.toolCalls += toolCalls;
    const cost = estimateCostUsd(model, usage.input, usage.output, this.config.pricing);
    if (cost === null) d.costKnown = false;
    else d.cost += cost;
    this.historyData.push(item);
    if (this.historyData.length > 100) this.historyData.shift();
  }

  private async run(message: string, options: AskOptions, emit?: (event: AskEvent) => void): Promise<AskResult> {
    const startedAt = Date.now();
    const language = options.language || this.config.language || "en";
    const es = language === "es";
    const say = (text: { es: string; en: string }) => emit?.({ type: "status", message: es ? text.es : text.en });
    const cancelled = () => {
      if (options.signal?.aborted) throw new AskError("Cancelled", 499);
    };
    const question = String(message || "").trim();
    if (!question) throw new AskError("Write a question", 400);
    if (question.length > MAX_MESSAGE_CHARS) throw new AskError(`The message is too long (max ${MAX_MESSAGE_CHARS} characters)`, 400);

    const ctx: AssistantContext = { ...options.context };
    ctx.today = ctx.today || new Date().toISOString().slice(0, 10);
    const conv = this.conversation(options.conversationId, options.history);
    this.checkRate(ctx.userId || "anonymous");
    conv.turn += 1;

    const session: Session = {
      conversationId: conv.id,
      turn: conv.turn,
      prepared: [],
      executed: [],
      approval: this.chatApproval(question, conv.turn),
    };

    const server = createAssistantServer(this.deps, ctx, session);
    const client = new Client({ name: "cyber-agent", version: VERSION });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);

    const toolsUsed: ToolUsed[] = [];
    const usage = { input: 0, cached: 0, output: 0 };
    const add = (u?: { input: number; cached: number; output: number }) => {
      if (!u) return;
      usage.input += u.input || 0;
      usage.cached += u.cached || 0;
      usage.output += u.output || 0;
    };
    const limits = this.provider.limits?.() || {};
    const maxRounds = this.config.maxRounds ?? limits.maxRounds ?? 6;
    const maxToolCalls = this.config.maxToolCalls ?? limits.maxToolCalls ?? 8;
    let activeModel = this.provider.model();
    let answer = "";
    let failure: unknown = null;

    try {
      const { tools } = await client.listTools();
      cancelled();
      say({ es: "Leyendo la estructura de la base…", en: "Reading the database structure…" });
      const viewsActive = Boolean(this.config.access?.views);
      // Sin `views` el esquema es igual para todos: se reutiliza. Con `views` es barato y depende de quién pregunta.
      let manual = !viewsActive ? this.manualCache?.get(language) : undefined;
      if (manual === undefined) {
        manual = await buildManual(this.db, this.runner, this.config.context, ctx, language, viewsActive);
        if (!viewsActive) this.manualCache?.set(language, manual);
      }
      const system = buildInstructions({
        language,
        today: ctx.today,
        context: this.config.context,
        prompts: this.config.prompts,
        writesEnabled: Boolean(this.writes?.enabled),
        redactEnabled: Boolean(this.config.access?.redact),
        manual,
      });
      const historyLimit = this.config.historyMessages ?? 20;
      const history = conv.messages.slice(-historyLimit).map((m) => ({ role: m.role, text: m.text.slice(0, HISTORY_MESSAGE_CHARS) }));
      const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as Record<string, any> }));

      cancelled();
      say({ es: "Pensando…", en: "Thinking…" });
      let step = await this.callProvider(
        { model: activeModel, instructions: system, input: [...history, { role: "user", text: question }], tools: toolDefs },
        emit,
      );
      if (step.model) activeModel = step.model;
      add(step.usage);

      for (let round = 1; step.toolCalls.length && round <= maxRounds; round++) {
        const results: ProviderInputItem[] = [];
        for (const call of step.toolCalls) {
          cancelled();
          let output: string;
          let ok = false;
          if (toolsUsed.length >= maxToolCalls) {
            output = "Tool limit reached: answer with what you already have.";
          } else {
            let args: Record<string, unknown> | null = {};
            try {
              args = call.arguments ? JSON.parse(call.arguments) : {};
            } catch {
              args = null;
            }
            if (args === null) {
              output = "The arguments are not valid JSON.";
            } else {
              emit?.({ type: "tool_start", name: call.name, arguments: (call.arguments || "{}").slice(0, 500) });
              say(this.toolStatus(call.name, args));
              const toolStarted = Date.now();
              const result: any = await client.callTool({ name: call.name, arguments: args });
              output = (result.content || []).map((item: any) => item.text || "").join("\n");
              ok = !result.isError;
              emit?.({ type: "tool_end", name: call.name, ok, ms: Date.now() - toolStarted, ...(/"cached":\s*true/.test(output) ? { cached: true } : {}) });
            }
            toolsUsed.push({ name: call.name, arguments: (call.arguments || "{}").slice(0, 500), ok });
          }
          results.push({ type: "tool_result", callId: call.callId, name: call.name, output, isError: !ok });
        }
        cancelled();
        say({ es: "Redactando la respuesta…", en: "Writing the answer…" });
        step = await this.callProvider({ model: activeModel, instructions: system, input: results, tools: toolDefs, previousId: step.id }, emit);
        add(step.usage);
      }
      // Se agotó el límite con herramientas pendientes: se las cierra y se pide responder con lo que hay
      if (step.toolCalls.length) {
        const closing: ProviderInputItem[] = step.toolCalls.map((call) => ({
          type: "tool_result",
          callId: call.callId,
          name: call.name,
          output: "Tool limit reached: do not call more tools. Answer now with the information you already have, and say what is missing if anything.",
          isError: true,
        }));
        step = await this.callProvider({ model: activeModel, instructions: system, input: closing, tools: [], previousId: step.id }, emit);
        add(step.usage);
      }
      answer = step.text || (step.toolCalls.length ? "I could not finish in a few steps. Try a more specific question." : "I did not get an answer. Try again.");
    } catch (error) {
      failure = error;
    } finally {
      await client.close().catch(() => {});
      await server.close().catch(() => {});
    }

    if (failure) {
      this.record({ at: new Date().toISOString(), question: question.slice(0, 200), ms: Date.now() - startedAt, ok: false, model: activeModel, tools: toolsUsed.map((t) => t.name), tokens: usage.input + usage.output }, usage, activeModel, toolsUsed.length, false);
      const friendly = (failure as any)?.statusCode ? null : this.provider.describeError(failure, activeModel);
      if (!session.executed.length) {
        conv.turn -= 1; // el turno no ocurrió: las propuestas anteriores siguen aprobables
        if (friendly) throw new AskError(friendly, 502);
        throw failure;
      }
      // ya se ejecutó algo: se informa con el resumen del servidor
      answer = `I could not finish answering, but this was already done:\n${session.executed.map((p) => `- ${p.summary}`).join("\n")}`;
    }

    conv.messages.push({ role: "user", text: question }, { role: "assistant", text: answer });
    const pending = this.writes ? await this.writes.store.listPending(conv.id) : [];
    const ms = Date.now() - startedAt;
    this.record({ at: new Date().toISOString(), question: question.slice(0, 200), ms, ok: true, model: activeModel, tools: toolsUsed.map((t) => t.name), tokens: usage.input + usage.output }, usage, activeModel, toolsUsed.length, true);
    const cost = estimateCostUsd(activeModel, usage.input, usage.output, this.config.pricing);
    return {
      conversationId: conv.id,
      answer,
      toolsUsed,
      provider: this.provider.name,
      model: activeModel,
      ms,
      usage: { ...usage, total: usage.input + usage.output, ...(cost !== null ? { estimatedCostUsd: cost } : {}) },
      pendingActions: pending.map((p) => ({ id: p.id, action: p.action, summary: p.summary, confirmPhrase: p.confirmPhrase })),
      executedActions: session.executed.map((p) => ({ id: p.id, action: p.action, summary: p.summary })),
    };
  }

  /** Llama al proveedor: con streaming si hay quien escuche y el proveedor lo soporta. */
  private async callProvider(
    params: Parameters<AIProvider["complete"]>[0],
    emit?: (event: AskEvent) => void,
  ): Promise<Awaited<ReturnType<AIProvider["complete"]>>> {
    if (!emit) return this.provider.complete(params);
    if (this.provider.completeStream) return this.provider.completeStream(params, (delta) => emit({ type: "text", delta }));
    const step = await this.provider.complete(params);
    if (step.text && !step.toolCalls.length) emit({ type: "text", delta: step.text }); // sin streaming propio: todo de una vez
    return step;
  }

  private toolStatus(name: string, args: Record<string, unknown>): { es: string; en: string } {
    const table = typeof args.table === "string" ? ` ${args.table}` : "";
    switch (name) {
      case "list_tables":
        return { es: "Revisando las tablas…", en: "Checking the tables…" };
      case "describe_table":
        return { es: `Revisando la tabla${table}…`, en: `Checking table${table}…` };
      case "run_query":
        return { es: "Consultando la base de datos…", en: "Querying the database…" };
      default:
        return { es: "Preparando la acción…", en: "Preparing the action…" };
    }
  }

  /**
   * La aprobación la decide el SERVIDOR con el mensaje que escribió el usuario en ESTE turno:
   *  - "sí" solo vale para la propuesta del turno inmediato anterior (la que el asistente acaba de mostrar);
   *  - lo delicado exige la frase exacta.
   */
  private chatApproval(message: string, turn: number): ApprovalVerifier {
    return async (proposal) => {
      if (proposal.turn >= turn) {
        return { ok: false, reason: "A proposal cannot be approved in the same message that created it. Show it to the user and wait for their reply." };
      }
      if (proposal.confirmPhrase) {
        return matchesPhrase(message, proposal.confirmPhrase)
          ? { ok: true }
          : { ok: false, reason: `This change needs the user to type exactly: "${proposal.confirmPhrase}". Ask them to type it.` };
      }
      if (proposal.turn !== turn - 1) {
        return { ok: false, reason: "That proposal is not the one just shown to the user. Prepare it again and ask for approval." };
      }
      return isApproval(message)
        ? { ok: true }
        : { ok: false, reason: "The user's last message is not a plain approval. Ask again and wait for a clear yes." };
    };
  }
}

export { AskError };
