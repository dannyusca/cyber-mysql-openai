// src/assistant/providers/index.ts
import type { AIProvider, ProviderConfig } from "../types";
import { OpenAIProvider } from "./openai";
import { GeminiProvider } from "./gemini";

export { OpenAIProvider, GeminiProvider };

/** Acepta un proveedor ya creado (propio) o su configuración `{ provider: "openai" | "gemini", ... }`. */
export function createProvider(ai: ProviderConfig | AIProvider): AIProvider {
  if (typeof (ai as AIProvider).complete === "function") return ai as AIProvider;
  const config = ai as ProviderConfig;
  if (config.provider === "openai") return new OpenAIProvider(config);
  if (config.provider === "gemini") return new GeminiProvider(config);
  throw new Error(`Unknown AI provider: ${(config as any).provider}`);
}
