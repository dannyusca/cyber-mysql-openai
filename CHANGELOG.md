# Changelog

All notable changes to this project will be documented in this file.

## [0.5.2] - 2026-12-18

### Fixed

- **El saludo del servidor MCP reportaba siempre la versión `0.5.0`** (estaba escrita a mano en el código). Ahora se lee del `package.json` del paquete, así que clientes como Claude o Cursor ven la versión real.

### Documentation

- **Guía de despliegue del servidor MCP**: levantarlo en tu servidor con token, HTTPS con nginx, conexión desde Claude Code, Cursor, Gemini CLI y Claude Desktop (`mcp-remote`), y comprobación con `curl`. Está en el README (EN/ES) y en `docs/guia-asistente.md`.
- Gemini funciona sin instalar `@google/genai` (HTTPS directo); el paquete solo hace falta con `api: "interactions"`. Los READMEs decían lo contrario.

## [0.5.1] - 2026-12-18

### Security

- **Vulnerabilidades de dependencias corregidas (`npm audit`: 0).** `zod` 3.25 → **4.6** (denegación de servicio por memoria al validar colecciones enormes, GHSA-mrhx-c7xc-m3w5), `openai` 5 → **6** (necesario para aceptar zod 4; se evitó la 7 porque exige Node 22) y `cross-spawn` (inyección de comandos en Windows, vía el SDK de MCP). **`mysql2` 3.24 → 3.27** (inyección SQL crítica, SNYK-JS-MYSQL2-23188839, corregida desde la 3.25.0). Para las dependencias de desarrollo (`glob` y `minimatch`, usados por Jest) se fijaron versiones corregidas con `overrides`.

### Fixed

- **Documentación de los comandos `npx`**: `npx cyber-mysql-openai-init` solo funciona si el paquete ya está instalado; sin instalar, `npx` busca un paquete con ese nombre y da 404. Ahora todo usa `npx -p cyber-mysql-openai <comando>` (README, guía, ayuda de los CLI, `ASISTENTE.md` y la configuración de Claude Desktop).

### Changed

- **Publicación con Trusted Publishing**: el workflow actualiza npm (>= 11.5.1) para poder publicar por OIDC sin token una vez configurado el Trusted Publisher en npmjs.com. `NPM_TOKEN` queda como respaldo mientras tanto.
- Si usas `writes.actions` con tu propio `zod` 3, sigue funcionando (el SDK de MCP acepta zod 3 y 4); la librería usa zod 4 internamente.

## [0.5.0] - 2026-12-18

### Added

- **Asistente premium con MCP (`CyberAgent`)** — Agente que une la IA con un servidor MCP en memoria de tu base de datos, funciona con **cualquier** esquema MySQL/MariaDB. Herramientas: `list_tables`, `describe_table`, `run_query`; recurso `db://schema` generado desde el esquema real y tu `SchemaContext`. Conversaciones con historial, límites de rondas/herramientas, rate limit por usuario y conteo de tokens.
- **Multi-proveedor de IA** — `ai: { provider: "openai" | "gemini", ... }` o tu propio `AIProvider`. OpenAI usa la API Responses; Gemini usa la Interactions API con reintento y modelo de respaldo (`@google/genai` es peer dependency opcional).
- **Servidor MCP expuesto** — `CyberMcpServer` (stdio o HTTP) y CLI `cyber-mysql-openai-mcp` para conectar Claude Desktop, Cursor u otros agentes. Seguro por defecto: solo lectura, HTTP con token Bearer, escucha solo en `127.0.0.1`.
- **Consulta segura (`SafeQueryRunner`)** — Un solo SELECT analizado con `node-sql-parser`, tablas permitidas/denegadas, columnas ocultas, `access.views` para multi-tenant, transacción de solo lectura, timeout y límite de filas.
- **Cambios con aprobación (apagados por defecto)** — `writes.enabled` es el interruptor. El modelo solo *propone*; el servidor verifica la aprobación (un "sí" o "yes" en un turno posterior; lo delicado exige una frase exacta como `DELETE orders 3`). SQL de cambio con tablas y operaciones permitidas, `WHERE` obligatorio, máximo de filas y transacción con rollback. Acciones propias (`writes.actions`), hook `authorize` y auditoría (`audit`). En el servidor MCP expuesto la aprobación se pide al usuario del cliente (elicitation).
- **Protección de datos personales (`access.redact`)** — Oculta del esquema y de las consultas las columnas sensibles (correo, teléfono, cédula, contraseña, etc., en ES/EN), bloquea `SELECT *` sobre tablas que las tengan y enmascara en los resultados correos, tarjetas (validadas por Luhn), SSN, IPv4 y patrones propios. Modo `"mask"` para consultarlas enmascaradas. Ideal porque los datos viajan a OpenAI/Gemini.
- **Esquema enriquecido** — `describe_table` devuelve tipos completos, nulabilidad, valores por defecto, comentarios de tabla y columna, índices, claves foráneas, filas aproximadas y tamaño; `list_tables` incluye `table_count` y `column_count` exactos (el modelo no cuenta de memoria).
- **`run_query` más guiado** — Devuelve `execution_ms`; su descripción y el prompt incluyen reglas de fechas ("últimos N meses" = N periodos completos), agregar en SQL y no inventar filtros.
- **Streaming (`agent.askStream`)** — La respuesta se escribe poco a poco, con eventos `status` (avance legible), `tool_start`/`tool_end`, `text` y `done`. OpenAI (Responses API) y Gemini (`streamGenerateContent`) lo hacen nativamente; un proveedor propio sin `completeStream` entrega la respuesta de una vez. Se cancela con `break` o `signal: AbortSignal`. `cyber-mysql-openai-ask` escribe en vivo (`--no-stream` para desactivarlo). Ejemplo con SSE: `examples/agent-5-streaming.ts`.
- **Cachés** (portadas del módulo clásico, ahora seguras para multi-tenant) — esquema (300 s) y resultados de `run_query` (60 s, clave = SQL final con vistas del tenant, se vacía al ejecutar cambios). `cache: false` para desactivar; `agent.clearCaches()`.
- **Estadísticas, historial y costo estimado** — `agent.getStats()`, `agent.getHistory()`, `result.ms`, `result.usage.estimatedCostUsd` (solo con precio conocido o `pricing` propio; no se inventa). Idioma por pregunta (`ask(texto, { language })`).
- **Wizard de configuración (`npx cyber-mysql-openai-init`)** — Pregunta por tu negocio (tipo, descripción, glosario, reglas, tablas/columnas privadas, datos personales, proveedor y modelo, preguntas frecuentes, cambios con aprobación) y genera la configuración en **JSON o TypeScript** (a elección), un `.env` de ejemplo (nunca pide ni escribe claves), `cyber-agent.evals.json` y un `ASISTENTE.md` con lo decidido y lo que falta. Plantillas por industria (comercio, restaurante, clínica, SaaS, genérico). `--analyze` lee solo nombres de tablas y columnas para sugerir qué ocultar y qué códigos documentar. Modo no interactivo con `--yes --answers`.
- **Configuración por archivo JSON** — `loadConfigFile()` / `buildConfigFromFile()`; el CLI MCP acepta `--config`; nuevo CLI `cyber-mysql-openai-ask` para probar desde consola (una pregunta o chat). El archivo rechaza claves y contraseñas: salen del entorno.
- **Documentación** — Tabla de modelos por proveedor y orden de impacto para mejorar respuestas; escalera de ejemplos `examples/agent-1-basico.ts` … `agent-4-avanzado.ts`.
- **Políticas de prompt opcionales** — Las reglas que dependen del criterio del negocio (eficiencia, periodos completos, ids internos) pasaron a `prompts.defaultPolicies` / `prompts.policies`; el prompt base solo conserva las reglas esenciales. Ejemplos de los prompts antiguos neutralizados (sin `$` ni nombres de producto).
- **Evaluación de prompts** — `scripts/eval-agent.js` corre un set de preguntas con su respuesta correcta en SQL (`truthSql`) y marca ✅/❌, para madurar el contexto con datos. `scripts/try-agent.js` para pruebas manuales.
- **Guía** — [docs/guia-asistente.md](docs/guia-asistente.md): cómo adaptarlo a cualquier negocio, referencia de opciones, recetas, rendimiento por modelo y ciclo de mejora.
- **Prompts configurables** — `prompts.system` (con `{{variables}}`), `prompts.extraRules`, `prompts.assistantName`, `context.customInstructions`, español e inglés.

### Changed

- **Node.js 18 o superior** — Requerido por el SDK de MCP (`engines.node >= 18`).
- Nuevas dependencias: `@modelcontextprotocol/sdk`, `zod`, `node-sql-parser`.

### Migration

Sin breaking changes en `CyberMySQLOpenAI`. Lo nuevo es aditivo (`CyberAgent`, `CyberMcpServer`). Solo necesitas Node 18+.

```ts
import { CyberAgent } from "cyber-mysql-openai";
const agent = new CyberAgent({ database, ai: { provider: "openai", apiKey } });
const { answer } = await agent.ask("¿Cuántos pedidos hubo hoy?");
```

## [0.4.2] - 2026-10-10

### Docs

- **Página de demo** — Badge y enlace a [lce-tech.com/proyectos/cyber-mysql-openai](https://lce-tech.com/proyectos/cyber-mysql-openai) en ambos README, y `homepage` del paquete apuntando a esa página.
- **Features y Roadmap** — Se agregaron streaming, modo agéntico, protección de solo lectura y timeout por consulta. "Respuestas en streaming" figuraba como pendiente aunque se publicó en v0.3.4.
- **README.es.md** — Se eliminaron dos bloques de código vacíos al final del archivo.

Sin cambios en el código.

## [0.4.1] - 2026-10-10

### Docs

- **Buy Me a Coffee** — Enlace actualizado a `buymeacoffee.com/lobo_cyber_ec` en ambos README.

Sin cambios en el código.

## [0.4.0] - 2026-10-10

### Security

- **Protección de solo lectura reforzada** — Nueva función `checkQuerySafety()` aplicada en `executeReadOnlyQuery()`, por lo que cubre todas las rutas de ejecución (modo directo, streaming, agéntico, reflexión y `executeSQL()`). Bloquea, aunque la consulta empiece con `SELECT`:
  - `INTO OUTFILE` / `INTO DUMPFILE` y `LOAD_FILE()` (escritura/lectura de archivos del servidor)
  - `SLEEP()`, `BENCHMARK()`, `GET_LOCK()` (bloqueo del servidor)
  - `FOR UPDATE`, `FOR SHARE`, `LOCK IN SHARE MODE` (bloqueo de filas)
  - Acceso a `mysql.*` y `performance_schema.*`
  - Múltiples sentencias y comentarios ejecutables (`/*! ... */`)
  - Palabras clave de escritura (ej: `EXPLAIN ANALYZE DELETE ...`)
- **Timeout por consulta** — Nueva opción `database.queryTimeout` (default: `30000` ms, `0` = sin límite).
- El pool de conexiones declara explícitamente `multipleStatements: false`.

### Changed

- `validateQuery()` usa las mismas reglas de seguridad. Los errores de schema (tabla/columna inexistente) siguen siendo informativos y ahora se registran en el log.
- Se reemplazó `uuid` por `crypto.randomUUID()` nativo (una dependencia menos).
- `package.json`: `exports` con `types` primero, se eliminó el campo `module` y se agregó `engines.node >= 16`.
- README: badge de DeepWiki ahora usa shields.io (la imagen original no se mostraba) y se documentó el uso de un usuario MySQL de solo lectura.

### Migration

Las consultas que antes se ejecutaban y ahora contienen alguna de las construcciones bloqueadas fallarán con `Query blocked by read-only safety check: ...`. Las consultas que tarden más de 30 s ahora fallan por timeout; para conservar el comportamiento anterior usa `queryTimeout: 0`.

## [0.3.5] - 2026-10-10

### Security

- **mysql2** actualizado a `3.24.5` y rango mínimo elevado a `^3.24.5` — corrige [GHSA-rgwj-5xj2-c3m3](https://github.com/advisories/GHSA-rgwj-5xj2-c3m3) (DoS por descompresión sin límite en el protocolo comprimido de MySQL).
- Dependencias transitivas actualizadas con `npm audit fix`. `npm audit --omit=dev` reporta 0 vulnerabilidades.

### Changed

- Dependencias de desarrollo actualizadas: `@typescript-eslint/*` 8.71.1, `jest` 30.5.2, `ts-jest` 29.4.14, `@types/node` 24.19.2.

Sin cambios en la API — completamente retrocompatible.

## [0.3.2] - 2026-03-07

### Added

- **`lightModel` para subtareas** — Nueva opción `openai.lightModel` (default: `gpt-4o-mini`) que permite usar un modelo más barato para `generateReflection()` y `generateNaturalResponse()`, reservando el modelo principal para la generación SQL. Configurable también con la variable de entorno `OPENAI_LIGHT_MODEL`. Ahorro de costo ~85% en subtareas.
- **`extractTablesFromSQL()`** — Nuevo método interno que parsea el SQL fallido y extrae los nombres de tablas referenciadas para pasar solo su definición al prompt de reflexión (en lugar del schema completo).

### Improved

- **Schema comprimido** — `buildSchemaDescription()` ahora genera un formato ultra-comprimido (~20 tokens/tabla vs ~60 antes). Nuevo formato: `tabla: col1* col2 col3→ref_tabla` donde `*` indica PRIMARY KEY y `→` indica FK. Ahorro de ~66% de tokens en el schema por request.
- **Schema filtrado en reflexión** — `reflectAndFix()` ahora filtra el schema a solo las tablas del SQL fallido antes de enviarlo al LLM, reduciendo el prompt de reflexión en ~60-80%.

### Performance

- Reducción estimada de **50–70% en tokens totales** por request en BDs medianas/grandes.
- Reducción estimada de **60–80% en costo** al combinar schema comprimido + modelo ligero para subtareas.

### Migration

Completamente retrocompatible. Para activar `lightModel` explícitamente:

```typescript
const translator = new CyberMySQLOpenAI({
  openai: {
    apiKey: "...",
    model: "gpt-4o", // Para generateSQL
    lightModel: "gpt-4o-mini", // Para reflexión y formato (default si se omite)
  },
});
```

O con variable de entorno: `OPENAI_LIGHT_MODEL=gpt-4o-mini`

### Fixed

- **Reflection context injection**: `generateReflection()` now correctly injects `businessContext`, `examples`, and `customInstructions` into the `fixSQLError` prompt. Previously, these template variables were left as literal `{businessContext}` text in the prompt sent to OpenAI, severely degrading error correction quality.
- **SQL Cleaner backtick preservation**: Removed the blanket ``replace(/`/g, '')`` call that was stripping MySQL's legitimate backtick-quoted identifiers (e.g., `` `user`.`name` ``). Triple backtick markdown blocks are still properly cleaned.
- **`fixSQLError` template enhancement**: Added `{customInstructions}` placeholder to both Spanish and English `fixSQLError` templates, plus a new instruction (#7) to respect custom rules during error correction.

### Added

- **New tests**: 2 additional test cases in `utils.test.ts` validating that MySQL backtick-quoted identifiers are preserved by `sqlCleaner`.

## [0.3.0] - 2026-02-17

### Added

- **Custom Instructions**: Inject business rules via `context.customInstructions` array
- **Response Style**: Control AI personality with `context.responseStyle` ('concise', 'detailed', 'technical')
- **Query Validation Layer**: Automatic pre-execution validation for dangerous operations, schema mismatches, cartesian products, and missing LIMIT clauses
- **Schema Caching**: Configurable TTL (`schemaTTL`) to reduce database load; manual refresh via `refreshSchema()`
- **Token Usage Tracking**: Detailed token counts (`promptTokens`, `completionTokens`, `totalTokens`) and `estimatedCost` per query
- **Query History**: In-memory log with `getQueryHistory(n)` and `getQueryStats()` methods
- **Advanced Logging**: Structured logging with token usage tracking and prompt/response audit trails

### Enhanced

- **Improved SQL generation prompts**: Better disambiguation, SQL optimization rules, and alias conventions
- **Enhanced error correction**: Reflection now uses schema relationships and context for smarter fixes

## [0.2.0] - Previous version

### Added

- **Business Context**: `SchemaContext` with `businessDescription`, `tables`, and column metadata
- **Foreign Key Relationship Detection**: Automatic FK discovery from `information_schema`
- **Few-shot Examples**: Reference question/SQL pairs via `context.examples`
- **Function Calling**: Structured output with `{ sql, confidence, reasoning }` and automatic text fallback
- **Confidence Scoring**: 0–1 confidence score per query result

## [0.1.10] - 2025-07-09

### Added

- **Intelligent Memory Cache System**: New optional high-performance in-memory cache
  - Intelligent query normalization for maximum cache hits
  - Variable TTL based on query complexity and result size
  - Automatic cleanup of expired entries
  - Real-time statistics and monitoring
  - Memory optimization with configurable limits
  - Methods for dynamic cache control (enable/disable/clear)

### Enhanced

- **Multi-language Support**: Complete bilingual documentation
  - English README.md for international users
  - Spanish README.es.md for Spanish-speaking users
  - Dynamic language switching capabilities
  - Localized error messages and responses

- **NPM Discoverability**: Expanded keywords for better visibility
  - Added relevant tags for MySQL, AI, SQL, OpenAI, etc.
  - Improved package description

- **API Enhancements**: New methods for cache management
  - `getCacheStats()`: Get cache performance metrics
  - `clearCache()`: Clear all cache entries
  - `enableCache()` / `disableCache()`: Dynamic cache control
  - `isCacheEnabled()`: Check cache status

### Documentation

- **Comprehensive Cache Documentation**:
  - Basic usage examples in both READMEs
  - Advanced usage guide in `docs/cache-examples.md`
  - API integration best practices
  - Performance optimization recommendations
- **Technical Guide Updates**: Updated `docs/guia-tecnica.md`
  - Cache system architecture
  - Integration recommendations for APIs
  - Memory management guidelines

### Examples

- **Cache Usage Example**: New `examples/cache-usage.ts`
  - Demonstrates basic cache functionality
  - Shows cache management methods
  - Performance comparison examples

### Infrastructure

- **NestJS Compatibility**: Guidance for NestJS integration
  - Module and service examples
  - Dependency injection patterns
  - Global instance recommendations for cache persistence

### Performance

- **Query Optimization**: Intelligent query normalization
  - SQL query standardization for better cache hits
  - Whitespace and case normalization
  - Parameter extraction and normalization

### Best Practices

- **API Integration Guidelines**:
  - Global instance patterns for cache persistence
  - Memory management recommendations
  - Cache invalidation strategies
  - Multi-user considerations

## [0.1.8] - Previous version

- Initial multi-language support
- Basic query translation functionality
- Error correction system
- Logging system

---

### Migration Guide

#### From 0.1.8 to 0.1.9

The cache system is completely optional and backward compatible. Existing code will continue to work without any changes.

To enable the cache system, simply add the `cache` configuration:

```typescript
const translator = new CyberMySQLOpenAI({
  // ... existing configuration
  cache: {
    enabled: true,
    maxSize: 1000,
    defaultTTL: 300000,
  },
});
```

### Upgrade Recommendations

1. **Enable Cache for APIs**: If you're using the library in an API, enable the cache system for better performance
2. **Use Global Instance**: For APIs, use a global instance to maintain cache across requests
3. **Monitor Cache Performance**: Use `getCacheStats()` to monitor cache hit rates and optimize TTL settings
4. **Consider Memory Usage**: Set appropriate `maxSize` based on your server's memory capacity

### Breaking Changes

None. This release is fully backward compatible.
