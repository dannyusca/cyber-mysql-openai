// Nivel 5 — Streaming: la respuesta aparece escrita poco a poco, como en ChatGPT.
// Parte 1: en consola. Parte 2: un servidor web con Server-Sent Events (SSE) que cualquier front puede leer.
import "dotenv/config";
import { createServer } from "http";
import { CyberAgent } from "cyber-mysql-openai";

const agent = new CyberAgent({
  database: { host: process.env.DB_HOST!, port: 3306, user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_DATABASE! },
  ai: { provider: "gemini", apiKey: process.env.GEMINI_API_KEY! },
  language: "es",
  access: { redact: true },
  // Opcional: precios en USD por millón de tokens [entrada, salida] para estimar el costo de modelos que la librería no conoce
  // pricing: { "gemini-3.5-flash-lite": [0.1, 0.4] },
});

async function consola() {
  for await (const e of agent.askStream("¿Cómo van las ventas por mes este año?")) {
    if (e.type === "status") console.error(`… ${e.message}`);          // avance: "Consultando la base de datos…"
    else if (e.type === "text") process.stdout.write(e.delta);          // la respuesta, trozo a trozo
    else if (e.type === "done") console.log(`\n\n[${e.result.model} · ${e.result.usage.total} tokens · ${e.result.ms} ms]`);
  }
  console.log(agent.getStats()); // preguntas, tiempo promedio, tokens, costo estimado, aciertos de caché
}

// GET /ask?q=...  → text/event-stream. Eventos: status, tool_start, tool_end, text, done, error
function web(port = 3000) {
  createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== "/ask") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const abort = new AbortController();
    res.on("close", () => abort.abort()); // si el usuario cierra la pestaña, se deja de gastar tokens
    try {
      // En producción: identifica al usuario de TU sesión (no del query string) para el rate limit y `views`
      for await (const e of agent.askStream(url.searchParams.get("q") || "", { signal: abort.signal, context: { userId: req.socket.remoteAddress } })) {
        res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      }
    } catch (error: any) {
      res.write(`event: error\ndata: ${JSON.stringify({ message: error.message })}\n\n`);
    }
    res.end();
  }).listen(port, () => console.log(`SSE en http://localhost:${port}/ask?q=...`));
}

// En el navegador:
//   const es = new EventSource("/ask?q=" + encodeURIComponent(pregunta));
//   es.addEventListener("text",       (e) => (salida.textContent += JSON.parse(e.data).delta));
//   es.addEventListener("tool_start", ()  => (salida.textContent = ""));      // lo escrito antes de las herramientas era un preámbulo
//   es.addEventListener("done",       ()  => es.close());

consola().then(() => web());
