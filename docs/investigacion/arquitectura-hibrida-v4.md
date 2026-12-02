# Auditoría Técnica y Arquitectura Híbrida v4 (`diky-bot-v4`)

**Fecha de auditoría:** 2026-12-01  
**Origen auditado (solo lectura):** `C:\Users\Dex\.gemini\antigravity\scratch\bot_whatsapp_3`  
**Espacio de trabajo v4:** `c:\Users\Dex\.gemini\antigravity\scratch\hibrido bot 4`

---

## 1. Inventario Completo de la Base Heredada (v3)

- **Punto de entrada:** `index.js` (2,880 líneas): inicialización Baileys v7 (`@whiskeysockets/baileys` ^7.0.0), HTTP health server, cola de salida anti-ban (`procesarColaSalida`), enrutamiento de mensajes (`messages.upsert` / `procesarMensaje`), semáforo de concurrencia, métricas de latencia (`latencias`), heartbeat y sincronización de estado.
- **Gestor de comandos:** `commandHandler.js`: carga dinámica de `commands/*.js`, registro de validaciones (`register*Validations`) y despacho (`handleCommand`).
- **Comandos inventariados:** **26 módulos** en `commands/` con **249 triggers registrados** (248 nombres únicos + colisión intencional de `!manga` entre `media.js` y `settings.js`, más `help.js` que aporta datos `__help_data__`):
  - `casino.js` (24), `chinos.js` (11), `duelos2.js` (14), `economy.js` (22), `fun.js` (25), `help.js` (0), `main.js` (6), `market.js` (3), `mascotas.js` (16), `media.js` (23), `minijuegos.js` (11), `novel.js` (2), `ocio.js` (11), `ping.js` (1), `portadas.js` (2), `pptx.js` (1), `pvp.js` (4), `reacciones.js` (1), `settings.js` (19), `social.js` (6), `social_reactions.js` (24), `solo2.js` (7), `stickerAudio.js` (1), `stickers.js` (4), `trivia.js` (10), `waifus.js` (1).
- **Responders de sesión:** `gameResponder.js`, `mangaResponder.js`, `novelaResponder.js`.
- **Persistencia y Auth:** `database.js` (`@libsql/client` / Turso), `turso-auth.js` (`useTursoAuthState`, `clasificarDesconexionAuth`).
- **Servicios externos:** `services/anilist.js`, `services/mangadex.js`.
- **Utilidades (`utils/`):** `antiBanGuard.js`, `apiClient.js`, `avisoSticker.js`, `bienvenidaMensajes.js`, `index.js`, `inputValidator.js`, `kickResolver.js`, `logger.js`, `lruCache.js`, `media.js`, `oleada.js`, `pausaGlobal.js`, `rateLimiter.js`, `reachout.js`, `stickerCache.js`, `stickerExif.js`, `stickerPool.js`, `stickerProcessor.js`, `stickersBienvenida.js`, `stickerSonido.js`, `texto.js`.

---

## 2. Cuellos de Botella Reales Auditados en v3

1. **`utils/stickerExif.js` (`node-webpmux`):** Para inyectar el chunk EXIF de WhatsApp en cada sticker, instancia `new Image()` en JS puro, parsea todos los chunks RIFF/WebP en objetos JS y re-serializa todo el archivo de forma asíncrona, generando presión de GC y alta latencia en buffers grandes/animados.
2. **`utils/texto.js` (`quitarEmojis`):** Ejecuta 8+ pasadas de expresiones regulares Unicode (`KEYCAP`, 4 `KAOMOJI`, `EMOJI` con `\p{Extended_Pictographic}`, `BANNER`, y 3 pasadas de normalización de espacios/saltos) creando múltiples strings intermedios en el heap V8 por cada mensaje/comando saliente.
3. **`utils/rateLimiter.js` (`RateLimiter` + `LRUCache`):** Almacena hasta 10,000 objetos `{ requests: [], count }` en un `Map` de V8 y en cada `.check()` ejecuta `window.requests.filter(...)` creando un nuevo array en cada petición.
4. **`utils/media.js`:** Realiza múltiples `subarray().toString('latin1')` y `Buffer.alloc`/`Buffer.concat` para detección de firmas (`GIF8`, `RIFF/WEBP`, `ANIM`, `ftyp`) y extracción del primer frame `ANMF` (`primerFrameWebp`).
5. **`utils/stickerSonido.js`:** Validación byte-a-byte de streams OGG/Opus (`validarOggOpus`), cálculo de waveform PCM s16le (`calcularWaveformDesdePcm`) con arrays JS y `Math.max(...promedios)`, y escaneo de campos wire-format Protobuf (`escanearCampoBytes`) usando objetos `protobufjs.Reader`.
6. **`utils/antiBanGuard.js`:** El arreglo `envios` usa `splice(0, idx)` (desplazamiento O(N)) y mantiene timestamps en heap JS junto con `Map` de supresiones.
7. **`utils/stickerCache.js`:** Mantiene hasta 500 entradas JSON serializadas en un `Map` de V8 (consumo de heap y presión de GC) y ejecuta RegExp `oe=` en cada validación.
8. **`index.js`:** Normalización de comando con `.normalize("NFD").replace(...)` por cada mensaje entrante, búsqueda lineal `comandosValidos.includes(start)` sobre 248 strings y `latencias.shift()` O(N) en el ring buffer de métricas.

---

## 3. Decisión Arquitectónica v4: Addon Nativo Rust N-API (`native/diky_core.node`)

Se evaluaron tres opciones:
- **Subproceso IPC / Worker binario en Rust:** Descartado para hot paths por latencia de serialización/deserialización IPC por cada llamada y riesgo de procesos huérfanos en Windows.
- **WebAssembly (`wasm32`):** Descartado por requerir copias lineales de memoria en cada `Buffer` WebP/PCM/OGG y menor eficiencia para estructuras persistentes off-heap.
- **Binding nativo N-API v8 en Rust (`cdylib` → `diky_core.node`) con cero crates externos (elegido):**
  - Cero overhead de IPC y acceso zero-copy/directo a `Buffer` de Node.js mediante `napi_get_buffer_info`.
  - Estado persistente (`RateLimiter`, `AntiBanRing`, `StickerCacheStore`, `LatencyTracker`) almacenado **fuera del heap de V8** en memoria nativa de Rust (`VecDeque` / `HashMap`), reduciendo presión del Garbage Collector y RAM total.
  - Carga dinámica de símbolos `napi_*` directamente desde el binario anfitrión `node.exe` (`GetModuleHandleA(NULL)` + `GetProcAddress` en Windows), permitiendo compilar 100% offline con `cargo build --release --offline` y cero dependencias externas en `Cargo.toml`.
  - Integración transparente con fallback controlado en JS si el binario nativo no estuviese presente, preservando 100% la compatibilidad de Baileys v7 y los 249 comandos heredados.
