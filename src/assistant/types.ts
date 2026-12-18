// src/assistant/types.ts
import type { z } from "zod";
import type { DBConfig, SchemaContext } from "../types";

export type AssistantLanguage = "es" | "en";

/** Contexto de una petición: quién pregunta y de qué conversación. */
export interface AssistantContext {
  /** Identificador libre del usuario/cuenta (lo usan `views`, `authorize` y la auditoría). */
  userId?: string;
  /** Datos propios de la app (tenant, rol, etc.). Se pasan tal cual a los hooks. */
  tenant?: Record<string, unknown>;
  /** Fecha de hoy YYYY-MM-DD (se calcula sola si no se envía). */
  today?: string;
}

// ---------------------------------------------------------------- Proveedores

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, any>;
}

export interface ToolCall {
  callId: string;
  name: string;
  /** JSON en texto, tal como lo devuelve el modelo. */
  arguments: string;
}

export type ProviderInputItem =
  | { role: "user" | "assistant"; text: string }
  | { type: "tool_result"; callId: string; name: string; output: string; isError?: boolean };

export interface ProviderUsage {
  input: number;
  cached: number;
  output: number;
}

export interface ProviderStep {
  id: string;
  model?: string;
  text: string;
  toolCalls: ToolCall[];
  usage: ProviderUsage;
}

/** Contrato común de los proveedores de IA (OpenAI, Gemini o uno propio). */
export interface AIProvider {
  readonly name: string;
  model(): string;
  limits?(): { maxRounds?: number; maxToolCalls?: number };
  complete(params: {
    instructions: string;
    input: ProviderInputItem[];
    tools: ToolDefinition[];
    previousId?: string;
    model?: string;
  }): Promise<ProviderStep>;
  /**
   * Opcional: igual que `complete`, pero avisa con `onText` cada trozo de texto según llega.
   * Si tu proveedor no lo implementa, `askStream` entrega la respuesta completa de una vez.
   */
  completeStream?(
    params: {
      instructions: string;
      input: ProviderInputItem[];
      tools: ToolDefinition[];
      previousId?: string;
      model?: string;
    },
    onText: (delta: string) => void,
  ): Promise<ProviderStep>;
  /** Mensaje legible para un error del proveedor, o null si no lo reconoce. */
  describeError(error: unknown, model?: string): string | null;
}

export interface OpenAIProviderConfig {
  apiKey: string;
  model?: string;
  baseURL?: string;
  maxOutputTokens?: number;
  maxRounds?: number;
  maxToolCalls?: number;
}

export interface GeminiProviderConfig {
  apiKey: string;
  model?: string;
  /** Modelo al que se cambia si el principal responde 503 o no responde a tiempo. */
  fallbackModel?: string;
  /**
   * "generate" (por defecto): API clásica generateContent, por fetch, sin dependencias.
   * "interactions": Interactions API de @google/genai (rápida con modelos lite; los grandes pueden no responder).
   */
  api?: "generate" | "interactions";
  /** Razonamiento del modelo en modo "generate": "low" responde más rápido. */
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
  /** Tiempo máximo por llamada en ms (por defecto 90000). */
  timeoutMs?: number;
  maxOutputTokens?: number;
  maxRounds?: number;
  maxToolCalls?: number;
}

export type ProviderConfig =
  | ({ provider: "openai" } & OpenAIProviderConfig)
  | ({ provider: "gemini" } & GeminiProviderConfig);

// ------------------------------------------------------------ Acceso a datos

export interface RedactConfig {
  /** "hide" (por defecto): las columnas sensibles se ocultan y no se pueden usar. "mask": se consultan con el valor enmascarado. */
  mode?: "hide" | "mask";
  /** Términos extra de nombres de columna sensibles (por ejemplo "cedula"). */
  columns?: string[];
  /** Columnas que NUNCA se tratan como sensibles aunque coincidan (por ejemplo "address_type"). */
  allowColumns?: string[];
  /** Patrones propios para enmascarar dentro de cualquier texto. */
  patterns?: Array<{ regex: RegExp; replace?: string }>;
  /** false = sin la lista por defecto (solo `columns`). */
  defaults?: boolean;
}

export interface AccessConfig {
  /** Protección de datos personales: true, o una configuración. Apagada por defecto. */
  redact?: boolean | RedactConfig;
  /** Si se define, SOLO estas tablas son visibles para el modelo. */
  allowTables?: string[];
  /** Tablas que nunca son visibles (gana sobre allowTables). */
  denyTables?: string[];
  /**
   * Columnas ocultas: lista global (`["password"]`) o por tabla (`{ users: ["password"] }`).
   * Las consultas que las nombren, o que usen `*` sobre una tabla con columnas ocultas, se rechazan.
   */
  denyColumns?: string[] | Record<string, string[]>;
  /**
   * Multi-tenant: devuelve, por cada nombre de tabla visible, un SELECT que la define ya
   * filtrada (se inyecta como CTE). Con esto el modelo solo ve esas "tablas virtuales".
   * Requiere MySQL 8+ o MariaDB 10.2+.
   */
  views?: (ctx: AssistantContext) => Record<string, string>;
  /** Filas máximas por consulta (por defecto 100). */
  maxRows?: number;
  /** Segundos máximos por consulta (por defecto 5). */
  timeoutSeconds?: number;
}

// ----------------------------------------------------------------- Escrituras

export interface WritesConfig {
  /** Interruptor general. Por defecto false: sin esto el modelo ni ve las herramientas de acción. */
  enabled: boolean;
  /** Tablas donde el SQL de cambio puede escribir. Vacío = ninguna (el SQL libre queda apagado). */
  allowTables?: string[];
  /** Operaciones permitidas en el SQL de cambio. Por defecto ["INSERT","UPDATE"]. */
  allowOperations?: Array<"INSERT" | "UPDATE" | "DELETE">;
  /** Filas máximas que puede tocar un cambio (por defecto 50). Más que eso se rechaza. */
  maxAffectedRows?: number;
  /** Minutos que dura una propuesta pendiente (por defecto 15). */
  proposalTtlMinutes?: number;
  /** Operaciones que exigen escribir una frase exacta en vez de un "sí". Por defecto ["DELETE"]. */
  typedConfirmationFor?: Array<"INSERT" | "UPDATE" | "DELETE">;
  /** Acciones propias de la app (se suman al SQL de cambio, o lo reemplazan si `allowTables` está vacío). */
  actions?: CustomAction[];
  /** Hook por petición: false = ese usuario no puede escribir. */
  authorize?: (ctx: AssistantContext) => boolean | Promise<boolean>;
  /** Hook de auditoría: se llama al preparar, ejecutar, rechazar o cancelar. */
  audit?: (event: AuditEvent) => void | Promise<void>;
}

export interface AuditEvent {
  type: "prepared" | "executed" | "rejected" | "cancelled" | "failed";
  proposalId: string;
  action: string;
  userId?: string;
  summary: string;
  detail?: string;
  at: string;
}

export interface Prepared {
  /** Texto para mostrar al usuario: qué cambiaría. */
  summary: string;
  /** Datos que `execute` recibirá (los guarda el servidor; el modelo nunca los edita). */
  payload?: unknown;
  /** Si se define, la acción es delicada y se aprueba escribiendo esta frase exacta. */
  confirmPhrase?: string;
}

/** Acción propia: `prepare_<name>` propone, `execute_action` ejecuta tras la aprobación. */
export interface CustomAction<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  input: Shape;
  prepare(args: z.infer<z.ZodObject<Shape>>, ctx: AssistantContext): Promise<Prepared> | Prepared;
  execute(payload: any, ctx: AssistantContext): Promise<unknown> | unknown;
}

export interface Proposal {
  id: string;
  conversationId: string;
  action: string;
  summary: string;
  payload: unknown;
  confirmPhrase?: string;
  /** Número de turno en que se preparó: no se puede aprobar en el mismo turno. */
  turn: number;
  expiresAt: number;
  status: "pending" | "done" | "cancelled";
}

/** Dónde se guardan las propuestas pendientes. Por defecto, en memoria. */
export interface ProposalStore {
  save(proposal: Proposal): Promise<void> | void;
  get(id: string): Promise<Proposal | undefined> | Proposal | undefined;
  update(proposal: Proposal): Promise<void> | void;
  listPending(conversationId: string): Promise<Proposal[]> | Proposal[];
}

// --------------------------------------------------------------------- Prompts

export interface PromptsConfig {
  /** Reemplaza TODO el prompt base. Puedes usar {{businessDescription}}, {{today}}, {{policies}}, {{rules}}. */
  system?: string;
  /** false = sin las políticas por defecto (eficiencia, periodos de fechas, ids…): quedan solo las reglas esenciales. */
  defaultPolicies?: boolean;
  /** Reemplaza las políticas por defecto por las tuyas (una línea cada una). */
  policies?: string[];
  /** Líneas que se añaden a las reglas (después de las de `context.customInstructions`). */
  extraRules?: string[];
  /** Nombre que usa el asistente ("el asistente de Acme"). */
  assistantName?: string;
}

// --------------------------------------------------------------- Config global

export interface AssistantConfig {
  database: DBConfig;
  ai: ProviderConfig | AIProvider;
  language?: AssistantLanguage;
  /** Descripción del negocio, tablas, ejemplos y reglas (el mismo `SchemaContext` de la librería). */
  context?: SchemaContext;
  access?: AccessConfig;
  writes?: WritesConfig;
  prompts?: PromptsConfig;
  /** Mensajes por minuto y por usuario (por defecto 15; 0 = sin límite). */
  rateLimitPerMinute?: number;
  /** Mensajes de historial que se reenvían al modelo (por defecto 20). */
  historyMessages?: number;
  /** Rondas de herramientas por pregunta (por defecto 6) y llamadas totales (por defecto 8). */
  maxRounds?: number;
  maxToolCalls?: number;
  proposalStore?: ProposalStore;
  /** Cachés para responder más rápido y gastar menos. Por defecto: esquema 300 s, resultados 60 s. `false` = sin cachés. */
  cache?: false | CacheOptions;
  /** Precios en USD por millón de tokens `[entrada, salida]` por modelo, para estimar el costo. Se suman a los conocidos. */
  pricing?: Record<string, [number, number]>;
  logLevel?: "error" | "warn" | "info" | "debug" | "none";
}

export interface CacheOptions {
  /** Segundos que se reutiliza el esquema leído de la base (0 = sin caché). Por defecto 300. */
  schemaSeconds?: number;
  /** Resultados de `run_query`: `false` o `{ ttlSeconds (60), maxEntries (200) }`. Se invalidan al ejecutar cualquier cambio. */
  results?: boolean | { ttlSeconds?: number; maxEntries?: number };
}

export interface ToolUsed {
  name: string;
  arguments: string;
  ok: boolean;
}

export interface AskOptions {
  /** Conversación a continuar. Si no existe, se crea (y se devuelve su id). */
  conversationId?: string;
  /** Historial propio (si no usas el que guarda la librería en memoria). */
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  context?: AssistantContext;
  /** Idioma de esta pregunta (por defecto el de la configuración): se puede cambiar en cada llamada. */
  language?: AssistantLanguage;
  /** Cancela la pregunta (por ejemplo, cuando el usuario cierra la pestaña): no se gastan más tokens. */
  signal?: AbortSignal;
}

/** Eventos de `askStream`, en el orden en que ocurren. */
export type AskEvent =
  /** Avance legible para mostrar al usuario ("Consultando la base…"). */
  | { type: "status"; message: string }
  /** El modelo pidió una herramienta. Si ya mostrabas texto, era un preámbulo: puedes borrarlo. */
  | { type: "tool_start"; name: string; arguments: string }
  | { type: "tool_end"; name: string; ok: boolean; ms: number; cached?: boolean }
  /** Un trozo de la respuesta, tal como lo escribe el modelo. */
  | { type: "text"; delta: string }
  /** Resultado completo (el mismo que devuelve `ask`). */
  | { type: "done"; result: AskResult };

export interface AskStats {
  asks: number;
  errors: number;
  avgMs: number;
  tokens: { input: number; cached: number; output: number; total: number };
  estimatedCostUsd: number | null;
  toolCalls: number;
  cache: { resultHits: number; resultMisses: number };
}

export interface AskHistoryItem {
  at: string;
  question: string;
  ms: number;
  ok: boolean;
  model: string;
  tools: string[];
  tokens: number;
}

export interface AskResult {
  conversationId: string;
  answer: string;
  toolsUsed: ToolUsed[];
  provider: string;
  model: string;
  usage: { input: number; cached: number; output: number; total: number; estimatedCostUsd?: number };
  /** Duración total en milisegundos. */
  ms: number;
  /** Propuestas de cambio pendientes de aprobación después de este turno. */
  pendingActions: Array<{ id: string; action: string; summary: string; confirmPhrase?: string }>;
  /** Cambios ejecutados en este turno. */
  executedActions: Array<{ id: string; action: string; summary: string }>;
}
