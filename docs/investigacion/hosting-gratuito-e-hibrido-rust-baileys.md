# Hosting gratuito 24/7 para bot de WhatsApp e híbrido Rust + Baileys

**Fecha de consulta de todas las fuentes:** 2026-12-01.
**Contexto:** Diky Bot V3 (`bot_whatsapp_3`), 248 comandos en Node.js + `@whiskeysockets/baileys` `7.0.0`, `~99 MB` RSS en uso real, 90.5% del tráfico en `!s` (FFmpeg + descarga/subida de videos). El usuario no puede dejar su PC encendida 24/7, no quiere pagar ni perder sus 248 comandos, y pregunta:
1. Si se puede "convertir" Firebase u otra plataforma no pensada para bots en un servidor gratuito 24/7.
2. Si es posible un **híbrido Rust + ecosistema Baileys** para bajar consumo sin reescribir todo.

---

## Síntesis (respuesta corta)

1. **Firebase no sirve gratis para un bot de WhatsApp 24/7:** el plan gratuito (Spark) no permite desplegar Cloud Functions y el plan Blaze exige tarjeta de crédito; además las funciones serverless mueren cuando no reciben peticiones HTTP entrantes y no sostienen un WebSocket saliente 24/7.
2. **Cloudflare Workers + Durable Objects** sí soporta experimentalmente el núcleo Rust/WASM (`@oxidezap/baileyrs`), pero **no sirve para tu bot completo**: el plan Free tiene tope de `10 ms` de CPU por invocación, `128 MB` de RAM y **no puede ejecutar `ffmpeg` ni `child_process`** (imposible hacer tus stickers de video `!s`).
3. **Por qué se acabó Render Free:** Render da `750 h/mes` gratis por workspace (un mes tiene `744 h`, así que **1 solo servicio sí alcanza 24/7**). Se agota antes de fin de mes si tienes **2 o más servicios gratis simultáneos** (se dividen las 750 h) o si se excede el ancho de banda (`100 GB/mes`) o los minutos de build.
4. **Opciones $0 reales hoy (2026-12-01):** (a) **Render Free con 1 solo servicio + tu `worker-pc.js`** para descargar FFmpeg a tu PC cuando esté encendida, (b) **un celular Android viejo / TV Box con Termux** enchufado a tu Wi-Fi (Linux ARM64 real, 2–5 W, IP residencial, $0/mes y sin tarjeta), o (c) **Google Cloud `e2-micro` Always Free** (pide tarjeta y tiene trampa: solo `1 GB/mes` de salida de red gratis, que los videos de `!s` queman en días).
5. **Híbrido Rust + Baileys sin perder tus 248 comandos: SÍ existe.** `@oxidezap/baileyrs` y `WhiskeySockets/whatsapp-rust-bridge` reemplazan solo el núcleo de conexión/Signal por Rust/WASM manteniendo tus comandos JS, pero hoy todavía tienen *gaps* (requieren `listKeys`/`enumerate` en `turso-auth.js` y hay que validar el parche binario de stickers con sonido campos 26/134). Además, **no reducen el peso de FFmpeg ni el ancho de banda de los videos**.

---

## 1. ¿Se puede "convertir" Firebase u otra plataforma no pensada para bots?

### 1.1 Firebase (Spark vs Blaze)
- **Plan Spark (gratis):** no permite desplegar Cloud Functions ([firebase.google.com/pricing](https://firebase.google.com/pricing), consultado 2026-12-01).
- **Plan Blaze (pago por uso, requiere tarjeta):** desbloquea Cloud Functions y hereda cuotas Always Free de Google Cloud / Cloud Run (`2M` peticiones, `180.000 vCPU-s/mes`, `360.000 GiB-s/mes`, `1 GB/mes` de egress en Norteamérica; [cloud.google.com/free](https://cloud.google.com/free), consultado 2026-12-01).
- **Por qué falla para un bot de WhatsApp:** un mes tiene `2.592.000` segundos. Mantener 1 instancia viva 24/7 consume ~14 veces más vCPU-segundos que la cuota gratuita de Cloud Run, y en modo *request-based* el contenedor se congela al no recibir HTTP entrante, matando el WebSocket hacia WhatsApp.

### 1.2 Cloudflare Workers + Durable Objects
- **Qué sí permite:** el plan Free incluye `100.000` peticiones/día, `128 MB` RAM por isolate y Durable Objects con SQLite (`5 GB`, `13.000 GB-s/día`, WebSockets hasta `32 MiB`; [developers.cloudflare.com/workers/platform/limits](https://developers.cloudflare.com/workers/platform/limits), consultado 2026-12-01). El proyecto `@oxidezap/baileyrs` menciona compatibilidad experimental con Cloudflare Workers + Durable Objects ([github.com/oxidezap/baileyrs](https://github.com/oxidezap/baileyrs), consultado 2026-12-01).
- **Por qué NO sirve para Diky Bot completo:**
  1. Tope de **10 ms de CPU** por invocación en Workers Free ([developers.cloudflare.com/workers/platform/limits](https://developers.cloudflare.com/workers/platform/limits)).
  2. **Sin binarios nativos (`ffmpeg`) ni `child_process`**: no puedes convertir videos a WebP/Opus.
  3. Cada mensaje WebSocket cuenta contra la cuota de peticiones/duración (en grupos de 1.915 miembros el volumen entrante es constante).
- **Conclusión:** solo serviría para un bot **100% de texto** (sin `!s`, `!sa`, `!toimg`, ni FFmpeg).

---

## 2. Comparativa de servidores gratuitos reales (verificada 2026-12-01)

| Plataforma | 24/7 real gratis | Tarjeta | RAM / CPU gratis | Límites y trampas reales |
| --- | --- | --- | --- | --- |
| **Render Free** | **Sí (750 h/mes)** si solo corres **1 servicio** | No | `512 MB` / `0.1 CPU` | Duerme tras **15 min** sin tráfico HTTP/WS entrante; las `750 h` se comparten entre todos los servicios del workspace ([render.com/docs/free](https://render.com/docs/free)). |
| **Koyeb Free** | Parcial (1 servicio) | **Sí** (retención temporal $29) | `512 MB` / `0.1 vCPU` | Entra en *Deep Sleep* tras **1 h** sin tráfico entrante ni conexiones entrantes activas ([koyeb.com/docs](https://www.koyeb.com/docs)). |
| **GCP `e2-micro` Always Free** | **Sí (VM Linux real)** | **Sí** | `1 GB` / `0.25 vCPU` (burst) | Solo regiones `us-west1`, `us-central1`, `us-east1`. **Solo 1 GB/mes de egress gratis** ([cloud.google.com/free](https://cloud.google.com/free)): los stickers de video lo agotan y cobran exceso. |
| **Railway Free** | **No** | No | `512 MB` / `1 vCPU` | Solo **$1/mes** de crédito y duerme tras 5–10 min de inactividad ([docs.railway.com/reference/pricing](https://docs.railway.com/reference/pricing)). |
| **Fly.io** | **No** | Sí | Sin plan gratis permanente | Descontinuó el plan hobby gratuito para cuentas nuevas; mínimo ~$2.19/mes + volumen/egress ([fly.io/docs/about/pricing](https://fly.io/docs/about/pricing)). |
| **Android viejo / TV Box + Termux** | **Sí ($0/mes)** | **No** | Según el dispositivo (2–4 GB RAM) | Corre Node.js + FFmpeg nativo en ARM64 Linux, ~2–5 W de consumo eléctrico, **IP residencial** (más natural ante WhatsApp). Requiere tener un equipo viejo conectado al Wi-Fi. |

---

## 3. Híbrido Rust + ecosistema Baileys (sin perder tus 248 comandos)

Sí es técnicamente posible combinar Rust con tu bot actual en JS de **dos formas distintas**:

### Opción A — Híbrido de núcleo: `@oxidezap/baileyrs` / `WhiskeySockets/whatsapp-rust-bridge`
- **Qué es:** mantienes tus 75 archivos JS y 248 comandos, y cambias la capa de socket/protocolo para que Signal, Protobuf binario y App State corran en **Rust compilado a WebAssembly (WASM)** ([github.com/oxidezap/baileyrs](https://github.com/oxidezap/baileyrs), [github.com/WhiskeySockets/whatsapp-rust-bridge](https://github.com/WhiskeySockets/whatsapp-rust-bridge), consultados 2026-12-01).
- **Qué ahorra:** reduce CPU en cifrado Signal (~70% en benchmarks de `whatsapp-rust`) y reduce presión de memoria del protocolo.
- **Limitaciones confirmadas hoy (2026-12-01):**
  - Requiere Node.js `>= 22.3` (ya tienes Node `24.22.1`, esto sí cumple).
  - Exige que tu store personalizado (`turso-auth.js`) implemente `listKeys` y `capabilities.enumerate: true` para recuperación ADV, y algunos eventos cambian (`messaging-history.set` en vez de `contacts.upsert`) ([socket.dev / @oxidezap/baileyrs](https://socket.dev)).
  - **Riesgo con tus stickers con sonido:** `utils/stickerSonido.js` parchea `protobufjs` en JS para inyectar el campo `26` (`audioMessage`) y leer el `134` (`audioStickerMessage`). Al pasar la serialización a Rust/WASM, ese parche JS dejaría de aplicarse salvo que `baileyrs` ya exponga esos campos o soporte raw proto.
  - **No resuelve tu problema de servidor gratis:** FFmpeg y el ancho de banda de videos siguen pesando exactamente lo mismo.

### Opción B — Híbrido de infraestructura (¡ya implementado parcialmente en tu repo!)
- Tu código ya incluye `worker-pc.js` y `utils/stickerPool.js` (`ALLOW_PC_WORKER=1`):
  - **Nodo 24/7 liviano y gratis** (Render Free con **1 solo servicio** + ping HTTP cada 10 min para que no duerma, **o** un celular Android viejo con Termux): solo mantiene WhatsApp conectado, responde los 247 comandos de texto/juegos/moderación (~99 MB RAM, CPU mínima) y consulta `stickers_cache` en Turso.
  - **Tu PC como worker opcional:** cuando tu PC está encendida, se conecta sola por WebSocket al nodo 24/7 y procesa los videos pesados de `!s` con tu CPU. Cuando tu PC está apagada, el nodo 24/7 responde desde `stickers_cache` o usa un perfil liviano (imágenes + videos cortos) para no ahogar el `0.1 CPU` de Render.

---

## 4. Lo que no se pudo confirmar

- Si `@oxidezap/baileyrs` soporta actualmente el campo beta `26` (`StickerMessage.audioMessage`) y `134` (`audioStickerMessage`) sin parchear el binario WASM: no aparece documentado en su README ni changelog público al 2026-12-01.
- El motivo exacto por el que se agotó tu cuenta previa de Render Free (si fue por tener más de 1 servicio compartiendo las `750 h`, por superar `100 GB` de ancho de banda o por minutos de build): habría que revisarlo en el panel *Billing* de tu cuenta de Render.
- Cuánto duraría el cupo de `1 GB/mes` de egress en GCP `e2-micro` con tu uso actual: con `172` stickers de video en ~8 horas (~2–4 MB cada uno), se estima que `1 GB` se consumiría en **1 a 3 días**, pero no se midió el tráfico exacto en bytes de un mes completo.

---

## 5. Fuentes consultadas (2026-12-01)

| Fuente | URL | Fecha |
| --- | --- | --- |
| Firebase Pricing (Spark vs Blaze / Cloud Functions) | https://firebase.google.com/pricing | 2026-12-01 |
| Google Cloud Free Tier (`e2-micro` Always Free y Cloud Run) | https://cloud.google.com/free | 2026-12-01 |
| Cloudflare Workers — Platform Limits (Free CPU, RAM, Durable Objects, WS) | https://developers.cloudflare.com/workers/platform/limits | 2026-12-01 |
| Render — Free Instance Types (`750 h/mes`, spin-down 15 min, WebSockets) | https://render.com/docs/free | 2026-12-01 |
| Koyeb — Docs & Free tier (512 MB, 0.1 vCPU, Deep Sleep 1 h, tarjeta) | https://www.koyeb.com/docs | 2026-12-01 |
| Railway — Pricing Plans (Free $1/mes, sleep 5–10 min) | https://docs.railway.com/reference/pricing | 2026-12-01 |
| Fly.io — Pricing (fin de free tier permanente, Machines/egress) | https://fly.io/docs/about/pricing | 2026-12-01 |
| `oxidezap/baileyrs` (Baileys-compatible sobre Rust/WASM y gaps) | https://github.com/oxidezap/baileyrs | 2026-12-01 |
| `WhiskeySockets/whatsapp-rust-bridge` (puente Rust/WASM) | https://github.com/WhiskeySockets/whatsapp-rust-bridge | 2026-12-01 |
