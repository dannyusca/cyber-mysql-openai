# Guía del Asistente MCP (v0.5.0)

Cómo configurar `CyberAgent` / `CyberMcpServer` para **cualquier tipo de negocio**, cómo probarlo y cómo ir mejorando sus prompts con datos.

> Todo lo que depende de tu negocio vive en la **configuración** (`context`, `prompts`, `access`, `writes`). El código no asume ninguna industria.

---

## 1. Cómo funciona

```
pregunta ─► CyberAgent ─► IA (OpenAI / Gemini / la tuya)
                │              │ pide herramientas
                ▼              ▼
          servidor MCP en memoria ── list_tables · describe_table · run_query
                │                     (+ propose_change / execute_action si activas cambios)
                ▼
          tu base MySQL/MariaDB  (SELECT protegido, solo lectura)
```

- El **esquema** (tablas, columnas, claves, comentarios, filas aproximadas) se lee solo de tu base.
- Lo que el esquema no puede decir (qué significa cada cosa en TU negocio) lo pones tú en `context`.
- El mismo servidor se puede **exponer** a Claude Desktop, Cursor u otro agente (`CyberMcpServer` o la CLI).

---

## 2. Inicio rápido

```ts
import { CyberAgent } from "cyber-mysql-openai";

const agent = new CyberAgent({
  database: { host, port, user, password, database }, // usa un usuario MySQL de SOLO LECTURA
  ai: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY!, model: "gemini-3.5-flash-lite" },
  language: "es",
});

const { answer, conversationId } = await agent.ask("¿Cuánto vendimos este mes?");
await agent.ask("¿y el mes pasado?", { conversationId }); // continúa la conversación
```

### Atajo: el wizard de configuración

En lugar de escribir la configuración a mano, deja que te pregunte:

```bash
npx -p cyber-mysql-openai cyber-mysql-openai-init                 # interactivo
npx -p cyber-mysql-openai cyber-mysql-openai-init --analyze       # además lee los NOMBRES de tablas y columnas de tu base (DB_* del .env)
```

> `npx -p cyber-mysql-openai <comando>` funciona sin instalar nada. Si el paquete ya está instalado en tu proyecto, puedes omitir `-p cyber-mysql-openai`.

Hace preguntas sobre tu negocio (tipo, qué hace, glosario, reglas, tablas y columnas privadas, datos personales, proveedor y modelo, preguntas frecuentes con su SQL, cambios con aprobación) y genera:

| Archivo | Para qué |
|---|---|
| `cyber-agent.config.json` **o** `cyber-agent.ts` | La configuración (tú eliges el formato). JSON sirve para el CLI MCP; TS permite funciones (`authorize`, `audit`, `views`…). |
| `cyber-agent.env.example` | Variables a rellenar en tu `.env`. El wizard **nunca** pide ni escribe claves. |
| `cyber-agent.evals.json` | Tus preguntas con el SQL correcto, para medir mejoras (sección 10). |
| `ASISTENTE.md` | Un informe con lo que decidiste, cómo probarlo y **la lista de lo que te falta** para responder mejor. |

Con `--analyze` solo se leen nombres (nunca filas): detecta tablas técnicas (migraciones, sesiones, tokens…), columnas de datos personales y columnas de estado/tipo cuyos códigos debes explicar.

Opciones: `--format ts|json`, `--lang es|en`, `--template generic|retail|restaurant|clinic|saas`, `--out carpeta`, `--force` (sobrescribe), y para CI/scripts `--yes --answers respuestas.json`.

Probar lo generado (JSON):

```bash
npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json "¿Cuántas ventas hubo ayer?"   # una pregunta
npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json                                 # chat interactivo
npx -p cyber-mysql-openai cyber-mysql-openai-mcp --config cyber-agent.config.json                                 # como servidor MCP (stdio)
```

```ts
import { CyberAgent, loadConfigFile } from "cyber-mysql-openai";
const agent = new CyberAgent(loadConfigFile("cyber-agent.config.json")); // las claves salen del entorno (.env)
```

> El archivo JSON **rechaza** claves y contraseñas (`password`, `apiKey`, `token`): van siempre en el `.env`.

### Escalera de ejemplos (de básico a avanzado)

| Nivel | Qué cubre | Archivo |
|---|---|---|
| 1. Básico | Solo lectura, 5 líneas, para comprobar que conecta | [`examples/agent-1-basico.ts`](../examples/agent-1-basico.ts) |
| 2. Con negocio | `context`: descripción, códigos de estado, ejemplos, reglas, nombre del asistente | [`examples/agent-2-negocio.ts`](../examples/agent-2-negocio.ts) |
| 3. Privado / multi-tenant | `redact`, tablas y columnas ocultas, `views` por cuenta, límite por usuario | [`examples/agent-3-privado.ts`](../examples/agent-3-privado.ts) |
| 4. Avanzado | Cambios con aprobación, acciones propias, `authorize`/`audit`, exposición por MCP | [`examples/agent-4-avanzado.ts`](../examples/agent-4-avanzado.ts) |
| 5. Streaming | `askStream` en consola y un servidor web con SSE que se cancela si el usuario se va | [`examples/agent-5-streaming.ts`](../examples/agent-5-streaming.ts) |

---

## 3. Adaptarlo a tu negocio: las 4 capas

Configura de arriba hacia abajo. **Casi siempre basta con la capa 1.**

### Capa 1 — Contexto de negocio (`context`) ← lo más importante

El modelo entiende SQL, pero no sabe que `status = 3` significa "pagado" ni que "Saldo a favor" no es mercadería. Eso se dice aquí (ejemplo ilustrativo: adáptalo a tus tablas):

```ts
context: {
  businessDescription:
    "Tienda de licores en Ecuador. Los montos están en USD e incluyen IVA. Una 'venta' es una fila de `sales`.",
  tables: {
    sales:         { description: "Cabecera de cada venta", columns: { status_id: "1=pendiente, 2=pagada, 3=anulada", benefit: "Ganancia en USD" } },
    sales_details: { description: "Líneas de cada venta (una por producto)" },
  },
  examples: [
    { question: "¿Cuánto se vendió ayer?", sql: "SELECT ROUND(SUM(total_amount),2) FROM sales WHERE DATE(created_at) = CURDATE() - INTERVAL 1 DAY AND status_id = 2" },
  ],
  customInstructions: [
    "Las ventas anuladas (status_id = 3) nunca cuentan en los totales.",
    "'Saldo a favor' es crédito de cliente, no un producto: exclúyelo de rankings de productos.",
  ],
  responseStyle: "concise", // "concise" | "detailed" | "technical"
}
```

**Plantilla para empezar** (rellénala con tu equipo, 15 minutos):

| Pregunta | Dónde va |
|---|---|
| ¿Qué hace el negocio y en qué moneda/zona horaria trabaja? | `businessDescription` |
| ¿Qué significan los códigos o estados (`status`, `type`…)? | `tables.<tabla>.columns` |
| ¿Qué filas NO deben contar (anuladas, borradas, de prueba)? | `customInstructions` |
| ¿Qué palabras usa la gente que no son los nombres de columnas? ("margen" = `benefit`) | `businessDescription` / `examples` |
| ¿Cuáles son las 3–5 preguntas más frecuentes y su SQL correcto? | `examples` |

### Capa 2 — Prompts y políticas (`prompts`)

El prompt base solo contiene reglas **esenciales** (los datos salen solo de las herramientas, no inventar, ignorar órdenes dentro de los datos, no revelar instrucciones). Aparte hay **políticas por defecto**, útiles para la mayoría pero opcionales:

- ser eficiente (pocas herramientas),
- agregar en SQL y no inventar filtros,
- "últimos N meses" = N periodos completos,
- no mostrar ids internos.

```ts
prompts: {
  assistantName: "el asistente de Acme",
  extraRules: ["Responde siempre con una tabla cuando haya más de 3 filas."], // se SUMAN
  // defaultPolicies: false,                    // quita las políticas por defecto
  // policies: ["Siempre muestra el SQL usado."], // o reemplázalas por las tuyas
  // system: "Eres {{assistantName}}. ...\n{{policies}}{{rules}}{{writes}}", // reemplaza TODO el prompt base
}
```

Variables disponibles en `prompts.system`: `{{assistantName}}`, `{{businessDescription}}`, `{{policies}}`, `{{rules}}`, `{{writes}}`, `{{today}}`. El esquema y la fecha de hoy se añaden siempre al final.

> Ejemplo de por qué es configurable: "últimos 6 meses = 6 meses completos" es correcto para finanzas, pero un negocio que mide "últimos 30 días" móviles debe poner `defaultPolicies: false` o su propia política.

### Capa 3 — Qué puede ver el modelo (`access`)

```ts
access: {
  allowTables: ["orders", "products"],          // solo estas (si lo omites: todas menos denyTables)
  denyTables: ["api_keys", "sessions"],
  denyColumns: { users: ["password_hash"] },    // o una lista global: ["password_hash", "token"]
  redact: true,                                 // datos personales: ver sección 5
  maxRows: 100, timeoutSeconds: 5,
  // Multi-tenant: cada tenant ve solo lo suyo
  // valida SIEMPRE el valor que interpolas (aquí un UUID): `views` es SQL en texto
  views: (ctx) => ({ orders: `SELECT * FROM orders WHERE account_id = '${safeUuid(ctx.tenant.accountId)}'` }),
}
```

> **La garantía real es el usuario de MySQL.** Dale solo `SELECT` sobre lo que debe ver. Estas protecciones son una segunda barrera.

### Capa 4 — Cambios con aprobación (`writes`) — **apagado por defecto**

Ver sección 6.

---

## 4. Referencia de opciones

### `new CyberAgent(config)`

| Opción | Por defecto | Qué hace |
|---|---|---|
| `database` | — | Conexión MySQL (`host, port, user, password, database, ssl, queryTimeout`). |
| `ai` | — | `{ provider: "openai"\|"gemini", apiKey, model?, ... }` o tu propio `AIProvider`. |
| `language` | `"en"` | `"es"` o `"en"`: idioma del prompt y de las respuestas. |
| `context` | — | Contexto de negocio (capa 1). |
| `prompts` | — | `assistantName`, `extraRules`, `defaultPolicies`, `policies`, `system` (capa 2). |
| `access` | — | `allowTables`, `denyTables`, `denyColumns`, `redact`, `views`, `maxRows` (100), `timeoutSeconds` (5). |
| `writes` | apagado | Cambios con aprobación (sección 6). |
| `rateLimitPerMinute` | `15` | Mensajes por minuto y por `context.userId` (0 = sin límite). |
| `historyMessages` | `20` | Mensajes de historial que se reenvían al modelo. |
| `maxRounds` / `maxToolCalls` | `6` / `8` | Rondas y llamadas a herramientas por pregunta. Si se agotan, el modelo responde con lo que ya tiene. |
| `cache` | esquema 300 s, resultados 60 s | `false` = sin cachés, o `{ schemaSeconds, results: false \| { ttlSeconds, maxEntries } }`. Ver "Cachés, estadísticas y costo". |
| `pricing` | — | `{ "modelo": [usd_entrada, usd_salida] }` por millón de tokens, para estimar el costo de modelos que la librería no conoce. |
| `proposalStore` | memoria | Dónde se guardan las propuestas pendientes (usa uno propio si tienes varios procesos). |
| `logLevel` | `"error"` | Nivel de log. |

### Proveedores

| Proveedor | Opciones |
|---|---|
| `openai` | `apiKey`, `model` (`gpt-4.1-mini`), `baseURL`, `maxOutputTokens`, `maxRounds`, `maxToolCalls` |
| `gemini` | `apiKey`, `model` (`gemini-3.5-flash-lite`), `fallbackModel`, `api` (`"generate"` por defecto o `"interactions"`), `thinkingLevel` (`minimal/low/medium/high`), `timeoutMs` (90000), `maxOutputTokens` |

`fallbackModel` entra solo si el modelo principal responde 503 o no contesta a tiempo.

### `ask(mensaje, opciones)`

`conversationId` (continúa una conversación), `history` (tu propio historial), `context: { userId, tenant, today }` (se pasa a `views`, `authorize` y `audit`).
Devuelve `answer`, `toolsUsed`, `model`, `usage`, `pendingActions`, `executedActions`.

### `askStream(mensaje, opciones)` — la respuesta escrita poco a poco

Igual que `ask`, pero devuelve eventos mientras trabaja. El usuario ve avance desde el primer segundo en lugar de esperar en blanco:

```ts
for await (const e of agent.askStream("¿Cuánto vendimos este mes?")) {
  if (e.type === "status") mostrarAvance(e.message);     // "Leyendo la estructura…", "Consultando la base de datos…"
  if (e.type === "text")   pantalla += e.delta;           // la respuesta, trozo a trozo
  if (e.type === "done")   console.log(e.result.usage);   // el mismo resultado que devuelve ask()
}
```

| Evento | Cuándo | Para qué sirve |
|---|---|---|
| `status` | En cada fase | Mensaje legible en el idioma configurado ("Pensando…", "Redactando la respuesta…"). Es lo que más mejora la sensación de velocidad mientras corren las herramientas. |
| `tool_start` / `tool_end` | Cuando el modelo usa una herramienta | Nombre, argumentos, si salió bien, milisegundos y si vino de caché. **Si ya mostrabas texto, era un preámbulo: bórralo.** |
| `text` | Mientras el modelo escribe | `delta` con el trozo nuevo. |
| `done` | Al final | `result` completo (`answer`, `toolsUsed`, `usage`, `ms`, `pendingActions`…). |

- **Cancelar:** si dejas de leer (`break`) o pasas `signal: AbortSignal`, la pregunta se corta entre rondas y no se gastan más tokens. En un servidor web, aborta cuando el cliente cierra la conexión (ver `examples/agent-5-streaming.ts`, con SSE).
- **Proveedores:** OpenAI usa el streaming de la API Responses; Gemini usa `streamGenerateContent` (SSE). Con la Interactions API de Gemini, o con un proveedor propio sin `completeStream`, la respuesta llega en un solo evento `text`.
- **Errores:** si falla, el generador lanza el error después de los eventos ya enviados. Si Gemini se satura a mitad de una respuesta ya mostrada, no cambia de modelo: informa el error en vez de duplicar texto.
- **Datos personales:** el streaming no cambia nada: lo que el modelo escribe sale de resultados ya protegidos por `redact`.

### Cachés, estadísticas y costo

- **Esquema (300 s):** el "manual" de tablas y columnas se lee de la base una vez y se reutiliza (con `access.views` no se guarda, porque depende de quién pregunta).
- **Resultados de `run_query` (60 s, máx. 200):** si el modelo repite **exactamente** el mismo SQL, no vuelve a la base (`tool_end.cached = true`). La clave es el SQL final con las vistas del tenant incluidas, así que nunca se cruzan datos entre cuentas. Se vacía al ejecutar cualquier cambio por el asistente; los cambios hechos por fuera no se ven hasta que caduque. El modelo suele escribir el SQL con pequeñas diferencias, así que los aciertos son más frecuentes con preguntas repetidas de un panel que en conversación libre.
- **Desactivar o ajustar:** `cache: false`, `cache: { schemaSeconds: 0, results: { ttlSeconds: 15 } }`. `agent.clearCaches()` los vacía a mano (por ejemplo tras migrar la base).
- **Estadísticas:** `agent.getStats()` → preguntas, errores, tiempo promedio, tokens, llamadas a herramientas, costo estimado y aciertos de caché. `agent.getHistory(20)` → últimas preguntas con tiempo, modelo y herramientas (solo en memoria; no lo expongas a otros usuarios).
- **Costo:** `result.usage.estimatedCostUsd` se calcula con precios de lista de modelos OpenAI conocidos (verifícalos: cambian). Para otros modelos **no se inventa un precio**: queda sin valor hasta que pongas `pricing: { "tu-modelo": [entrada, salida] }`.
- **Idioma por pregunta:** `agent.ask(texto, { language: "en" })` cambia el idioma de esa respuesta.

---

## 5. Datos personales (`access.redact`)

Tus datos viajan a OpenAI/Gemini. Si hay datos personales, actívalo.

| Modo | Qué pasa |
|---|---|
| `redact: true` (`"hide"`) | Las columnas sensibles (correo, teléfono, cédula, contraseña, dirección…, ES/EN) **desaparecen** del esquema y no se pueden usar; `SELECT *` se bloquea en tablas que las tengan. |
| `redact: { mode: "mask" }` | Se pueden consultar, pero salen enmascaradas (`j***@g***.com`). |

En ambos modos también se enmascaran correos, tarjetas (válidas por Luhn), SSN e IPv4 que aparezcan dentro de cualquier texto.

```ts
redact: {
  mode: "hide",
  columns: ["licencia"],                 // términos extra de columnas sensibles
  allowColumns: ["email_status"],        // columnas que NUNCA se tratan como sensibles
  patterns: [{ regex: /\b\d{10}\b/, replace: "[CÉDULA]" }], // patrones propios
}
```

---

## 6. Cambios con aprobación (`writes`)

**Apagado por defecto.** Apagado, el modelo ni ve las herramientas de cambio.

```ts
writes: {
  enabled: true,                          // EL interruptor
  allowTables: ["orders"],                // sin tablas = el SQL libre queda apagado
  allowOperations: ["INSERT", "UPDATE"],  // DELETE exige además una frase exacta
  maxAffectedRows: 20,
  authorize: (ctx) => ctx.tenant?.role === "admin",
  audit: (e) => logger.info(e),           // prepared · executed · rejected · cancelled · failed
  actions: [ /* acciones propias de tu app */ ],
}
```

Cómo se protege:

1. El modelo **solo propone** (`propose_change`): recibe un id y un resumen. No cambia nada.
2. El **servidor** (no la IA) verifica la aprobación del usuario: un "sí" en un turno **posterior**, o una **frase exacta** para lo delicado (`DELETE orders 3`).
3. El SQL se revalida al ejecutar: tablas y operaciones permitidas, `WHERE` obligatorio, máximo de filas, transacción con rollback.
4. Con `access.views` (multi-tenant) el SQL libre queda apagado: usa `actions` propias.

Si lo expones por MCP, además exige `exposeWrites: true` y cada cambio lo aprueba el usuario del cliente (elicitation); un cliente sin esa capacidad no puede ejecutar cambios.

---

## 7. Exponerlo a otros clientes (MCP)

```ts
const mcp = new CyberMcpServer(agent, { authToken: process.env.MCP_TOKEN });
await mcp.listen(3333);        // http://127.0.0.1:3333/mcp  (Bearer token obligatorio)
// o: await mcp.serveStdio();  // para Claude Desktop / Cursor
```

CLI sin escribir código: `npx -p cyber-mysql-openai cyber-mysql-openai-mcp` (stdio) o `--http`. Con la configuración que genera el wizard: `npx -p cyber-mysql-openai cyber-mysql-openai-mcp --config cyber-agent.config.json`. Con variables de entorno: Variables: `DB_*`, `ALLOW_TABLES`, `DENY_TABLES`, `DENY_COLUMNS`, `REDACT_PII=true|mask`, `MCP_WRITES`, `MCP_WRITE_TABLES`, `MCP_TOKEN`, `MCP_PORT`.

Seguro por defecto: solo lectura, HTTP solo con token, escucha solo en `127.0.0.1`.

### Desplegarlo en tu servidor y conectarlo a Claude, Cursor o Gemini

Con el servidor MCP corriendo en tu propio servidor, los clientes se conectan por **HTTP con un token**.

**1. En el servidor** (con un usuario MySQL de solo `SELECT` y un token largo):

```bash
openssl rand -hex 32     # este es tu MCP_TOKEN: guárdalo como una contraseña

MCP_TOKEN=<tu-token> MCP_PORT=3333 \
DB_HOST=localhost DB_USER=ro DB_PASSWORD=*** DB_DATABASE=tu_base \
npx -p cyber-mysql-openai cyber-mysql-openai-mcp --http --config cyber-agent.config.json
```

Escucha en `127.0.0.1:3333/mcp` y se niega a abrirse fuera de localhost sin `MCP_TOKEN`. Para dejarlo siempre encendido usa `pm2` o Docker, con las variables en su entorno.

**2. HTTPS delante (obligatorio).** El servidor **no trae TLS**: sin HTTPS el token viajaría en claro. Con nginx + Certbot, dejando el MCP en `127.0.0.1`:

```nginx
location /mcp {
  proxy_pass http://127.0.0.1:3333/mcp;
  proxy_http_version 1.1;
  proxy_buffering off;          # necesario para el streaming
  proxy_read_timeout 300s;
}
```

**3. Conectar el cliente** (URL de ejemplo: `https://mcp.tudominio.com/mcp`):

| Cliente | Cómo |
|---|---|
| **Claude Code** | `claude mcp add --transport http datos https://mcp.tudominio.com/mcp --header "Authorization: Bearer TU_TOKEN"` |
| **Cursor** | `~/.cursor/mcp.json`: `{ "mcpServers": { "datos": { "url": "https://mcp.tudominio.com/mcp", "headers": { "Authorization": "Bearer TU_TOKEN" } } } }` |
| **Gemini CLI** | `~/.gemini/settings.json`: `{ "mcpServers": { "datos": { "httpUrl": "https://mcp.tudominio.com/mcp", "headers": { "Authorization": "Bearer TU_TOKEN" } } } }` |
| **Claude Desktop** | Su archivo solo lanza comandos locales; para un servidor remoto usa el puente `mcp-remote`: `{ "mcpServers": { "datos": { "command": "npx", "args": ["-y", "mcp-remote", "https://mcp.tudominio.com/mcp", "--header", "Authorization: Bearer TU_TOKEN"] } } }` |

> Probamos el servidor (401 sin token; saludo MCP correcto con token). Los formatos de configuración de cada cliente son los habituales, pero **cambian entre versiones**: confírmalos en la documentación del cliente. Los conectores personalizados de Claude en la web suelen esperar OAuth o ninguna autenticación, no un token fijo: puede que no sirvan con este servidor.
> La API de Gemini (no la CLI) no se conecta sola a un MCP remoto: desde tu backend usa `CyberAgent` directamente.

**4. Probar que está vivo:**

```bash
curl -s -X POST https://mcp.tudominio.com/mcp \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer TU_TOKEN' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}'
```

Sin la cabecera `Authorization` debe responder `401`.

**Seguridad:** quien tenga el token puede consultar tu base: trátalo como una contraseña y usa `redact: true` si hay datos de personas. Deja las escrituras apagadas (`exposeWrites` es falso por defecto). Un token compartido no da permisos distintos por usuario: para eso usa `CyberMcpServer` en código con tu propia autenticación y `access.views`.

---

## 8. Recetas

| Caso | Configuración mínima |
|---|---|
| **Análisis interno (solo lectura)** | `database` (usuario read-only) + `ai` + `context` |
| **Datos con personas (clínica, CRM)** | lo anterior + `access.redact: true` + `denyTables` de tablas internas |
| **SaaS multi-tenant** | `access.views` por tenant + `rateLimitPerMinute` + `userId` en cada `ask` |
| **Operación con cambios** | `writes.enabled` + `allowTables` + `authorize` + `audit` |
| **Para usar desde Claude Desktop** | CLI `cyber-mysql-openai-mcp` con `REDACT_PII=true` |

---

## 9. Modelos y cómo configurarlos para mejores respuestas

### Qué modelos usar

| Proveedor | Modelo | Cuándo |
|---|---|---|
| Gemini | `gemini-3.5-flash-lite` (por defecto) | Punto de partida: ~2 s por llamada y respondió bien las preguntas de ventas de nuestras pruebas. Puede fallar al contar u ordenar "de memoria". |
| Gemini | `gemini-3.6-flash` | Si tus preguntas de control fallan por razonamiento: más preciso, ~17 s por llamada. |
| Gemini | `gemini-3.7-flash`, `gemini-3.5-flash` | ~75 s y ~144 s en nuestras pruebas: demasiado lentos para chat. |
| OpenAI | `gpt-4.1-mini` (por defecto) | Equilibrio entre precio y calidad. Aún no medimos su latencia con el mismo método. |
| OpenAI | `gpt-4.1` | Preguntas complejas; más caro. |
| Tu propio proveedor | objeto `AIProvider` | Cualquier modelo que sepas llamar (ver `ai` en la sección 4). |

Mediciones de Gemini del **2026-12-18** con una clave de AI Studio; la latencia de Google varía y los modelos disponibles dependen de tu cuenta (`gemini-2.5-flash` devolvió 404 en una cuenta nueva): comprueba cuáles te aparecen en <https://aistudio.google.com>. Cualquier id que tu cuenta acepte sirve en `model`.

- La **API clásica `generateContent`** (`api: "generate"`) es la que responde con todos los modelos. La Interactions API se cuelga con los modelos grandes.
- `fallbackModel` entra solo si el modelo principal responde 503 o no contesta a tiempo (`timeoutMs`, 90 s por defecto: bájalo si quieres fallar rápido).

### Configuración que más mejora las respuestas (en orden de impacto)

1. **`context.businessDescription`**: qué hace el negocio, moneda, impuestos, zona horaria.
2. **Códigos de estado** en `context.tables.<tabla>.columns` (`status_id: "1=pendiente, 2=pagada, 3=anulada"`). Sin esto el modelo adivina qué cuenta como venta.
3. **`context.examples`**: 3–5 preguntas frecuentes con su SQL correcto.
4. **`context.customInstructions`**: reglas de negocio ("las anuladas no cuentan", "agrupa productos por `product_id`").
5. **Esquema limpio** (`access.allowTables`/`denyTables`): menos tablas visibles = menos confusión y menos tokens.
6. **Comentarios en la base** (`COMMENT` en tablas y columnas): la librería los lee sola.
7. **Modelo**: sube de modelo solo cuando 1–4 ya están bien y el fallo es de razonamiento.
8. **Medir** con `cyber-agent.evals.json` / `scripts/eval-agent.js` (sección 10) en lugar de juzgar a ojo.

---

## 10. Cómo madurar los prompts (con datos, no a ojo)

Un prompt genérico nunca va a ser perfecto para todos los negocios. Lo que sí funciona es un **ciclo corto y medible**:

1. **Escribe un set de evaluación** de 10–20 preguntas reales con su respuesta correcta en SQL (`truthSql`).
   ```bash
   cp scripts/evals.example.json scripts/evals.local.json   # tu archivo; no se sube a git
   npm run build && node scripts/eval-agent.js               # corre todo y marca ✅/❌
   node scripts/eval-agent.js --only ventas                   # solo los casos que contengan "ventas"
   ```
2. **Clasifica cada fallo** y corrígelo en el lugar correcto:

   | El modelo falló porque… | Se arregla en… |
   |---|---|
   | no sabía qué significa un código o término | `context.tables.*.columns` / `businessDescription` |
   | cuenta o excluye mal filas del negocio | `context.customInstructions` |
   | arma mal un tipo de consulta recurrente | `context.examples` (pregunta + SQL correcto) |
   | un criterio general no aplica a tu industria | `prompts.policies` / `defaultPolicies: false` |
   | calcula mal de memoria (contar, ordenar) | mejor modelo (`gemini-3.6-flash`) o una herramienta que lo calcule |
   | ve datos que no debería | `access` / `redact` |

3. **Repite la evaluación** tras cada cambio: si un caso nuevo pasa y uno viejo falla, no mejoraste, solo moviste el problema.
4. **Convierte cada error real en producción en un caso nuevo** del set. Así el set crece con el uso.
5. **Prefiere `context` sobre tocar el prompt base.** El contexto es tuyo y se versiona con tu app; el prompt base solo cambia cuando es una regla válida para todos.

> Regla práctica: si una regla solo tiene sentido para tu negocio, va en `customInstructions`. Si tendría sentido para cualquier base de datos, es candidata a política por defecto en la librería.

---

## 11. Probar a mano

```bash
npm run build
node scripts/try-agent.js                        # chat interactivo con tu .env
node scripts/try-agent.js "¿cuántas ventas hay?" # una sola pregunta
REDACT_PII=true node scripts/try-agent.js        # con protección de datos personales
TRY_WRITES=true TRY_WRITE_TABLES=tabla_de_prueba node scripts/try-agent.js   # cambios (solo en una tabla de PRUEBA)
```

Con los archivos del wizard: `npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json` (sin `npm run build`, ya instalado el paquete).

Variables útiles en el `.env` (no se sube): `GEMINI_API_KEY`, `GEMINI_MODEL`, `AGENT_PROVIDER`, `GEMINI_TIMEOUT_MS`, `DB_*`.

---

## 12. Checklist antes de producción

- [ ] Usuario MySQL de **solo lectura** (o con permisos mínimos).
- [ ] `context` con descripción del negocio, códigos y las preguntas frecuentes.
- [ ] `denyTables` / `denyColumns` para lo interno, y `redact` si hay datos personales.
- [ ] `rateLimitPerMinute` y un `userId` por petición.
- [ ] Si hay cambios: `writes.allowTables` mínimo, `authorize`, `audit` y solo las operaciones necesarias.
- [ ] Si lo expones: token largo y secreto, y `exposeWrites` solo si hace falta.
- [ ] Set de evaluación pasando antes de cada despliegue.
- [ ] Modelo con la latencia que tolera tu usuario (mide con `eval-agent.js`).
