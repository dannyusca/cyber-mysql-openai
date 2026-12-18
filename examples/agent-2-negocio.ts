// Nivel 2 — Con contexto de negocio: lo que más mejora la calidad de las respuestas.
// El modelo sabe SQL pero no tu negocio: aquí le dices qué significan tus datos.
import "dotenv/config";
import { CyberAgent } from "cyber-mysql-openai";

async function main() {
  const agent = new CyberAgent({
    database: { host: process.env.DB_HOST!, port: 3306, user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_DATABASE! },
    ai: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY! },
    language: "es",
    context: {
      businessDescription: "Tienda de zapatos en Ecuador. Montos en USD con IVA incluido. Una 'venta' es una fila de `sales`.",
      tables: {
        sales: { description: "Cabecera de cada venta", columns: { status_id: "1=pendiente, 2=pagada, 3=anulada", benefit: "Ganancia en USD" } },
      },
      examples: [
        { question: "¿Cuánto se vendió ayer?", sql: "SELECT ROUND(SUM(total_amount),2) FROM sales WHERE DATE(created_at) = CURDATE() - INTERVAL 1 DAY AND status_id = 2" },
      ],
      customInstructions: ["Las ventas anuladas (status_id = 3) nunca cuentan en los totales.", "'Margen' significa la columna `benefit`."],
      responseStyle: "concise",
    },
    prompts: { assistantName: "el asistente de la tienda" },
  });
  console.log((await agent.ask("¿Cuánto vendimos este mes y cuál fue la ganancia?")).answer);
  await agent.close();
}
main();
