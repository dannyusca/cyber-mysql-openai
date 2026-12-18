// src/index.ts
export { CyberMySQLOpenAI } from "./agent/cyberMySQLOpenAI";
export { DBManager } from "./db";
export { ResponseFormatter } from "./utils/responseFormatter";
export { cleanSqlResponse } from "./utils/sqlCleaner";
export { Logger } from "./utils";
export { validateQuery, checkQuerySafety } from "./utils/queryValidator";
export { QueryHistory } from "./utils/queryHistory";
export type { QueryRecord } from "./utils/queryHistory";

// Exportar internacionalización
export {
  I18n,
  SupportedLanguage,
  MessageDictionary,
  spanishMessages,
  englishMessages,
  defaultI18n,
} from "./utils/i18n";

// Exportar tipos
export {
  DBConfig,
  OpenAIConfig,
  CyberMySQLOpenAIConfig,
  CacheConfig,
  TranslationResult,
  SQLResult,
  NaturalResponseOptions,
  QueryStreamChunk,
  Reflection,
  LogLevel,
  CacheStats,
  SchemaContext,
  TableContext,
  QueryExample,
  TokenUsage,
  ValidationResult,
} from "./types";

// Exportar sistema de cache
export { MemoryCache } from "./cache/memoryCache";

// Exportar configuraciones predeterminadas
export {
  DEFAULT_OPENAI_CONFIG,
  DEFAULT_DB_CONFIG,
  DEFAULT_MAX_REFLECTIONS,
  DEFAULT_LOG_LEVEL,
  DEFAULT_LOG_DIRECTORY,
  DEFAULT_QUERY_TIMEOUT,
} from "./config";

// Asistente premium: agente con MCP (OpenAI/Gemini), servidor MCP expuesto y acciones con aprobación
export {
  CyberAgent,
  AskError,
  CyberMcpServer,
  createAssistantServer,
  OpenAIProvider,
  GeminiProvider,
  createProvider,
  SafeQueryRunner,
  QueryError,
  WriteManager,
  WriteError,
  analyzeWrite,
  MemoryProposalStore,
  isApproval,
  matchesPhrase,
  buildInstructions,
  loadConfigFile,
  buildConfigFromFile,
} from "./assistant";
export type {
  AssistantConfig,
  AssistantContext,
  AssistantLanguage,
  AskOptions,
  AskResult,
  AIProvider,
  ProviderConfig,
  AccessConfig,
  WritesConfig,
  CustomAction,
  Proposal,
  ProposalStore,
  PromptsConfig,
  AuditEvent,
  McpExposeOptions,
  AssistantConfigFile,
} from "./assistant";
