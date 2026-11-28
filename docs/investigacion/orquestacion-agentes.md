# ¿Se puede agregar orquestación de agentes de IA a una app?

Fecha de consulta: 2026-11-28. Pregunta: *"la app no tiene la cosa de orquestar agentes de IA, ¿se le podría agregar?"*

## Respuesta corta

Sí. La orquestación no es magia: es un **loop de agente + herramienta de delegación + sesiones** (y cancelación). Ya existe como patrón estándar en los SDKs grandes (OpenAI Agents SDK, LangGraph, Claude Code) y como **protocolo abierto** para cruzar de una app a otra (MCP para herramientas, A2A para agentes).

Además, **la app que estás usando ya lo tiene**: DeepAI Code expone agentes hijos (`delegate_task`), estado/cancelación (`task_status`, `task_cancel`), catálogo de modelos por proveedor (`orchestrator_capabilities`) y tareas programadas. En esta sesión el catálogo en vivo devuelve `appOwnedSubagents: true`, `maxBatchThreads: 20` y tres proveedores capaces de correr hijos (`deepai`, `deepai-deepseek`, `deepai-opencode`).

## Evidencia (fuentes primarias)

| Afirmación | Fuente | Fecha |
|---|---|---|
| MCP es un estándar abierto para conectar apps de IA con sistemas externos: datos, herramientas y flujos de trabajo. | https://modelcontextprotocol.io/docs/getting-started/intro | 2026-11-28 |
| A2A es un protocolo abierto de comunicación e interoperabilidad **entre apps agénticas**; la propia doc lo separa así: *"connect agents to tools and data through MCP, and to other agents through A2A"*. | https://a2a-protocol.org/latest/ | 2026-11-28 |
| El SDK de OpenAI trae orquestación como concepto de primera clase y la divide en dos formas: **orquestación vía LLM** (agentes como herramientas, *handoffs*) y **vía código** (determinista). | https://openai.github.io/openai-agents-python/multi_agent/ | 2026-11-28 |
| LangGraph se define como *"low-level orchestration framework and runtime for long-running, stateful agents"*: el estado y el grafo son la pieza central, no el prompt. | https://docs.langchain.com/oss/python/langgraph/overview | 2026-11-28 |
| Claude Code ya documenta subagentes y *agent teams* (agentes en paralelo con su propio contexto). | https://code.claude.com/docs/en/sub-agents | 2026-11-28 |
| La app de este hilo ofrece delegación real: `delegate_task` (async/wait, `clientRequestId`), `task_status`, `task_cancel`, `orchestrator_capabilities` con `providers[].canRunChildTask`. | Catálogo MCP en vivo de esta sesión (herramientas + `orchestrator_capabilities`) | 2026-11-28 |

## Qué hace falta para agregarla (checklist)

1. **Loop de agente**: modelo + historial + herramientas, con tope de pasos. Sin esto no hay agente, solo un chat.
2. **Herramienta de delegación**: una tool `delegate(task, target)` que arranca un hijo y devuelve un `taskId`. Es el 90% de la "orquestación".
3. **Sesiones y contexto aislado**: el hijo no debe heredar el hilo entero (se dispara el costo) ni perder lo esencial (brief + hallazgos previos).
4. **Ciclo de vida**: estado, timeout, cancelación, y un lugar donde el resultado quede publicado (acá: `task_status` + notificación al padre).
5. **Selección de modelo/proveedor**: tabla de capacidades (quién puede correr hijos, qué modelos hay). `orchestrator_capabilities` es exactamente eso.
6. **Interoperabilidad** (opcional): MCP para exponer herramientas y A2A para hablar con agentes de otra app.
7. **Límites y costos**: cuántos hijos en paralelo (acá 20), quién paga, y observabilidad (trazas).

## Discrepancias y límites

- No encontré documentación pública de DeepAI Code: todo lo de la app sale de su superficie MCP en vivo, no de una web. Eso describe **esta** instalación, no una promesa de producto.
- "Orquestar" se usa para dos cosas distintas: (a) un agente que reparte subtareas a otros agentes, (b) un workflow fijo en código. Los SDKs soportan ambas; la diferencia es quién decide el siguiente paso (el LLM o el código).
- Tener A2A/MCP no garantiza orquestación: son transporte. La lógica de reparto sigue siendo tuya.
