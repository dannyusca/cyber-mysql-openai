#!/usr/bin/env node
// src/cli/ask.ts
// Prueba el asistente desde la consola con un archivo de configuración:
//   npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json "¿Cuánto vendimos ayer?"
//   npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json        (chat interactivo)
import { createInterface } from "readline/promises";
import { CyberAgent } from "../assistant/agent";
import { loadConfigFile } from "../assistant/configFile";

function fail(message: string): never {
  console.error(`cyber-mysql-openai-ask: ${message}`);
  process.exit(1);
}

async function main() {
  try {
    (await import("dotenv")).config();
  } catch {
    /* opcional */
  }
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log("Usage: cyber-mysql-openai-ask --config <file.json> [--no-stream] [question]\nThe answer is written live as the model produces it. Without a question it opens an interactive chat. Secrets come from .env / environment.");
    return;
  }
  const i = args.indexOf("--config");
  const path = i >= 0 ? args[i + 1] : "cyber-agent.config.json";
  const question = args.filter((a, idx) => !a.startsWith("--") && idx !== i + 1).join(" ").trim();

  const agent = new CyberAgent(loadConfigFile(path));
  const stream = !args.includes("--no-stream");
  // Escribe la respuesta según llega; el avance y los datos técnicos van por stderr para no mezclarlos con la respuesta.
  const ask = async (text: string, conversationId?: string) => {
    if (!stream) {
      const r = await agent.ask(text, { conversationId });
      console.log(`\n${r.answer}\n`);
      return r;
    }
    let shown = false;
    let result;
    process.stdout.write("\n");
    for await (const e of agent.askStream(text, { conversationId })) {
      if (e.type === "status" && !shown) process.stderr.write(`\r\x1b[2K… ${e.message}`);
      else if (e.type === "tool_start") {
        process.stderr.write(`\r\x1b[2K… ${e.name}`);
        if (shown) process.stdout.write("\n"); // lo escrito antes de usar herramientas era un preámbulo
      } else if (e.type === "text") {
        if (!shown) process.stderr.write("\r\x1b[2K");
        shown = true;
        process.stdout.write(e.delta);
      } else if (e.type === "done") result = e.result;
    }
    process.stderr.write("\r\x1b[2K");
    process.stdout.write("\n\n");
    return result!;
  };
  const footer = (r: Awaited<ReturnType<CyberAgent["ask"]>>) => {
    const cost = r.usage.estimatedCostUsd !== undefined ? ` · ~$${r.usage.estimatedCostUsd}` : "";
    console.log(`[${r.model} · ${r.toolsUsed.length} tools · ${r.usage.total} tokens${cost} · ${(r.ms / 1000).toFixed(1)} s]`);
  };
  try {
    if (question) return footer(await ask(question));
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let conversationId: string | undefined;
    for (;;) {
      const text = (await rl.question("> ")).trim();
      if (!text || ["exit", "salir", "quit"].includes(text.toLowerCase())) break;
      const r = await ask(text, conversationId);
      conversationId = r.conversationId;
      footer(r);
    }
    rl.close();
    const stats = agent.getStats();
    if (stats.asks > 1) console.log(`${stats.asks} preguntas · ${stats.tokens.total} tokens · ${stats.avgMs} ms promedio · caché: ${stats.cache.resultHits} aciertos`);
  } finally {
    await agent.close();
  }
}

main().catch((error) => fail(error?.message || String(error)));
