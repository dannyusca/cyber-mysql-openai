// src/assistant/cache.ts
// Cachés pequeñas del asistente (en memoria, con caducidad) y estimación de costo.

/** Caché con caducidad y tamaño máximo (descarta lo más viejo). */
export class TtlCache<T> {
  private items = new Map<string, { at: number; value: T }>();
  hits = 0;
  misses = 0;

  constructor(
    private ttlMs: number,
    private maxEntries = 200,
  ) {}

  get(key: string): T | undefined {
    const item = this.items.get(key);
    if (item && Date.now() - item.at <= this.ttlMs) {
      this.hits += 1;
      return item.value;
    }
    if (item) this.items.delete(key);
    this.misses += 1;
    return undefined;
  }

  set(key: string, value: T): void {
    this.items.delete(key);
    this.items.set(key, { at: Date.now(), value });
    while (this.items.size > this.maxEntries) this.items.delete(this.items.keys().next().value as string);
  }

  clear(): void {
    this.items.clear();
  }
}

/** Precios por millón de tokens `[entrada, salida]` en USD. Los de Gemini cambian: define los tuyos en `pricing`. */
const KNOWN_PRICING: Record<string, [number, number]> = {
  "gpt-4.1": [2.0, 8.0],
  "gpt-4.1-mini": [0.4, 1.6],
  "gpt-4.1-nano": [0.1, 0.4],
  "gpt-4o": [2.5, 10.0],
  "gpt-4o-mini": [0.15, 0.6],
};

/** Costo estimado en USD, o `null` si no se conoce el precio del modelo (no se inventa uno). */
export function estimateCostUsd(model: string, input: number, output: number, custom: Record<string, [number, number]> = {}): number | null {
  const table = { ...KNOWN_PRICING, ...custom };
  const name = model.toLowerCase();
  // el prefijo más largo gana: "gpt-4.1-mini-2025" → "gpt-4.1-mini", no "gpt-4.1"
  const key = Object.keys(table)
    .filter((k) => name === k.toLowerCase() || name.startsWith(`${k.toLowerCase()}-`))
    .sort((a, b) => b.length - a.length)[0];
  if (!key) return null;
  const [pin, pout] = table[key];
  return Math.round(((input / 1e6) * pin + (output / 1e6) * pout) * 1e6) / 1e6;
}
