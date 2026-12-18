// Nivel 3 — Privacidad y multi-tenant: datos personales protegidos, tablas ocultas, un tenant por usuario.
// La garantía real sigue siendo un usuario MySQL de solo lectura; esto es la segunda barrera.
import "dotenv/config";
import { CyberAgent } from "cyber-mysql-openai";

const safeUuid = (v: unknown) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(v))) throw new Error("tenant inválido"); // `views` es SQL en texto: valida siempre
  return String(v);
};

async function main() {
  const agent = new CyberAgent({
    database: { host: process.env.DB_HOST!, port: 3306, user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_DATABASE! },
    ai: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY!, fallbackModel: "gemini-3.5-flash-lite" },
    language: "es",
    context: { businessDescription: "Plataforma SaaS de reservas. Cada cuenta (`account_id`) es un cliente distinto." },
    access: {
      redact: true, // correos, teléfonos, nombres… desaparecen del esquema y de los resultados ({ mode: "mask" } para verlos enmascarados)
      denyTables: ["api_keys", "sessions", "migrations"],
      denyColumns: { users: ["password_hash"] },
      maxRows: 100,
      timeoutSeconds: 5,
      // Cada usuario solo ve las filas de su cuenta
      views: (ctx) => ({
        bookings: `SELECT * FROM bookings WHERE account_id = '${safeUuid(ctx.tenant?.accountId)}'`,
        services: `SELECT * FROM services WHERE account_id = '${safeUuid(ctx.tenant?.accountId)}'`,
      }),
    },
    rateLimitPerMinute: 15, // por userId
  });

  const r = await agent.ask("¿Cuántas reservas hubo la semana pasada?", {
    context: { userId: "u-42", tenant: { accountId: "123e4567-e89b-12d3-a456-426614174000" } },
  });
  console.log(r.answer);
  await agent.close();
}
main();
