// examples/agent-mcp-usage.ts
// Asistente con MCP: consultas seguras, OpenAI o Gemini, y cambios con aprobación (apagados por defecto).
import { z } from "zod";
import { CyberAgent, CyberMcpServer } from "cyber-mysql-openai";

async function main() {
  const agent = new CyberAgent({
    database: { host: "localhost", port: 3306, user: "readonly_user", password: "***", database: "shop" },
    // Cambia de proveedor sin tocar nada más: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY! }
    ai: { provider: "openai", apiKey: process.env.OPENAI_API_KEY!, model: "gpt-4.1-mini" },
    language: "es",
    context: {
      businessDescription: "Tienda en línea de zapatos. Los montos están en USD.",
      tables: { orders: { description: "Pedidos de clientes", columns: { total: "Total con IVA" } } },
      customInstructions: ["Muestra los montos con 2 decimales"],
    },
    // Qué puede ver el modelo (la garantía real es un usuario MySQL de solo lectura)
    access: { denyTables: ["api_keys"], denyColumns: { users: ["password_hash"] }, maxRows: 100 },
    // Cambios: APAGADOS por defecto. Con enabled:true el modelo solo PROPONE; ejecutar exige aprobación del usuario.
    writes: {
      enabled: process.env.ENABLE_WRITES === "true",
      allowTables: ["orders"],
      allowOperations: ["INSERT", "UPDATE"], // DELETE, si lo permites, exige escribir una frase exacta
      maxAffectedRows: 20,
      authorize: (ctx) => ctx.tenant?.role === "admin",
      audit: (event) => console.log("[audit]", event.type, event.action, event.summary),
      // Acciones propias de tu app, con su propia lógica:
      actions: [
        {
          name: "refund",
          description: "Refund an order",
          input: { orderId: z.number().int() },
          prepare: ({ orderId }) => ({ summary: `Refund order ${orderId}`, payload: { orderId } }),
          execute: async ({ orderId }) => ({ refunded: orderId }),
        },
      ],
    },
    prompts: { assistantName: "ZapatoBot", extraRules: ["No hables de la competencia"] },
  });

  // 1) Chat: el historial vive en memoria por conversationId
  const first = await agent.ask("¿Cuánto vendimos este mes?", { context: { userId: "u1", tenant: { role: "admin" } } });
  console.log(first.answer);
  const next = await agent.ask("¿y el mes pasado?", { conversationId: first.conversationId, context: { userId: "u1" } });
  console.log(next.answer, next.usage);

  // 2) Exponerlo a Claude Desktop, Cursor, otros agentes…
  const mcp = new CyberMcpServer(agent, { authToken: process.env.MCP_TOKEN, exposeWrites: false });
  await mcp.listen(3333); // http://127.0.0.1:3333/mcp  (o: await mcp.serveStdio())
}

main().catch(console.error);
