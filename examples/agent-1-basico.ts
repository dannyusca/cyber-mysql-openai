// Nivel 1 — Básico: solo lectura, 5 líneas. Úsalo para probar que todo conecta.
// Requisitos: .env con DB_HOST, DB_USER, DB_PASSWORD, DB_DATABASE y GEMINI_API_KEY (o OPENAI_API_KEY).
import "dotenv/config";
import { CyberAgent } from "cyber-mysql-openai";

async function main() {
  const agent = new CyberAgent({
    database: { host: process.env.DB_HOST!, port: 3306, user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_DATABASE! },
    ai: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY! }, // modelo por defecto: gemini-3.5-flash-lite
    language: "es",
  });
  const r = await agent.ask("¿Cuántas tablas tiene la base y cuáles son las más grandes?");
  console.log(r.answer);
  await agent.close();
}
main();
