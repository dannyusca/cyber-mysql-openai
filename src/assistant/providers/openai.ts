// src/assistant/providers/openai.ts
// Proveedor OpenAI con la API Responses (herramientas + encadenamiento con previous_response_id).
import OpenAI from "openai";
import type {
  AIProvider,
  OpenAIProviderConfig,
  ProviderInputItem,
  ProviderStep,
  ToolCall,
  ToolDefinition,
} from "../types";
import { cleanSchema, positiveInt } from "./util";

export const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";

export class OpenAIProvider implements AIProvider {
  readonly name = "openai";
  private client: OpenAI;

  constructor(private config: OpenAIProviderConfig) {
    if (!config.apiKey) throw new Error("OpenAIProvider: apiKey is required");
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: 90_000,
      maxRetries: 1,
    });
  }

  model(): string {
    return this.config.model || DEFAULT_OPENAI_MODEL;
  }

  limits() {
    return { maxRounds: this.config.maxRounds, maxToolCalls: this.config.maxToolCalls };
  }

  private toInput(items: ProviderInputItem[]): any[] {
    return items.map((item) =>
      "type" in item
        ? { type: "function_call_output", call_id: item.callId, output: item.output }
        : { role: item.role, content: item.text },
    );
  }

  private buildRequest(params: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string; model?: string }) {
    return {
      model: params.model || this.model(),
      instructions: params.instructions,
      input: this.toInput(params.input),
      tools: params.tools.map((tool) => ({
        type: "function" as const,
        name: tool.name,
        description: tool.description ?? null,
        parameters: cleanSchema(tool.inputSchema),
        strict: false,
      })),
      max_output_tokens: positiveInt(this.config.maxOutputTokens, 1500),
      ...(params.previousId ? { previous_response_id: params.previousId } : {}),
    } as any;
  }

  private toStep(response: any, model: string): ProviderStep {
    const toolCalls: ToolCall[] = [];
    const texts: string[] = [];
    for (const item of response.output || []) {
      if (item.type === "function_call") {
        toolCalls.push({ callId: item.call_id, name: item.name, arguments: item.arguments });
      }
      if (item.type === "message") {
        for (const part of item.content || []) if (part.type === "output_text") texts.push(part.text);
      }
    }
    return {
      id: response.id,
      model,
      text: texts.join("\n").trim(),
      toolCalls,
      usage: {
        input: response.usage?.input_tokens || 0,
        cached: response.usage?.input_tokens_details?.cached_tokens || 0,
        output: response.usage?.output_tokens || 0,
      },
    };
  }

  async complete(params: {
    instructions: string;
    input: ProviderInputItem[];
    tools: ToolDefinition[];
    previousId?: string;
    model?: string;
  }): Promise<ProviderStep> {
    const response: any = await this.client.responses.create(this.buildRequest(params));
    return this.toStep(response, params.model || this.model());
  }

  /** Streaming con la API Responses: cada `response.output_text.delta` es un trozo de la respuesta. */
  async completeStream(
    params: { instructions: string; input: ProviderInputItem[]; tools: ToolDefinition[]; previousId?: string; model?: string },
    onText: (delta: string) => void,
  ): Promise<ProviderStep> {
    const stream: any = await this.client.responses.create({ ...this.buildRequest(params), stream: true });
    let final: any = null;
    for await (const event of stream) {
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") onText(event.delta);
      else if (event.type === "response.completed") final = event.response;
      else if (event.type === "response.failed" || event.type === "error") {
        const message = event.response?.error?.message || event.message || "OpenAI stream failed";
        const error: any = new Error(message);
        error.status = 500;
        throw error;
      }
    }
    if (!final) throw new Error("OpenAI stream ended without a final response");
    return this.toStep(final, params.model || this.model());
  }

  describeError(error: any, model?: string): string | null {
    const status = error?.status;
    const code = error?.code || error?.error?.code;
    if (error instanceof OpenAI.APIConnectionError || error?.name === "APIConnectionTimeoutError") {
      return "Could not reach OpenAI. Check the server's internet connection and try again.";
    }
    if (status === 401) return "The OpenAI API key is invalid or was revoked.";
    if (status === 429 && code === "insufficient_quota") return "The OpenAI account has no credit left.";
    if (status === 429) return "OpenAI is rate limiting requests. Wait a moment and try again.";
    if (status === 404 || code === "model_not_found") {
      return `Model "${model || this.model()}" does not exist or the key has no access to it.`;
    }
    if (status === 400) return `OpenAI rejected the request: ${String(error?.error?.message || error.message).slice(0, 200)}`;
    if (status >= 500) return "OpenAI is having problems right now. Try again in a few minutes.";
    return null;
  }
}
