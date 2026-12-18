// src/assistant/mcpTransport.ts
// Expone el servidor MCP de tu base de datos a cualquier cliente MCP (Claude Desktop, Cursor,
// otro agente…): por stdio o por HTTP. Seguro por defecto: solo lectura y HTTP con token.
import http from "http";
import { randomUUID, timingSafeEqual } from "crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { CyberAgent } from "./agent";
import { createAssistantServer, type Session } from "./mcpServer";
import type { AssistantContext } from "./types";

export interface McpExposeOptions {
  /**
   * Ofrecer también las herramientas de cambio (si `writes.enabled` está activo en el agente).
   * Por defecto false. Cada cambio se aprueba con una pregunta al usuario del cliente (elicitation);
   * si el cliente no la soporta, el cambio se rechaza.
   */
  exposeWrites?: boolean;
  /** Token Bearer para HTTP. Obligatorio salvo `allowUnauthenticated`. */
  authToken?: string;
  /** Permite HTTP sin token (solo para pruebas locales en 127.0.0.1). */
  allowUnauthenticated?: boolean;
  /** Contexto por petición (usuario, tenant…). En HTTP recibe la petición para leer tus propias cabeceras. */
  context?: (req?: http.IncomingMessage) => AssistantContext | Promise<AssistantContext>;
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class CyberMcpServer {
  private stdioConversation = `mcp:${randomUUID().slice(0, 8)}`;
  // Con cambios expuestos hace falta sesión: la aprobación (elicitation) necesita conocer al cliente.
  private sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: Awaited<ReturnType<CyberMcpServer["build"]>> }>();

  constructor(
    private agent: CyberAgent,
    private options: McpExposeOptions = {},
  ) {}

  private async build(req?: http.IncomingMessage, conversationId?: string) {
    const ctx = (await this.options.context?.(req)) || {};
    ctx.today = ctx.today || new Date().toISOString().slice(0, 10);
    const session: Session = {
      conversationId: conversationId || `mcp:${ctx.userId || "default"}`,
      turn: 0,
      prepared: [],
      executed: [],
      exposeWrites: this.options.exposeWrites === true,
    };
    return createAssistantServer(this.agent.getServerDeps(), ctx, session);
  }

  /** Conecta por stdio (el cliente lanza tu proceso). Nunca escribas en stdout: lo usa el protocolo. */
  async serveStdio(): Promise<void> {
    const server = await this.build(undefined, this.stdioConversation);
    await server.connect(new StdioServerTransport());
  }

  /** Maneja una petición HTTP (para montarlo en Express: `app.all("/mcp", (req,res)=>mcp.handleHttp(req,res,req.body))`). */
  async handleHttp(req: http.IncomingMessage, res: http.ServerResponse, body?: unknown): Promise<void> {
    if (!this.options.authToken && !this.options.allowUnauthenticated) {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "MCP HTTP needs authToken (or allowUnauthenticated for local tests)" }));
      return;
    }
    if (this.options.authToken) {
      const header = String(req.headers.authorization || "");
      if (!header.startsWith("Bearer ") || !safeEqual(header.slice(7), this.options.authToken)) {
        res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" }).end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
    }
    if (this.options.exposeWrites === true) return this.handleSession(req, res, body);
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" }).end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    // sin estado: un servidor y un transporte por petición
    const server = await this.build(req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  private async handleSession(req: http.IncomingMessage, res: http.ServerResponse, body?: unknown): Promise<void> {
    const sid = String(req.headers["mcp-session-id"] || "");
    const known = sid ? this.sessions.get(sid) : undefined;
    if (known) return known.transport.handleRequest(req, res, body);
    if (!sid && req.method === "POST" && isInitializeRequest(body)) {
      const server = await this.build(req, `mcp:${randomUUID()}`);
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => void this.sessions.set(id, { transport, server }),
      });
      transport.onclose = () => {
        if (transport.sessionId) this.sessions.delete(transport.sessionId);
      };
      await server.connect(transport);
      return transport.handleRequest(req, res, body);
    }
    res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "Bad request: missing or unknown session" }));
  }

  /** Servidor HTTP propio. Por defecto solo escucha en 127.0.0.1. */
  listen(port = 3333, host = "127.0.0.1", path = "/mcp"): Promise<http.Server> {
    const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (!local && !this.options.authToken) throw new Error("Listening outside localhost requires authToken");
    const server = http.createServer(async (req, res) => {
      if (!req.url || req.url.split("?")[0] !== path) {
        res.writeHead(404).end();
        return;
      }
      try {
        let body: unknown;
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += (chunk as Buffer).length;
            if (size > 1_000_000) {
              res.writeHead(413).end();
              return;
            }
            chunks.push(chunk as Buffer);
          }
          body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
        }
        await this.handleHttp(req, res, body);
      } catch (error) {
        console.error("[cyber-mysql-openai] MCP HTTP error:", error);
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "Internal error" }));
      }
    });
    return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
  }
}
