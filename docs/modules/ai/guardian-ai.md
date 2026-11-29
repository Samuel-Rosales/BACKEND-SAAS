# Módulo de Inteligencia Artificial — Guardián AI (v5.7.0)

Copiloto ejecutivo, analista operativo, tutor interactivo y ejecutor transaccional con soporte multimodal, streaming en vivo (SSE), memoria persistente en PostgreSQL y síntesis neural en español.

## Arquitectura del Módulo (`src/modules/ai/`)

- **`ai.router.ts`**: Clasifica la intención de cada turno (`routeAiIntent`), detecta la ruta activa (`currentRoute`), filtra las herramientas por dominio (`SALES`, `INVENTORY`, `COLLECTIONS`, `FINANCE`, `RESTAURANT`) e incluye el manual operativo completo únicamente cuando es una consulta tutorial.
- **`tools/`**: 38 herramientas declaradas y protegidas por RBAC (`TOOL_PERMISSIONS` + `TOOL_DOMAINS`), divididas en:
  - `sales.tools.ts` (9 herramientas)
  - `inventory.tools.ts` (12 herramientas, incluyendo consulta de movimientos de Kardex, exportación Excel/PDF, ajuste formal de stock con confirmación y órdenes de compra)
  - `collections.tools.ts` (5 herramientas)
  - `finance.tools.ts` (11 herramientas, incluyendo comparativa entre períodos `comparar_periodos_negocio`)
  - `restaurant.tools.ts` (1 herramienta de estado en vivo de mesas y pedidos)
- **`ai.memory.service.ts`**: Persiste y consulta turnos en la tabla PostgreSQL `AiChatMessage` (aislado por `businessId` y `userId`).
- **`ai.tts.service.ts`**: Síntesis neural de voz en español (`audio/wav`) vía Gemini TTS (`gemini-3.8-flash-lite-tts` / `gemini-3.8-flash-tts`) con caché en memoria.

## Endpoints REST (`/api/v1/ai`)

Todos los endpoints requieren autenticación (`Authorization: Bearer <token>`) y contexto de empresa (`x-business-id`).

| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `POST` | `/api/v1/ai/chat` | Consulta estándar (compatible con clientes existentes). Acepta `message`, `history`, `tzOffset`, `localDate`, `currentRoute` y `attachments` (imágenes o audio en base64). |
| `POST` | `/api/v1/ai/chat/stream` | Transmisión en vivo mediante **Server-Sent Events (SSE)** emitiendo eventos `status`, `delta`, `done` y `error`. |
| `GET` | `/api/v1/ai/history` | Retorna los últimos mensajes persistidos del usuario en la empresa activa (`?limit=24`). |
| `DELETE` | `/api/v1/ai/history` | Reinicia y limpia el historial persistente del usuario en la empresa activa. |
| `POST` | `/api/v1/ai/tts` | Sintetiza el texto de una respuesta en audio neural español (`Content-Type: audio/wav`). |
| `GET` | `/api/v1/ai/usage` | Consulta la cuota mensual consumida y disponible de IA para la empresa. |

## Base de Datos

- Tabla **`AiChatMessage`** (migración `20261129120000_add_ai_chat_memory`): almacena `businessId`, `userId`, `role`, `text`, `subagentJson`, `actionsJson`, `suggestedOptions`, `route` y `createdAt` con índices por `(businessId, userId, createdAt)`.
