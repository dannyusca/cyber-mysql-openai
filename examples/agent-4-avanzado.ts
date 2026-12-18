// Nivel 4 — Avanzado: cambios con aprobación, acciones propias y exposición por MCP.
// Los cambios están APAGADOS por defecto. Con enabled:true el modelo solo PROPONE; ejecutar exige aprobación.
import "dotenv/config";
import { z } from "zod";
import { CyberAgent, CyberMcpServer } from "cyber-mysql-openai";

async function main() {
  const agent = new CyberAgent({
    database: { host: process.env.DB_HOST!, port: 3306, user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_DATABASE! },
    ai: { provider: "openai", apiKey: process.env.OPENAI_API_KEY!, model: "gpt-4.1" },
    language: "es",
    context: { businessDescription: "Tienda en línea. Montos en USD." },
    access: { redact: true },
    writes: {
      enabled: process.env.ENABLE_WRITES === "true", // interruptor general: apágalo en producción si no lo necesitas
      allowTables: ["order_notes"],                  // SQL libre solo en estas tablas
      allowOperations: ["INSERT", "UPDATE"],         // DELETE, si lo permites, exige escribir una frase exacta
      maxAffectedRows: 20,                           // más filas afectadas → rollback
      authorize: (ctx) => ctx.tenant?.role === "admin",
      audit: (event) => console.log("[audit]", event.type, event.action, event.summary),
      actions: [
        {
          name: "refund",
          description: "Reembolsar un pedido",
          input: { orderId: z.number().int() },
          prepare: ({ orderId }) => ({ summary: `Reembolsar el pedido ${orderId}`, payload: { orderId } }),
          execute: async ({ orderId }) => ({ refunded: orderId }), // tu lógica real aquí
        },
      ],
    },
  });

  // 1) Chat con aprobación: el historial vive en memoria por conversationId
  const first = await agent.ask("Agrega la nota 'cliente VIP' al pedido 10", { context: { userId: "u1", tenant: { role: "admin" } } });
  console.log(first.answer, first.pendingActions);
  const approved = await agent.ask("sí", { conversationId: first.conversationId, context: { userId: "u1", tenant: { role: "admin" } } });
  console.log(approved.answer);

  // 2) Exponerlo a Claude Desktop, Cursor… (HTTP con token; las escrituras piden confirmación al cliente)
  const mcp = new CyberMcpServer(agent, { authToken: process.env.MCP_TOKEN, exposeWrites: false });
  await mcp.listen(3333); // http://127.0.0.1:3333/mcp  — o: await mcp.serveStdio()
}
main();
