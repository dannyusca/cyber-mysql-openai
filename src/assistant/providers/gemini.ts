// src/assistant/providers/gemini.ts
// Proveedor Gemini con la Interactions API de @google/genai (peer dependency opcional).
import { randomUUID } from "crypto";
import type {
  AIProvider,
  GeminiProviderConfig,
  ProviderInputItem,
  ProviderStep,
  ToolCall,
  ToolDefinition,
} from "../types";
import { cleanSchema, positiveInt, sleep } from "./util";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_FALLBACK = "gemini-3.5-flash-lite";
const GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_STORED_TURNS = 200;

const isOverloaded = (error: any) => {
  const status = error?.status || error?.statusCode;
  return status === 503 || /\b503\b|high demand|unavailable|overloaded/i.test(error?.message || "");
};
const isTimeout = (error: any) => error?.name === "APIConnectionTimeoutError" || error?.name === "TimeoutError" || /timed out|timeout|aborted/i.test(error?.message || "");
const isTransient = (error: any) => {
  const status = error?.status || error?.statusCode;
  return isOverloaded(error) || status === 429 || /unusable|ECONNRESET|ETIMEDOUT|fetch failed/i.test(error?.message || "");
};

/**
 * Lee la respuesta SSE de `streamGenerateContent`: avisa cada trozo de texto y devuelve una respuesta
 * con la misma forma que `generateContent`. Las partes se conservan tal cual (con sus "thought signatures").
 */
export async function readGeminiStream(res: Response, onText: (delta: string) => void): Promise<any> {
  const parts: any[] = [];
  let usageMetadata: any;
  let finishReason: string | undefined;
  let role = "model";
  const handle = (chunk: any) => {
    const candidate = chunk?.candidates?.[0];
    if (chunk?.usageMetadata) usageMetadata = chunk.usageMetadata;
    if (candidate?.finishReason) finishReason = candidate.finishReason;
    if (candidate?.content?.role) role = candidate.content.role;
    for (const part of candidate?.content?.parts || []) {
      const last = parts[parts.length - 1];
      const mergeable = typeof part.text === "string" && !part.thoughtSignature && last && typeof last.text === "string" && !last.thoughtSignature && Boolean(last.thought) === Boolean(part.thought);
      if (mergeable) last.text += part.text;
      else parts.push({ ...part });
      if (typeof part.text === "string" && part.text && !part.thought) onText(part.text);
    }
  };
  const reader = res.body?.getReader();
  if (!reader) throw new Error("Gemini stream has no body");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let boundary: RegExpExecArray | null;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const event = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const dataLines = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
      if (!dataLines.length) continue;
      try {
        handle(JSON.parse(dataLines.join("\n")));
      } catch {
        /* línea que no es JSON: se ignora */
      }
    }
    if (done) break;
  }
  const tail = buffer.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
  if (tail) {
    try {
      handle(JSON.parse(tail));
    } catch {
      /* resto incompleto: se ignora */
    }
  }
  return { candidates: [{ content: { role, parts }, finishReason }], usageMetadata };
}

export class GeminiProvider implements AIProvider {
  readonly name = "gemini";
  private client: any = null;
  /** Modo "generate": historial por id de paso (la API clásica no guarda estado). */
  private turns = new Map<string, any[]>();

  constructor(private config: GeminiProviderConfig) {
    if (!config.apiKey) throw new Error("GeminiProvider: apiKey is required");
  }

  private getClient(): any {
    if (!this.client) {
      let GoogleGenAI: any;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        ({ GoogleGenAI } = require("@google/genai"));
      } catch {
        throw new Error('Gemini needs the optional package "@google/genai". Install it with: npm install @google/genai');
      }
      this.client = new GoogleGenAI({ apiKey: this.config.apiKey });
    }
    return this.client;
  }

  model(): string {
    return this.config.model || DEFAULT_GEMINI_MODEL;
  }

  limits() {
    return { maxRounds: this.config.maxRounds, maxToolCalls: this.config.maxToolCalls };
  }

  private toInput(items: ProviderInputItem[]): any[] {
    return items.map((item) => {
      if ("type" in item) {
        return { type: "function_result", call_id: item.callId, name: item.name, result: item.output, is_error: Boolean(item.isError) };
      }
      if (item.role === "assistant") return { type: "model_output", content: [{ type: "text", text: item.text }] };
      return { type: "user_input", content: [{ type: "text", text: item.text }] };
    });
  }

  private runInteractions(model: string, p: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string }) {
    return this.getClient().interactions.create(
      {
        model,
        system_instruction: p.instructions,
        input: this.toInput(p.input),
        tools: p.tools.map((tool) => ({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: cleanSchema(tool.inputSchema),
        })),
        generation_config: { max_output_tokens: positiveInt(this.config.maxOutputTokens, 1500) },
        ...(p.previousId ? { previous_interaction_id: p.previousId } : {}),
      },
      // maxRetries 0: los reintentos se hacen aquí con llamadas nuevas (evita un fallo de undici al clonar Request)
      { maxRetries: 0, timeout: 90_000 },
    );
  }

  async complete(params: {
    instructions: string;
    input: ProviderInputItem[];
    tools: ToolDefinition[];
    previousId?: string;
    model?: string;
  }): Promise<ProviderStep> {
    return this.run(params);
  }

  /** Streaming con `streamGenerateContent` (SSE). Con la Interactions API se entrega la respuesta de una vez. */
  async completeStream(
    params: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string; model?: string },
    onText: (delta: string) => void,
  ): Promise<ProviderStep> {
    return this.run(params, onText);
  }

  private async run(
    params: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string; model?: string },
    onText?: (delta: string) => void,
  ): Promise<ProviderStep> {
    const primary = params.model || this.model();
    const fallback = this.config.fallbackModel || DEFAULT_GEMINI_FALLBACK;
    // Si ya se mostró texto al usuario no se cambia de modelo a mitad de respuesta: se informa el error.
    let emitted = false;
    const guarded = onText ? (delta: string) => { emitted = true; onText(delta); } : undefined;
    const canRetry = (error: unknown) => !emitted && (isOverloaded(error) || isTimeout(error));
    let used = primary;
    let step: ProviderStep;
    try {
      step = await this.attempt(primary, params, guarded);
    } catch (error) {
      if (canRetry(error) && fallback && fallback !== primary) {
        used = fallback;
        try {
          step = await this.attempt(fallback, params, guarded);
        } catch (second) {
          if (emitted || !isTransient(second)) throw second;
          await sleep(1500);
          step = await this.attempt(fallback, params, guarded);
        }
      } else if (!emitted && isTransient(error)) {
        await sleep(1500);
        step = await this.attempt(primary, params, guarded);
      } else {
        throw error;
      }
    }
    return { ...step, model: used };
  }

  private async attempt(
    model: string,
    p: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string },
    onText?: (delta: string) => void,
  ): Promise<ProviderStep> {
    if ((this.config.api || "generate") === "interactions") {
      const step = await this.attemptInteractions(model, p);
      if (onText && step.text && !step.toolCalls.length) onText(step.text);
      return step;
    }
    return this.attemptGenerate(model, p, onText);
  }

  // ---- Interactions API (@google/genai): rápida con modelos lite; los grandes pueden no responder
  private async attemptInteractions(
    model: string,
    p: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string },
  ): Promise<ProviderStep> {
    const interaction: any = await this.runInteractions(model, p);
    const toolCalls: ToolCall[] = [];
    for (const step of interaction.steps || []) {
      if (step.type === "function_call") {
        toolCalls.push({ callId: step.id, name: step.name, arguments: JSON.stringify(step.arguments || {}) });
      }
    }
    return {
      id: interaction.id,
      text: String(interaction.output_text || "").trim(),
      toolCalls,
      usage: {
        input: interaction.usage?.total_input_tokens || 0,
        cached: interaction.usage?.total_cached_tokens || 0,
        output: interaction.usage?.total_output_tokens || 0,
      },
    };
  }

  // ---- generateContent (API clásica, por fetch: no necesita @google/genai). Sin estado en el
  // servidor: el historial (con las "thought signatures" del modelo) se guarda aquí por id de paso.
  private async attemptGenerate(
    model: string,
    p: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string },
    onText?: (delta: string) => void,
  ): Promise<ProviderStep> {
    const base: any[] = p.previousId ? [...(this.turns.get(p.previousId) || [])] : [];
    if (p.previousId && !base.length) throw new Error("Gemini: the previous turn is no longer available; ask again");
    const results = p.input.filter((i): i is Extract<ProviderInputItem, { type: "tool_result" }> => "type" in i);
    const messages = p.input.filter((i): i is Extract<ProviderInputItem, { role: "user" | "assistant" }> => "role" in i);
    for (const m of messages) base.push({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.text }] });
    if (results.length) {
      base.push({
        role: "user",
        parts: results.map((r) => ({
          functionResponse: { name: r.name, id: r.callId.startsWith("gen-") ? undefined : r.callId, response: r.isError ? { error: r.output } : { output: r.output } },
        })),
      });
    }

    const generationConfig: any = { maxOutputTokens: positiveInt(this.config.maxOutputTokens, 2048) };
    if (this.config.thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel: this.config.thinkingLevel };
    const body: any = {
      systemInstruction: { parts: [{ text: p.instructions }] },
      contents: base,
      generationConfig,
    };
    if (p.tools.length) {
      body.tools = [
        { functionDeclarations: p.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: cleanSchema(t.inputSchema) })) },
      ];
    }

    const res = await fetch(`${GENERATE_URL}/${model}:${onText ? "streamGenerateContent?alt=sse" : "generateContent"}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.config.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 90_000),
    });
    if (!res.ok) {
      const failed: any = await res.json().catch(() => ({}));
      const error: any = new Error(failed?.error?.message || `HTTP ${res.status}`);
      error.status = res.status;
      throw error;
    }
    const data: any = onText ? await readGeminiStream(res, onText) : await res.json().catch(() => ({}));

    const content = data.candidates?.[0]?.content;
    const parts: any[] = content?.parts || [];
    const toolCalls: ToolCall[] = [];
    for (const part of parts) {
      if (part.functionCall) {
        toolCalls.push({ callId: part.functionCall.id || `gen-${randomUUID()}`, name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) });
      }
    }
    const text = parts.filter((part) => typeof part.text === "string" && !part.thought).map((part) => part.text).join("").trim();
    if (!text && !toolCalls.length && data.candidates?.[0]?.finishReason && data.candidates[0].finishReason !== "STOP") {
      const error: any = new Error(`Gemini stopped: ${data.candidates[0].finishReason}`);
      error.status = 400;
      throw error;
    }

    const id = randomUUID();
    this.turns.set(id, [...base, content || { role: "model", parts: [{ text }] }]);
    while (this.turns.size > MAX_STORED_TURNS) this.turns.delete(this.turns.keys().next().value as string);
    return {
      id,
      text,
      toolCalls,
      usage: {
        input: data.usageMetadata?.promptTokenCount || 0,
        cached: data.usageMetadata?.cachedContentTokenCount || 0,
        output: (data.usageMetadata?.candidatesTokenCount || 0) + (data.usageMetadata?.thoughtsTokenCount || 0),
      },
    };
  }

  describeError(error: any, model?: string): string | null {
    const status = error?.status || error?.statusCode;
    if (/optional package/.test(error?.message || "")) return error.message;
    if (isTimeout(error)) return `Gemini did not answer in time with model "${model || this.model()}". Try a faster model (e.g. gemini-3.5-flash-lite).`;
    if (error?.name === "AbortError" || /ECONNREFUSED|ENOTFOUND|fetch failed/i.test(error?.message || "")) {
      return "Could not reach Gemini. Check the server's internet connection and try again.";
    }
    if (status === 401 || status === 403) return "The Gemini API key is invalid or has no permission.";
    if (status === 429) return "Gemini is rate limiting requests or the quota is exhausted.";
    if (status === 404) return `Model "${model || this.model()}" does not exist or the key has no access to it.`;
    if (status === 400) return `Gemini rejected the request: ${String(error?.message || "").slice(0, 200)}`;
    if (status >= 500) return "Gemini is having problems right now. Try again in a few minutes.";
    return null;
  }
}
