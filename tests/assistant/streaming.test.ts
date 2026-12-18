import { CyberAgent } from "../../src/assistant/agent";
import { readGeminiStream } from "../../src/assistant/providers/gemini";
import { OpenAIProvider } from "../../src/assistant/providers/openai";
import { estimateCostUsd, TtlCache } from "../../src/assistant/cache";
import type { AIProvider, AskEvent, ProviderInputItem, ProviderStep } from "../../src/assistant/types";

type Script = (call: { n: number; input: ProviderInputItem[]; tools: string[] }) => { text?: string; toolCalls?: ProviderStep["toolCalls"]; stream?: string[] };

function fake(script: Script, opts: { streaming?: boolean; model?: string } = {}) {
  let n = 0;
  const seen: Array<{ instructions: string }> = [];
  const run = async (params: any, onText?: (d: string) => void): Promise<ProviderStep> => {
    seen.push({ instructions: params.instructions });
    const part = script({ n: n++, input: params.input, tools: params.tools.map((t: any) => t.name) });
    if (onText) for (const delta of part.stream ?? (part.text ? [part.text] : [])) onText(delta);
    return { id: `r${n}`, text: part.text ?? "", toolCalls: part.toolCalls ?? [], usage: { input: 1000, cached: 0, output: 500 } };
  };
  const provider: AIProvider = {
    name: "fake",
    model: () => opts.model ?? "fake-1",
    complete: (p) => run(p),
    ...(opts.streaming === false ? {} : { completeStream: (p: any, onText: (d: string) => void) => run(p, onText) }),
    describeError: () => null,
  };
  return { provider, seen, calls: () => n };
}

const call = (name: string, args: object) => ({ callId: `c-${Math.random()}`, name, arguments: JSON.stringify(args) });

function makeAgent(provider: AIProvider, extra: any = {}) {
  const agent = new CyberAgent({ database: { host: "x", port: 1, user: "u", password: "p", database: "d" }, ai: provider, rateLimitPerMinute: 0, ...extra });
  const state = { queries: 0, schemaReads: 0 };
  const conn = {
    query: async (q: any) => {
      const sql = typeof q === "string" ? q : q.sql;
      if (/VERSION\(\)/.test(sql)) return [[{ v: "10.11.0-MariaDB" }]];
      if (/^(START|ROLLBACK)/i.test(sql)) return [[]];
      if (/SELECT/i.test(sql)) state.queries += 1;
      return [[{ id: 1, total: 10 }]];
    },
    release: () => {},
  };
  const db = (agent as any).db;
  db.getPool = async () => ({ getConnection: async () => conn });
  db.executeQuery = async (sql: string) => {
    state.schemaReads += 1;
    if (/information_schema\.tables/.test(sql)) return [{ name: "orders" }];
    return [];
  };
  return { agent, state };
}

const collect = async (gen: AsyncGenerator<AskEvent>) => {
  const events: AskEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
};

describe("askStream", () => {
  it("emits status, tool events, text deltas in order and a final done", async () => {
    const { provider } = fake(({ n }) => (n === 0 ? { toolCalls: [call("run_query", { sql: "SELECT id FROM orders" })] } : { text: "Hay 1 pedido.", stream: ["Hay ", "1 ", "pedido."] }));
    const { agent } = makeAgent(provider, { language: "es" });
    const events = await collect(agent.askStream("¿cuántos pedidos?"));
    const types = events.map((e) => e.type);
    expect(types[types.length - 1]).toBe("done");
    expect(types.indexOf("tool_start")).toBeLessThan(types.indexOf("tool_end"));
    expect(types.indexOf("tool_end")).toBeLessThan(types.indexOf("text"));
    expect(events.filter((e) => e.type === "text").map((e: any) => e.delta).join("")).toBe("Hay 1 pedido.");
    expect(events.find((e) => e.type === "status")).toMatchObject({ message: expect.stringMatching(/estructura|Pensando/) });
    const done: any = events[events.length - 1];
    expect(done.result.answer).toBe("Hay 1 pedido.");
    expect(done.result.toolsUsed[0].name).toBe("run_query");
  });

  it("falls back to one text event when the provider cannot stream", async () => {
    const { provider } = fake(() => ({ text: "Respuesta completa" }), { streaming: false });
    const { agent } = makeAgent(provider);
    const events = await collect(agent.askStream("hola"));
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", delta: "Respuesta completa" }]);
  });

  it("stops working when the consumer stops reading", async () => {
    const { provider, calls } = fake(({ n }) => (n < 5 ? { toolCalls: [call("list_tables", {})] } : { text: "fin" }));
    const { agent } = makeAgent(provider);
    for await (const e of agent.askStream("explora")) if (e.type === "tool_start") break;
    await new Promise((r) => setTimeout(r, 50));
    expect(calls()).toBeLessThanOrEqual(2); // no siguió las 6 rondas
  });

  it("throws the provider failure after the events already sent", async () => {
    const provider: AIProvider = { name: "x", model: () => "m", complete: async () => { throw new Error("boom"); }, describeError: () => "Friendly failure" };
    const { agent } = makeAgent(provider);
    await expect(collect(agent.askStream("hola"))).rejects.toThrow("Friendly failure");
    expect(agent.getStats().errors).toBe(1);
  });

  it("honors an AbortSignal", async () => {
    const { provider } = fake(() => ({ text: "x" }));
    const { agent } = makeAgent(provider);
    const ac = new AbortController();
    ac.abort();
    await expect(agent.ask("hola", { signal: ac.signal })).rejects.toThrow(/Cancelled/);
  });
});

describe("caches, stats and options", () => {
  it("reuses the query result and the schema, and clears on demand", async () => {
    const script: Script = ({ n }) => (n % 2 === 0 ? { toolCalls: [call("run_query", { sql: "SELECT id FROM orders" })] } : { text: "ok" });
    const { provider } = fake(script);
    const { agent, state } = makeAgent(provider);
    await agent.ask("uno");
    const afterFirst = { q: state.queries, s: state.schemaReads };
    const second = await agent.ask("dos");
    expect(state.queries).toBe(afterFirst.q); // mismo SELECT: no vuelve a la base
    expect(state.schemaReads).toBe(afterFirst.s); // esquema reutilizado
    expect(second.toolsUsed[0].ok).toBe(true);
    expect(agent.getStats().cache.resultHits).toBe(1);
    agent.clearCaches();
    await agent.ask("tres");
    expect(state.queries).toBeGreaterThan(afterFirst.q);
  });

  it("can disable the caches", async () => {
    const { provider } = fake(({ n }) => (n % 2 === 0 ? { toolCalls: [call("run_query", { sql: "SELECT id FROM orders" })] } : { text: "ok" }));
    const { agent, state } = makeAgent(provider, { cache: false });
    await agent.ask("uno");
    const q = state.queries;
    await agent.ask("dos");
    expect(state.queries).toBeGreaterThan(q);
  });

  it("reports duration, estimated cost for known models and aggregated stats", async () => {
    const { provider } = fake(() => ({ text: "ok" }), { model: "gpt-4.1-mini" });
    const { agent } = makeAgent(provider);
    const r = await agent.ask("hola");
    expect(r.ms).toBeGreaterThanOrEqual(0);
    expect(r.usage.estimatedCostUsd).toBeCloseTo((1000 / 1e6) * 0.4 + (500 / 1e6) * 1.6, 6);
    const stats = agent.getStats();
    expect(stats).toMatchObject({ asks: 1, errors: 0, tokens: { total: 1500 } });
    expect(stats.estimatedCostUsd).toBeGreaterThan(0);
    expect(agent.getHistory()[0]).toMatchObject({ question: "hola", ok: true, model: "gpt-4.1-mini" });
  });

  it("does not invent a cost for unknown models unless pricing is given", async () => {
    const { provider } = fake(() => ({ text: "ok" }));
    const a = makeAgent(provider).agent;
    expect((await a.ask("x")).usage.estimatedCostUsd).toBeUndefined();
    expect(a.getStats().estimatedCostUsd).toBeNull();
    const b = makeAgent(fake(() => ({ text: "ok" })).provider, { pricing: { "fake-1": [1, 2] } }).agent;
    expect((await b.ask("x")).usage.estimatedCostUsd).toBeCloseTo(0.002, 6);
  });

  it("lets each question choose its language", async () => {
    const { provider, seen } = fake(() => ({ text: "ok" }));
    const { agent } = makeAgent(provider, { language: "en" });
    await agent.ask("hola", { language: "es" });
    expect(seen[0].instructions).toMatch(/Datos disponibles/);
  });
});

describe("helpers", () => {
  it("TtlCache expires and evicts", async () => {
    const c = new TtlCache<number>(20, 2);
    c.set("a", 1); c.set("b", 2); c.set("c", 3);
    expect(c.get("a")).toBeUndefined();
    expect(c.get("c")).toBe(3);
    await new Promise((r) => setTimeout(r, 30));
    expect(c.get("c")).toBeUndefined();
  });
  it("estimateCostUsd prefers the most specific model name", () => {
    expect(estimateCostUsd("gpt-4.1-mini-2025-04-14", 1e6, 0)).toBe(0.4);
    expect(estimateCostUsd("gpt-4.1", 1e6, 0)).toBe(2);
    expect(estimateCostUsd("gemini-3.5-flash-lite", 1e6, 1e6)).toBeNull();
  });
});

describe("provider streams", () => {
  const sse = (chunks: any[], split: number) => {
    const text = chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("");
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += split) controller.enqueue(bytes.slice(i, i + split));
        controller.close();
      },
    });
    return new Response(stream);
  };
  it("Gemini SSE: reassembles events split across reads, merges text and keeps signatures", async () => {
    const chunks = [
      { candidates: [{ content: { role: "model", parts: [{ text: "Hola " }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ text: "mundo" }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "run_query", args: { sql: "SELECT 1" } }, thoughtSignature: "SIG" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4 } },
    ];
    const deltas: string[] = [];
    const data = await readGeminiStream(sse(chunks, 7), (d) => deltas.push(d));
    expect(deltas).toEqual(["Hola ", "mundo"]);
    const parts = data.candidates[0].content.parts;
    expect(parts[0]).toEqual({ text: "Hola mundo" });
    expect(parts[1]).toMatchObject({ functionCall: { name: "run_query" }, thoughtSignature: "SIG" });
    expect(data.usageMetadata.promptTokenCount).toBe(10);
  });
  it("OpenAI: forwards output_text deltas and returns the completed response", async () => {
    const provider = new OpenAIProvider({ apiKey: "k" });
    const events = [
      { type: "response.output_text.delta", delta: "Hi " },
      { type: "response.output_text.delta", delta: "there" },
      { type: "response.completed", response: { id: "resp_1", output: [{ type: "message", content: [{ type: "output_text", text: "Hi there" }] }], usage: { input_tokens: 5, output_tokens: 2 } } },
    ];
    (provider as any).client = { responses: { create: async () => (async function* () { for (const e of events) yield e; })() } };
    const deltas: string[] = [];
    const step = await provider.completeStream({ instructions: "i", input: [{ role: "user", text: "q" }], tools: [] }, (d) => deltas.push(d));
    expect(deltas.join("")).toBe("Hi there");
    expect(step).toMatchObject({ id: "resp_1", text: "Hi there", usage: { input: 5, output: 2 } });
  });
});
