/**
 * 🤖 DIKY BOT V3 - RENDER + TURSO EDITION
 * Motor: Baileys v7 | DB: Turso Cloud | Deploy: Render
 */
console.log('🚀 [CORE] El servidor Node.js ha arrancado correctamente.');
require('dotenv').config();
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    delay,
    downloadMediaMessage,
    getContentType,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const { Boom } = require('@hapi/boom');
const axios = require('axios');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');

const db = require('./database');
const { useTursoAuthState, clasificarDesconexionAuth } = require('./turso-auth');
const { agregarExifSticker } = require('./utils/stickerExif');
const { StickerPool } = require('./utils/stickerPool');
const { getStats: getStickerCacheStats } = require('./utils/stickerCache');
const { resolverFfmpeg, convertirAWebpBuffer, procesarStickerCompleto, limpiarTemporalesStickers } = require('./utils/stickerProcessor');
const { esError463, esActualizacion463, normalizarReachout } = require('./utils/reachout');
const { crearPausaGlobal } = require('./utils/pausaGlobal');
const {
    calcularTypingMs,
    crearPresupuestoCuenta,
    permitirMensajePrivado,
    escribirPausaAuth,
    limpiarPausaAuth
} = require('./utils/antiBanGuard');
const { limpiarTextoDeComando } = require('./utils/texto');
const { textoAvisoSticker, textoAvisoGrupo, enviarAvisoInmediato } = require('./utils/avisoSticker');
const { crearAcumuladorOleadas } = require('./utils/oleada');
const { enviarStickersSiActivo } = require('./utils/stickersBienvenida');
const { construirBienvenida, construirDespedida } = require('./utils/bienvenidaMensajes');
const handler = require('./commandHandler');
const { handleGameResponse } = require('./gameResponder');
const { handleMangaSession } = require('./mangaResponder');
const { handleNovelaSession } = require('./novelaResponder');
const execFileAsync = promisify(execFile);

// 🧰 Utils modularizados
const { LRUCache, fetchWithRetry, createLogger } = require('./utils');
const rustBridge = require('./utils/rustBridge');
const rust = rustBridge.native;
const { CONFIG } = require('./config');

// Logger para el core
const logger = createLogger('core');

// --- CONFIG (Centralizada desde config/index.js) ---
const PORT = CONFIG.PORT;
const AUTH_DIR = CONFIG.AUTH_DIR;
const ADMIN_NUM = CONFIG.ADMIN_NUM;
const BOT_NUMBER = CONFIG.BOT_NUMBER;
const RENDER_URL = CONFIG.RENDER_URL;
const ADMIN_NUMBERS_CLEAN = (process.env.NUMERO_ADMIN || '')
    .split(',')
    .map(n => (n || '').split('@')[0].replace(/\D/g, ''))
    .filter(n => n && n.length >= 7);
const VERBOSE_LOGS = process.env.VERBOSE_LOGS === '1';

// parseInt seguro para variables de entorno: si el valor es basura (NaN) usa el
// default. Importante: un NaN en un semáforo o en MAX_PROCESOS deja
// comparaciones siempre falsas y bloquearía comandos para siempre.
function envInt(nombre, porDefecto, minimo = 0) {
    const n = parseInt(process.env[nombre], 10);
    if (!Number.isFinite(n)) return porDefecto;
    return Math.max(minimo, n);
}
const FAST_COMMANDS = new Set(['!ping']); // !menu excluido para respetar el filtro de manga mode
const UNLIMITED_STICKER_CMDS = new Set(['!s', '!sticker', '!sa']);
// --- RATE LIMIT DE STICKERS (anti-ban) ---
const STICKER_USER_COOLDOWN_MS = envInt('STICKER_USER_COOLDOWN_MS', 45000, 1000);
// 0 = sin tope por grupo/minuto (el 45 s por usuario y el cooldown global quedan).
const STICKER_GROUP_PER_MIN = envInt('STICKER_GROUP_PER_MIN', 15, 0);
const STICKER_GLOBAL_COOLDOWN_MS = envInt('STICKER_GLOBAL_COOLDOWN_MS', 4000, 1000);
const AVISO_STICKER_COOLDOWN_MS = envInt('AVISO_STICKER_COOLDOWN_MS', 12000, 0);
const ALLOW_PUBLIC_DM = process.env.ALLOW_PUBLIC_DM === '1';
const AUTH_PAUSED_PATH = path.join(__dirname, '.auth_paused');
const antiBanGuard = crearPresupuestoCuenta();
const stickerGroupBudget = new Map();

// Delay gaussiano: simula varianza humana (no uniforme)
function gaussianDelay(mean, stddev, minMs = 500) {
    const u1 = Math.random(), u2 = Math.random();
    const z = Math.sqrt(-2 * Math.log(u1 || 0.001)) * Math.cos(2 * Math.PI * u2);
    return Math.max(minMs, Math.round(mean + z * stddev));
}
const PUBLIC_RENDER_URL = process.env.RENDER_EXTERNAL_URL
    || (process.env.RENDER_SERVICE_NAME ? `https://${process.env.RENDER_SERVICE_NAME}.onrender.com` : '');
const PAIRING_CODE_TTL_MS = envInt('PAIRING_CODE_TTL_MS', 180000, 60000);
const PAIRING_MIN_INTERVAL_MS = envInt('PAIRING_MIN_INTERVAL_MS', 180000, 60000);
const PAIRING_RATE_LIMIT_BACKOFF_MS = envInt('PAIRING_RATE_LIMIT_BACKOFF_MS', 3600000, 300000);
const PAIRING_METHOD = (process.env.PAIRING_METHOD || 'qr').toLowerCase();

let FFMPEG_PATH = resolverFfmpeg();

// Punto 4: Caché de Administradores para máximo rendimiento
const adminCache = new Map();
const TTL_ADMIN = 10 * 60 * 1000; // 10 minutos
const cooldowns = new Map(); // ESCUDO ANTI-SPAM
// Contadores del candado de stickers (se ven en /health): sirven para saber
// si los usuarios están pegando el límite y si el aviso realmente sale.
const stickerGate = { userHits: 0, notices: 0, adminSkip: 0 };

// Sincronización del nombre de WhatsApp: antes hacía un SELECT por CADA
// comando (la caché de 30s lo aliviaba, pero un usuario activo igual
// refrescaba 2 veces por minuto). El nombre es cosmético: con refrescar
// cada 10 min alcanza y sobra.
const nombreWaSync = new Map(); // sender -> timestamp del último chequeo
const NOMBRE_WA_TTL_MS = 10 * 60 * 1000;

let tursoAuthFlush = null;
let tursoAuthCancel = null;
let mensajesEnVuelo = 0;
const groupMetaCache = new LRUCache(100, 30 * 60 * 1000);
const inflightGroupMeta = new Map();
const groupMetaStats = { hits: 0, misses: 0, errors: 0, lastError: '' };

function normalizarAdminsMeta(participants) {
    return (participants || [])
        .filter(p => p && p.admin)
        .map(p => (p.id || p.jid || '').split('@')[0].replace(/\D/g, ''))
        .filter(Boolean);
}

async function obtenerGroupMetadataCached(sock, chatId) {
    if (!sock || !chatId || !chatId.endsWith('@g.us')) return null;
    const cached = groupMetaCache.get(chatId);
    if (cached) {
        groupMetaStats.hits++;
        return cached;
    }
    groupMetaStats.misses++;
    if (inflightGroupMeta.has(chatId)) return inflightGroupMeta.get(chatId);

    const p = (async () => {
        try {
            const metadata = await Promise.race([
                sock.groupMetadata(chatId),
                new Promise((_, rej) => setTimeout(() => rej(new Error('group-meta-timeout')), 8000))
            ]);
            if (metadata && Array.isArray(metadata.participants)) {
                groupMetaCache.set(chatId, metadata);
                if (typeof botState !== 'undefined' && botState.adminCache) {
                    botState.adminCache.set(chatId, { admins: normalizarAdminsMeta(metadata.participants), time: Date.now() });
                }
            }
            return metadata || null;
        } catch (err) {
            groupMetaStats.errors++;
            groupMetaStats.lastError = (err && err.message) ? err.message.slice(0, 120) : 'unknown';
            return null;
        } finally {
            inflightGroupMeta.delete(chatId);
        }
    })();
    inflightGroupMeta.set(chatId, p);
    return p;
}

function limpiarCachesMemoria(ttlCooldownMs = 5 * 60 * 1000) {
    if (typeof botState === 'undefined') return 0;
    const cachesLRU = [
        ['cacheTrad', botState.cacheTrad],
        ['mangaInfo', botState.mangaInfo], ['silenciados', botState.silenciados],
        ['bounties', botState.bounties], ['escudos', botState.escudos],
        ['groupCache', botState.groupCache], ['adminCache', botState.adminCache],
        ['groupMetaCache', groupMetaCache]
    ];
    let totalLimpiado = 0;
    for (const [, cache] of cachesLRU) {
        if (cache && typeof cache.cleanup === 'function') {
            totalLimpiado += cache.cleanup();
        }
    }
    const ahora = Date.now();
    for (const [key, ts] of cooldowns.entries()) {
        if (ahora - ts > ttlCooldownMs) { cooldowns.delete(key); totalLimpiado++; }
    }
    if (globalThis.__dupCmd) {
        for (const [k, ts] of globalThis.__dupCmd.entries()) {
            if (ahora - ts > 10000) { globalThis.__dupCmd.delete(k); totalLimpiado++; }
        }
    }
    if (botState.antiSpam?.tracker) {
        for (const [uid, s] of botState.antiSpam.tracker.entries()) {
            if (ahora - s.startTime > botState.antiSpam.interval) {
                botState.antiSpam.tracker.delete(uid);
                totalLimpiado++;
            }
        }
    }
    for (const [uid, ts] of nombreWaSync.entries()) {
        if (ahora - ts > NOMBRE_WA_TTL_MS) { nombreWaSync.delete(uid); totalLimpiado++; }
    }
    for (const [cid, st] of colaSalida.entries()) {
        if (st && st.cola.length === 0 && !st.procesando) { colaSalida.delete(cid); totalLimpiado++; }
    }
    const ahoraGC = Date.now();
    for (const [cid, b] of stickerGroupBudget.entries()) {
        if (ahoraGC - b.windowStart > 120000) { stickerGroupBudget.delete(cid); totalLimpiado++; }
    }
    for (const [cid, until] of slowChats.entries()) {
        if (until <= ahoraGC) { slowChats.delete(cid); totalLimpiado++; }
    }
    for (const [cid, ts] of adminFetchAt.entries()) {
        if (ahoraGC - ts > ADMIN_FETCH_MIN_MS) { adminFetchAt.delete(cid); totalLimpiado++; }
    }
    while (botState.afkCache && botState.afkCache.size > 500) {
        const oldestAfk = botState.afkCache.keys().next().value;
        if (oldestAfk === undefined) break;
        botState.afkCache.delete(oldestAfk);
        totalLimpiado++;
    }
    return totalLimpiado;
}

let _stickerCleanups = 0;
async function limpiarCachePostSticker() {
    _stickerCleanups++;
    limpiarCachesMemoria();
    await limpiarTemporalesStickers(120000);
    // Si se inicio Node con --expose-gc y el heap crece bajo ráfaga, liberar sin bloquear
    if (typeof global.gc === 'function' && process.memoryUsage().heapUsed > 160 * 1024 * 1024) {
        try { global.gc(); } catch (_) { }
    }
}

setInterval(() => {
    const totalLimpiado = limpiarCachesMemoria();
    try {
        const ahora = Date.now();
        const TTL_SESION = 5 * 60 * 1000;
        const TTL_JUEGO = 10 * 60 * 1000;
        for (const [k, s] of botState.mangaSessions.entries()) {
            if (!s || ahora - (s.ts || 0) > TTL_SESION) botState.mangaSessions.delete(k);
        }
        for (const [k, s] of botState.novelaSessions.entries()) {
            if (!s || ahora - (s.ts || 0) > TTL_SESION) botState.novelaSessions.delete(k);
        }
        for (const [chatId, j] of Object.entries(botState.juegos)) {
            const ts = j && (j._ts || j.creadoEn || j.inicio);
            if (!j) delete botState.juegos[chatId];
            else if (ts && ahora - ts > TTL_JUEGO) delete botState.juegos[chatId];
            else if (!ts) j._ts = ahora;
        }
        for (const [k, d] of Object.entries(botState.duelos)) {
            if (d && d.expira && ahora > d.expira) delete botState.duelos[k];
        }
        for (const [k, p] of Object.entries(botState.propuestasBodas)) {
            if (p && p.expira && ahora > p.expira) delete botState.propuestasBodas[k];
        }
    } catch (e) { }
    if (totalLimpiado > 0 && VERBOSE_LOGS) console.log(`[GC] Cachés limpiadas: ${totalLimpiado} entradas expiradas.`);
}, 10 * 60 * 1000);

let procesosActivos = 0; // LIMITADOR DE HARDWARE
const MAX_PROCESOS = 15; // Máximo de tareas pesadas simultáneas (aumentado para mejor rendimiento)
const colaHeavy = []; // Cola para tareas pesadas en espera
const MAX_COLA = 30; // Máximo de tareas encoladas (aumentado para grupos activos)

// ============================================================
//          COLA DE SALIDA (Anti rate-limit de WhatsApp)
// ============================================================
// El problema: si 20 usuarios usan comandos al mismo tiempo, el bot
// intenta mandar 20 mensajes simultáneos → WhatsApp devuelve 429.
// La solución: los mensajes salen en cola, 1 cada 250ms max.
// Así NADIE es bloqueado, pero los mensajes salen ordenados y seguros.
const colaSalida = new Map(); // chatId -> { cola: [], procesando: bool }
global.colaSalida = colaSalida; // Exponer para diagnósticos
const slowChats = new Map(); // chatId -> timestamp hasta cuando se reducen envios extra
const MAX_COLA_SALIDA = envInt('MAX_COLA_SALIDA', 200, 50); // Cola amplia para ráfagas sin descartar respuestas

// Pausa base entre mensajes del mismo chat (perfil PC ágil anti-ban).
// Sube automáticamente en warm-up o si el chat viene de 429/463/timeout.
// Override sin redeploy: PERF_QUEUE_MIN_MS.
const QUEUE_MIN_DELAY_MS = envInt('PERF_QUEUE_MIN_MS', 1000, 500);

const SEND_MESSAGE_TIMEOUT_MS = envInt('SEND_MESSAGE_TIMEOUT_MS', 25000, 5000);

// Un 429 es una señal de cuenta, no solo de un chat: se pausa TODA la salida
// con backoff (60s, 120s, 240s... hasta 5 min) para no escalar el bloqueo.
const pausaGlobal = crearPausaGlobal();

const recentSentMessages = new Map();
function recordSentMessage(res) {
    const id = res?.key?.id;
    const m = res?.message;
    if (!id || !m) return;
    recentSentMessages.set(id, { msg: m, ts: Date.now() });
    if (recentSentMessages.size > 250) {
        const oldest = recentSentMessages.keys().next().value;
        recentSentMessages.delete(oldest);
    }
}

function crearRetryCache(max = 500, ttlMs = 10 * 60 * 1000) {
    const map = new Map();
    return {
        get(k) {
            const e = map.get(k);
            if (!e) return undefined;
            if (Date.now() - e.ts > ttlMs) { map.delete(k); return undefined; }
            return e.v;
        },
        set(k, v) {
            map.set(k, { v, ts: Date.now() });
            if (map.size > max) map.delete(map.keys().next().value);
        },
        del(k) { map.delete(k); },
        flushAll() { map.clear(); }
    };
}
const msgRetryCounterCache = crearRetryCache();

function esErrorTransitorioEnvio(err) {
    const code = Number(err?.data || err?.output?.statusCode || 0);
    if (code === 400 || code === 401 || code === 403 || code === 404 || code === 463) return false;
    const m = String(err?.message || '').toLowerCase();
    return m.includes('timeout')
        || m.includes('connection closed')
        || m.includes('stream errored')
        || m.includes('precondition required')
        || m.includes('econnreset')
        || m.includes('etimedout')
        || m.includes('socket');
}

function sendMessageConTimeout(sock, chatId, content, options) {
    return Promise.race([
        sock.sendMessage(chatId, content, options || {}).then((res) => {
            recordSentMessage(res);
            return res;
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('sendMessage timeout')), SEND_MESSAGE_TIMEOUT_MS))
    ]);
}

function marcarChatLento(chatId) {
    slowChats.set(chatId, Date.now() + 5 * 60 * 1000);
}

function esChatLento(chatId) {
    const until = slowChats.get(chatId) || 0;
    if (until > Date.now()) return true;
    if (until) slowChats.delete(chatId);
    return false;
}

function crearSockProxy(sock, { queueSend = true, permitirReacciones = false, comando = null } = {}) {
    return new Proxy(sock, {
        get(target, prop) {
            if (prop === '_esColaProxy') return true;
            if (prop === 'sendMessage') {
                return (jid, content, opts) => {
                    if (content && content.react && !permitirReacciones) {
                        return Promise.resolve({ status: 'skipped_reaction' });
                    }
                    if (comando && content && typeof content.text === 'string') {
                        const limpio = limpiarTextoDeComando(comando, content.text);
                        if (!limpio) return Promise.resolve({ status: 'skipped_empty' });
                        content = { ...content, text: limpio };
                    }
                    if (comando && content && typeof content.caption === 'string') {
                        content = { ...content, caption: limpiarTextoDeComando(comando, content.caption) };
                    }
                    return queueSend
                        ? enviarConCola(target, jid, content, opts)
                        : sendMessageConTimeout(target, jid, content, opts);
                };
            }
            if (prop === 'relayMessage') {
                return (jid, message, opts) => enviarConCola(target, jid, { _relay: true, _relayMsg: message, _relayOpts: opts }, {});
            }
            return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
        }
    });
}

async function enviarConCola(sock, chatId, content, options) {
    if (!colaSalida.has(chatId)) {
        colaSalida.set(chatId, { cola: [], procesando: false, lastSendAt: 0, errors: 0 });
    }
    const estado = colaSalida.get(chatId);

    return new Promise((resolve, reject) => {
        // Si la cola está llena, descartar el mensaje más antiguo (evitar colapso)
        if (estado.cola.length >= MAX_COLA_SALIDA) {
            const dropped = estado.cola.shift();
            dropped.reject(new Error('Cola saturada - mensaje descartado'));
            if (VERBOSE_LOGS) console.log(`[COLA WARN] Chat ${chatId}: cola llena, mensaje descartado`);
        }
        estado.cola.push({ content, options, resolve, reject });
        if (!estado.procesando) procesarColaSalida(sock, chatId);
    });
}

async function procesarColaSalida(sock, chatId) {
    const estado = colaSalida.get(chatId);
    if (!estado || estado.procesando) return;
    estado.procesando = true;

    while (estado.cola.length > 0) {
        const { content, options, resolve, reject } = estado.cola.shift();
        // Si otro chat recibió 429 o la cuenta alcanzó su presupuesto por min/h,
        // esperar aquí ANTES de martillar a WhatsApp.
        await pausaGlobal.esperar();
        await antiBanGuard.esperarTurno();
        // Simular "escribiendo..." ágil pero natural (0.45-1.95s normal, más pausado si chat lento)
        if (content?.text && !content._relay && !content.react) {
            try {
                await sock.sendPresenceUpdate('composing', chatId);
                const typingMs = calcularTypingMs(content.text, { lento: esChatLento(chatId) });
                await new Promise(r => setTimeout(r, typingMs));
                await sock.sendPresenceUpdate('paused', chatId);
            } catch (_) {}
        }
        // La pausa pudo activarse mientras se simulaba typing: revisar antes
        // del envío real, no solo al inicio del item.
        await pausaGlobal.esperar();
        try {
            let result;
            if (content && content._relay) {
                result = await Promise.race([
                    sock.relayMessage(chatId, content._relayMsg, content._relayOpts || {}),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('relayMessage timeout')), SEND_MESSAGE_TIMEOUT_MS))
                ]);
            } else {
                result = await sendMessageConTimeout(sock, chatId, content, options);
            }
            antiBanGuard.registrarEnvio();
            estado.lastSendAt = Date.now();
            resolve(result);
        } catch (e) {
            estado.errors++;
            if (e.message === 'sendMessage timeout' || e.message === 'relayMessage timeout') {
                marcarChatLento(chatId);
                console.warn(`[COLA TIMEOUT] Chat ${chatId}: envio tardó mas de ${SEND_MESSAGE_TIMEOUT_MS}ms`);
            }
            // 🚦 463 = cuenta restringida o falta el token de contacto (tctoken).
            // Baileys rc14 ya reemite el token por su cuenta; reintentar aquí
            // solo alarga la restricción, así que se descarta una vez.
            if (esError463(e)) {
                reachout.bloqueos463++;
                marcarChatLento(chatId);
                console.warn(`[COLA 463] Chat ${chatId}: WhatsApp restringió el mensaje (reachout timelock). No se reintenta.`);
                reject(e);
            } else if (e?.data === 429 || e?.message?.includes('rate-overlimit')) {
                marcarChatLento(chatId);
                const pausaMs = pausaGlobal.activar();
                console.warn(`[COLA 429] Chat ${chatId}: pausa global de ${Math.round(pausaMs / 1000)}s.`);
                await pausaGlobal.esperar();
                try {
                    let result;
                    if (content && content._relay) {
                        result = await Promise.race([
                            sock.relayMessage(chatId, content._relayMsg, content._relayOpts || {}),
                            new Promise((_, rej) => setTimeout(() => rej(new Error('relayMessage timeout')), SEND_MESSAGE_TIMEOUT_MS))
                        ]);
                    } else {
                        result = await sendMessageConTimeout(sock, chatId, content, options);
                    }
                    antiBanGuard.registrarEnvio();
                    estado.lastSendAt = Date.now();
                    resolve(result);
                } catch (e2) { reject(e2); }
            } else if (esErrorTransitorioEnvio(e) && botState.isConnected) {
                await new Promise(r => setTimeout(r, 1200));
                try {
                    let result;
                    if (content && content._relay) {
                        result = await Promise.race([
                            sock.relayMessage(chatId, content._relayMsg, content._relayOpts || {}),
                            new Promise((_, rej) => setTimeout(() => rej(new Error('relayMessage timeout')), SEND_MESSAGE_TIMEOUT_MS))
                        ]);
                    } else {
                        result = await sendMessageConTimeout(sock, chatId, content, options);
                    }
                    antiBanGuard.registrarEnvio();
                    estado.lastSendAt = Date.now();
                    resolve(result);
                } catch (e2) {
                    recordInboxError('send_retry', e2.message);
                    reject(e2);
                }
            } else {
                recordInboxError('send', e.message);
                reject(e);
            }
        }
        // Pausa entre mensajes: delay gaussiano ágil (1s base en PC normal; más alto en warm-up o chat lento).
        const perfilCola = antiBanGuard.getPerfil();
        const baseNormal = Math.max(QUEUE_MIN_DELAY_MS, perfilCola.queueBaseMs);
        const baseDelay = esChatLento(chatId) ? Math.max(baseNormal * 3, 3500) : baseNormal;
        const delayMs = gaussianDelay(baseDelay, 350);
        if (estado.cola.length > 0) await new Promise(r => setTimeout(r, delayMs));
    }

    estado.procesando = false;
    // Limpiar colas vacías después de 30s para no acumular RAM
    setTimeout(() => {
        const e = colaSalida.get(chatId);
        if (e && e.cola.length === 0 && !e.procesando) colaSalida.delete(chatId);
    }, 30000);
}

// Helper: esperar turno en la cola de tareas pesadas
// En Render Free (0.1 vCPU / 512MB) 9 conversiones de ffmpeg a la vez no van
// más rápido: se pelean por la CPU y congelan TODOS los demás comandos.
// 3 es el punto donde todavía hay paralelismo útil sin thrashing.
const RENDER_MAX_PROCESOS = envInt('MAX_PROCESOS', 3, 1);
const RENDER_MAX_COLA = envInt('MAX_COLA_HEAVY', 10, 1);

function esperarSlotHeavy() {
    return new Promise((resolve) => {
        if (procesosActivos < RENDER_MAX_PROCESOS) {
            procesosActivos++;
            return resolve(true);
        }
        if (colaHeavy.length >= RENDER_MAX_COLA) {
            return resolve(false); // Cola llena, rechazar
        }
        colaHeavy.push(resolve);
    });
}

function liberarSlotHeavy() {
    procesosActivos = Math.max(0, procesosActivos - 1);
    if (colaHeavy.length > 0) {
        const next = colaHeavy.shift();
        procesosActivos++;
        next(true);
    }
}
let errores401 = 0; // Contador de errores 401 consecutivos (solo nukear después de 5)
let errores403 = 0; // Contador de errores 403/419 consecutivos (backoff, pausa tras 5)

// ============================================================
//              WRITE-BEHIND CACHE (Batching de estadísticas)
// ============================================================
// En vez de escribir a Turso en cada comando, acumulamos en RAM y
// sincronizamos masivamente cada 2 minutos. Reduce tráfico de red ~90%.
const statsBatch = {
    comandos: new Map(),  // userId -> incremento acumulado
    rachas: new Set(),    // userIds que necesitan actualizar racha
    dirty: false
};

function batchRegistrarComando(userId) {
    statsBatch.comandos.set(userId, (statsBatch.comandos.get(userId) || 0) + 1);
    statsBatch.dirty = true;
}

function batchActualizarRacha(userId) {
    statsBatch.rachas.add(userId);
    statsBatch.dirty = true;
}

// --- Actividad por grupo (para !topactivos): conteo en RAM + flush en lote.
// Mapa acotado a 5000 entradas (chat::user) para no crecer sin control.
const actividadBatch = new Map();
const actividadUltima = new Map();
function batchActividad(chatId, userId) {
    const k = chatId + '::' + userId;
    actividadBatch.set(k, (actividadBatch.get(k) || 0) + 1);
    actividadUltima.set(k, Date.now());
    if (actividadBatch.size > 5000) {
        const viejo = actividadBatch.keys().next().value;
        actividadBatch.delete(viejo);
        actividadUltima.delete(viejo);
    }
    statsBatch.dirty = true;
}

async function flushStatsBatch() {
    if (!statsBatch.dirty) return;
    const comandosCopy = new Map(statsBatch.comandos);
    const rachasCopy = new Set(statsBatch.rachas);
    statsBatch.comandos.clear();
    statsBatch.rachas.clear();
    statsBatch.dirty = false;

    // Flush EN LOTE: 3 requests en total a Turso (antes: hasta 200, con un
    // SELECT + UPDATE por usuario en tandas de 5). Cada sentencia es un UPSERT
    // atómico, así que tampoco se pierden conteos por carrera.
    let acts = [];
    if (actividadBatch.size > 0) {
        acts = [...actividadBatch.entries()].map(([k, n]) => {
            const sep = k.lastIndexOf('::');
            return [k.slice(0, sep), k.slice(sep + 2), n];
        });
        actividadBatch.clear();
        actividadUltima.clear();
    }

    // Orden importante: primero se asegura la fila del usuario (INSERT del
    // contador) y recién después se actualiza la racha, que es un UPDATE y
    // necesita que la fila exista. Actividad es independiente y va en paralelo.
    if (comandosCopy.size > 0) {
        await db.registrarComandosBatch([...comandosCopy.entries()]).catch(() => { });
    }
    await Promise.allSettled([
        rachasCopy.size > 0 ? db.actualizarRachasBatch([...rachasCopy]) : Promise.resolve(),
        acts.length > 0 ? db.sumarActividadBatch(acts) : Promise.resolve()
    ]);

    if (comandosCopy.size > 0) console.log(`📊 [Batch] Sincronizados ${comandosCopy.size} usuarios, ${rachasCopy.size} rachas.`);
}

// Flush automático cada 1 minuto (para grupos grandes, que se vea más rápido)
setInterval(flushStatsBatch, 1 * 60 * 1000);

// Los handlers de SIGINT/SIGTERM viven SOLO al final del archivo (había dos
// pares registrados y el primero cortaba la ejecución del segundo).

// Normaliza un JID a solo dígitos para comparar (el formato varía: el JID
// de una mención puede venir como s.whatsapp.net y el del remitente como
// LID, o viceversa; comparar el string crudo falla y el mensaje se pierde).
function normJid(j) { return (j || '').split('@')[0].replace(/\D/g, ''); }

// Helper para prevenir saturación (Cooldown)
function verificarCooldown(userId, comando, ms = 3000) {
    const key = `${userId}-${comando}`;
    const ahora = Date.now();
    const last = cooldowns.get(key) || 0;
    if (ahora - last < ms) return Math.ceil((ms - (ahora - last)) / 1000);
    cooldowns.set(key, ahora);
    return 0;
}

// Igual que verificarCooldown pero SIN marcar el turno: sirve para avisar
// cuánto falta sin castigar a quien igual no va a poder hacer el sticker.
function consultarCooldown(userId, comando, ms = 3000) {
    const key = `${userId}-${comando}`;
    const falta = ms - (Date.now() - (cooldowns.get(key) || 0));
    return falta > 0 ? Math.ceil(falta / 1000) : 0;
}

// Caché en RAM de assets de bienvenida (evita fs.readFileSync por cada join)
let _bienvenidaCache = null;
function getBienvenidaAssets() {
    if (_bienvenidaCache) return _bienvenidaCache;
    try {
        const imgPath = path.join(__dirname, 'imagen_bienvenida.png');
        const stkPath = path.join(__dirname, 'sticker_bienvenida.webp');
        _bienvenidaCache = {
            img: fs.existsSync(imgPath) ? fs.readFileSync(imgPath) : null,
            stk: fs.existsSync(stkPath) ? fs.readFileSync(stkPath) : null
        };
    } catch (e) { _bienvenidaCache = { img: null, stk: null }; }
    return _bienvenidaCache;
}
// Usada por: group-participants.update (admin) y mensajes de sistema (sin admin)
// Rápida: config + portada se piden EN PARALELO (antes eran 2 viajes
// secuenciales a Turso) y el sticker sale sin bloquear (fire-and-forget).
async function enviarBienvenida(sock, groupId, participantJid) {
    try {
        const [conf, portadaDb] = await Promise.all([
            db.tieneBienvenida(groupId),
            db.getPortada('bienvenida', groupId).catch(() => null)
        ]);
        if (!conf.activa) {
            if (VERBOSE_LOGS) console.log(`[BIENVENIDA] omitida en ${groupId?.slice(-10)}: desactivada (usa !bienvenida on)`);
            return;
        }
        
        const nombre = participantJid.split('@')[0];

        // Saludo dinámico: cambia el saludo según la hora, el adorno y la frase;
        // el nombre del grupo va en letras elegantes. La metadata está cacheada
        // 30 min y, si falla, se manda el saludo sin nombre de grupo.
        const meta = await obtenerGroupMetadataCached(sock, groupId).catch(() => null);
        let customMsg = null;
        if (conf.mensaje) {
            customMsg = conf.mensaje
                .replace(/{usuario}/gi, `@${nombre}`)
                .replace(/{user}/gi, `@${nombre}`);
        }
        const texto = construirBienvenida({ nombre, grupo: meta && meta.subject, custom: customMsg });

        // Enviar imagen de bienvenida: portada configurada con !setportada
        // (cacheada en RAM) o la imagen por defecto. Imagen + texto en UN mensaje.
        let bienvenidaImg = portadaDb;
        if (!bienvenidaImg) bienvenidaImg = getBienvenidaAssets().img;
        if (bienvenidaImg) {
            try {
                await enviarConCola(sock, groupId, {
                    image: bienvenidaImg,
                    caption: texto,
                    mentions: [participantJid]
                });
                console.log(`📸 Bienvenida enviada a ${nombre}`);
            } catch (eImg) {
                console.error(`❌ Error imagen bienvenida:`, eImg.message);
                await enviarConCola(sock, groupId, { text: texto, mentions: [participantJid] });
            }
        } else {
            await enviarConCola(sock, groupId, { text: texto, mentions: [participantJid] });
        }
    } catch (e) {
        console.error('❌ Error en enviarBienvenida:', e.message);
    }
}

// Sticker de bienvenida, ya decidido por la oleada (cantidad = cuántos mandar).
// Se salta si la bienvenida está apagada o si el admin apagó el sticker.
async function enviarStickerBienvenida(sock, groupId, cantidad = 1) {
    try {
        const conf = await db.tieneBienvenida(groupId).catch(() => ({ activa: true }));
        if (!conf.activa) return 0;
        const sticker = (await db.getPortada('sticker_bienvenida', groupId).catch(() => null)) || getBienvenidaAssets().stk;
        const sockCola = crearSockProxy(sock, { queueSend: true });
        return await enviarStickersSiActivo({ sock: sockCola, db, groupId, clave: 'bienvenida', sticker, cantidad, etiqueta: 'bienvenida' });
    } catch (e) {
        console.error('❌ Error en enviarStickerBienvenida:', e.message);
        return 0;
    }
}

// Sticker de despedida: usa el que fijó el grupo con !setsticker despedida y,
// si no hay, el sticker por defecto (el mismo archivo que la bienvenida).
async function enviarStickerDespedida(sock, groupId, cantidad = 1) {
    try {
        const conf = await db.tieneDespedida(groupId).catch(() => ({ activa: true }));
        if (!conf.activa) return 0;
        const sticker = (await db.getPortada('sticker_despedida', groupId).catch(() => null)) || getBienvenidaAssets().stk;
        const sockCola = crearSockProxy(sock, { queueSend: true });
        return await enviarStickersSiActivo({ sock: sockCola, db, groupId, clave: 'despedida', sticker, cantidad, etiqueta: 'despedida' });
    } catch (e) {
        console.error('❌ Error en enviarStickerDespedida:', e.message);
        return 0;
    }
}

// Oleadas por grupo: si entran/salen más de 5 personas casi juntas se manda el
// mensaje en cola (nunca en ráfaga paralela) y UN SOLO sticker.
const oleadaBienvenidas = crearAcumuladorOleadas();
const oleadaDespedidas = crearAcumuladorOleadas();

function saludarEntradas(sock, groupId, jids) {
    if (!jids || jids.length === 0) return;
    (async () => {
        for (const p of jids) {
            await enviarBienvenida(sock, groupId, p);
        }
    })().catch(() => {});
    for (const p of jids) {
        oleadaBienvenidas.agregar(groupId, p, (cantidad) => enviarStickerBienvenida(activeSock || sock, groupId, cantidad));
    }
}

function despedirSalidas(sock, groupId, jids) {
    if (!jids || jids.length === 0) return;
    // Si acaba de correr un !kick en este grupo, omitir despedidas en masa para no multiplicar envíos.
    if (antiBanGuard.despedidaSuprimida(groupId)) return;
    (async () => {
        for (const p of jids) {
            await enviarDespedida(sock, groupId, p);
        }
    })().catch(() => {});
    for (const p of jids) {
        oleadaDespedidas.agregar(groupId, p, (cantidad) => enviarStickerDespedida(activeSock || sock, groupId, cantidad));
    }
}

// Deduplicador de despedidas (igual que bienvenidas, mapa propio).
const farewellDedup = new Map();
function yaDespedido(groupId, user) {
    const key = `${groupId}:${(user || '').split('@')[0]}`;
    const ahora = Date.now();
    const ts = farewellDedup.get(key);
    if (ts && (ahora - ts < 10 * 60 * 1000)) return true;
    farewellDedup.set(key, ahora);
    if (farewellDedup.size > 500) farewellDedup.delete(farewellDedup.keys().next().value);
    return false;
}

// Despedida al salir alguien (con portada + texto en UN mensaje).
// Rápida: config + portada en paralelo (igual que la bienvenida).
async function enviarDespedida(sock, groupId, participantJid) {
    try {
        const [conf, portadaDb] = await Promise.all([
            db.tieneDespedida(groupId),
            db.getPortada('despedida', groupId).catch(() => null)
        ]);
        if (!conf.activa) {
            if (VERBOSE_LOGS) console.log(`[DESPEDIDA] omitida: desactivada (usa !despedida on)`);
            return;
        }
        const nombre = (participantJid || '').split('@')[0];
        const meta = await obtenerGroupMetadataCached(sock, groupId).catch(() => null);
        let customMsg = null;
        if (conf.mensaje) {
            customMsg = conf.mensaje
                .replace(/{usuario}/gi, `@${nombre}`)
                .replace(/{user}/gi, `@${nombre}`);
        }
        const texto = construirDespedida({ nombre, grupo: meta && meta.subject, custom: customMsg });

        let img = portadaDb;
        if (!img) img = getBienvenidaAssets().img;
        if (img) {
            try {
                await enviarConCola(sock, groupId, { image: img, caption: texto, mentions: [participantJid] });
                console.log(`👋 Despedida enviada a ${nombre}`);
                return;
            } catch (eImg) {
                console.error(`❌ Error imagen despedida:`, eImg.message);
            }
        }
        await enviarConCola(sock, groupId, { text: texto, mentions: [participantJid] });
    } catch (e) {
        console.error('❌ Error en enviarDespedida:', e.message);
    }
}

if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

// --- ESTADO GLOBAL ---
const botState = {
    pairingCode: null,
    pairingCodeAt: 0,
    nextPairingRequestAt: 0,
    pairingFailures: 0,
    qrDataUrl: null,
    qrAt: 0,
    lastDisconnectCode: null,
    lastDisconnectReason: '',
    lastDisconnectAt: 0,
    status: 'Iniciando...',
    isConnected: false,
    privadoActivo: ALLOW_PUBLIC_DM,
    startTime: Date.now(),
    msgCount: 0,
    juegos: {},       // Para trivias y ahorcado (se limpian al terminar)
    duelos: {},       // Retos de duelo pendientes { targetJid: { retador, apuesta, expira } }
    propuestasBodas: {}, // Propuestas de matrimonio pendientes { targetJid: { de, expira } }
    afkCache: new Map(), // userId → { motivo, ts } (espejo RAM de la tabla afk, se pierde en reinicio)
    modoAdmin: {},    // Grupos con modo solo-admins activo
    
    // 🧠 Cachés LRU con límites desde CONFIG (anti memory-leak)
    cacheTrad: new LRUCache(CONFIG.CACHE.TRADUCCIONES.max, CONFIG.CACHE.TRADUCCIONES.ttl),
    mangaInfo: new LRUCache(CONFIG.CACHE.MANGA_INFO.max, CONFIG.CACHE.MANGA_INFO.ttl),
    silenciados: new LRUCache(CONFIG.CACHE.SILENCIADOS.max, CONFIG.CACHE.SILENCIADOS.ttl),
    
    antiSpam: {
        active: CONFIG.FEATURES.ANTI_SPAM,
        limit: 100,
        interval: 60 * 60 * 1000,
        banTime: 2 * 60 * 60 * 1000,
        tracker: new Map()
    },
    seConectoAlgunaVez: false,
    instanceId: Math.random().toString(36).substring(7).toUpperCase(),
    bounties: new LRUCache(CONFIG.CACHE.TRADUCCIONES.max, 7 * 24 * 60 * 60 * 1000),
    escudos: new LRUCache(200, 24 * 60 * 60 * 1000),
    groupCache: new LRUCache(CONFIG.CACHE.GROUP_CONFIG.max, CONFIG.CACHE.GROUP_CONFIG.ttl),
    adminCache: new LRUCache(CONFIG.CACHE.ADMIN_CACHE.max, CONFIG.CACHE.ADMIN_CACHE.ttl),
    mangaMode: new Map(), // chatId → true/false para modo manga exclusivo
    mangaSessions: new Map(), // `${chatId}_${sender}` → { tempCode, titulo, genero, step, ts }
    novelaSessions: new Map(), // `${chatId}_${sender}` → { titulo, generoEs, step, ts } - para !reconovela
};

botState.actividadPendiente = actividadBatch;
botState.actividadUltima = actividadUltima;

// 🚦 RESTRICCIÓN DE CUENTA (reachout timelock / error 463)
// WhatsApp limita la cuenta cuando su actividad parece spam/automatizada:
// no deja iniciar chats con desconocidos ni unirse a grupos nuevos. Se consulta
// al conectar y cada 15 min; /health lo muestra. NO se bloquean los envíos:
// en grupos y chats ya existentes se sigue pudiendo escribir.
const reachout = {
    restringido: null,   // null = todavía sin dato
    tipo: null,
    expiraEn: null,
    consultadoEn: 0,
    errores: 0,
    bloqueos463: 0,
    avisado: false,
};

function aplicarReachout(raw) {
    const n = normalizarReachout(raw);
    const antes = reachout.restringido;
    reachout.restringido = n.restringido;
    reachout.tipo = n.tipo;
    reachout.expiraEn = n.expiraEn;
    reachout.consultadoEn = Date.now();
    if (n.restringido && !antes && !reachout.avisado) {
        reachout.avisado = true;
        const horas = n.segundosRestantes ? Math.ceil(n.segundosRestantes / 3600) : null;
        console.warn(`🚦 [REACHOUT] Cuenta restringida${n.tipo ? ` (${n.tipo})` : ''}${horas ? `, termina en ~${horas}h` : ''}. No se pueden iniciar chats nuevos ni unirse a grupos.`);
    }
    if (!n.restringido) reachout.avisado = false;
}

async function actualizarReachout(sock) {
    if (!botState.isConnected || !sock || typeof sock.fetchAccountReachoutTimelock !== 'function') return;
    try {
        const estado = await sock.fetchAccountReachoutTimelock();
        aplicarReachout(estado);
    } catch (e) {
        if (botState.isConnected) reachout.errores++;
        if (VERBOSE_LOGS) console.warn('[REACHOUT] No se pudo consultar el estado:', e.message);
    }
}

// 📊 MÉTRICAS DE LATENCIA (para /health)
// Guarda las últimas 200 ejecuciones de comandos. Sirve para comprobar en
// producción si el bot realmente responde más rápido y detectar regresiones
// sin tener que adivinar.
const latencias = [];
function registrarLatencia(comando, ms) {
    if (rust && typeof rust.latRecord === 'function') {
        rust.latRecord(String(comando), Math.max(0, Math.round(ms)));
        return;
    }
    latencias.push({ c: comando, ms });
    if (latencias.length > 200) latencias.shift();
}
function resumenLatencias() {
    if (rust && typeof rust.latSummary === 'function') {
        return rust.latSummary();
    }
    if (latencias.length === 0) return null;
    const valores = latencias.map(x => x.ms).sort((a, b) => a - b);
    const pct = (q) => valores[Math.min(valores.length - 1, Math.floor(valores.length * q))];
    const porComando = {};
    for (const { c, ms } of latencias) {
        const e = porComando[c] || (porComando[c] = { n: 0, total: 0 });
        e.n++; e.total += ms;
    }
    const masLentos = Object.entries(porComando)
        .map(([comando, e]) => ({ comando, n: e.n, promedioMs: Math.round(e.total / e.n) }))
        .sort((a, b) => b.promedioMs - a.promedioMs)
        .slice(0, 5);
    return { muestras: valores.length, p50: pct(0.5), p95: pct(0.95), max: valores[valores.length - 1], masLentos };
}

const TTL_CONFIG = 5 * 60 * 1000; // 5 minutos para caché de config
// Throttle de groupMetadata: si el cache de admins expiró, no disparar 1
// fetch por mensaje (tormenta en grupos activos) sino máx 1 cada 60s por chat.
const adminFetchAt = new Map();
const ADMIN_FETCH_MIN_MS = 60 * 1000;

const inflightGroupConfig = new Map();

// Helper para obtener configuración de grupo con caché LRU + single-flight
async function obtenerConfigGrupo(chatId) {
    const cached = botState.groupCache.get(chatId);
    if (cached) return cached;
    if (inflightGroupConfig.has(chatId)) return inflightGroupConfig.get(chatId);

    const p = (async () => {
        try {
            const active = await db.estaGrupoActivo(chatId);
            const config = { active };
            botState.groupCache.set(chatId, config);
            return config;
        } catch (e) {
            return { active: null };
        } finally {
            inflightGroupConfig.delete(chatId);
        }
    })();
    inflightGroupConfig.set(chatId, p);
    return p;
}

// --- HELPERS DE TRADUCCION ---
// Sistema LRU para caché de traducciones (elimina las más viejas gradualmente)
const cacheTradLRU = new Map();
const MAX_TRAD_CACHE = 200;

function getCacheTrad(key) {
    if (!cacheTradLRU.has(key)) return null;
    // Mover al final (más reciente) para LRU
    const val = cacheTradLRU.get(key);
    cacheTradLRU.delete(key);
    cacheTradLRU.set(key, val);
    return val;
}

function setCacheTrad(key, val) {
    if (cacheTradLRU.has(key)) cacheTradLRU.delete(key);
    cacheTradLRU.set(key, val);
    // Eliminar solo las más viejas si pasamos el límite (gradual, no nuke)
    while (cacheTradLRU.size > MAX_TRAD_CACHE) {
        const oldest = cacheTradLRU.keys().next().value;
        cacheTradLRU.delete(oldest);
    }
}

async function traducirConCache(texto, tipo = 'resumen') {
    if (!texto) return '';

    const cacheKey = `${tipo}:${texto.substring(0, 50).replace(/\s/g, '_')}`;
    const cached = getCacheTrad(cacheKey);
    if (cached) return cached;

    const textoRecortado = texto.substring(0, 1000);

    // Google Translate endpoint principal (translate.googleapis.com)
    try {
        const res = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=${encodeURIComponent(textoRecortado)}`, { timeout: 8000 });
        const traducido = res.data[0].map(x => x[0]).join('').trim();
        if (traducido) {
            setCacheTrad(cacheKey, traducido);
            return traducido;
        }
    } catch (e) {
        console.error('[TRADUCCION] Endpoint principal fallo, probando endpoint alterno:', e.message);
    }

    // Intento 2: Google Translate endpoint alterno (translate.google.com, a veces
    // responde cuando translate.googleapis.com esta rate-limited)
    try {
        const res2 = await axios.get(`https://translate.google.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=${encodeURIComponent(textoRecortado)}`, {
            timeout: 8000,
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' }
        });
        const traducido2 = res2.data[0].map(x => x[0]).join('').trim();
        if (traducido2) {
            setCacheTrad(cacheKey, traducido2);
            return traducido2;
        }
    } catch (e2) {
        console.error('[TRADUCCION] Endpoint alterno tambien fallo, se enviara texto original en ingles:', e2.message);
    }

    // Intento 3: MyMemory (gratis, sin key). Los endpoints gtx de Google dan
    // 429 muy seguido desde IPs de datacenter (Render), asi que este es el
    // que realmente salva la traduccion en produccion. Limite ~500
    // caracteres por pedido: se parte en trozos por palabras.
    try {
        const traducido3 = await traducirMyMemory(textoRecortado);
        if (traducido3) {
            setCacheTrad(cacheKey, traducido3);
            return traducido3;
        }
    } catch (e3) {
        console.error('[TRADUCCION] MyMemory tambien fallo, se enviara texto original en ingles:', e3.message);
    }

    // Ultimo recurso: texto original (en ingles) recortado
    return texto.substring(0, 200) + '...';
}

// Parte el texto en trozos de max N caracteres sin cortar palabras
function partirEnTrozos(texto, max = 450) {
    const trozos = [];
    let resto = texto;
    while (resto.length > max) {
        let corte = resto.lastIndexOf(' ', max);
        if (corte < max * 0.5) corte = max; // palabra larguisima: cortar duro
        trozos.push(resto.slice(0, corte));
        resto = resto.slice(corte).trim();
    }
    if (resto) trozos.push(resto);
    return trozos;
}

async function traducirMyMemory(texto) {
    const trozos = partirEnTrozos(texto);
    const traducidos = [];
    for (const t of trozos) {
        const res = await axios.get('https://api.mymemory.translated.net/get', {
            params: { q: t, langpair: 'en|es' },
            timeout: 10000
        });
        const status = res.data?.responseStatus;
        const txt = res.data?.responseData?.translatedText;
        if (status !== 200 || !txt) throw new Error('MyMemory status ' + status);
        traducidos.push(txt.trim());
        if (trozos.length > 1) await new Promise(r => setTimeout(r, 500)); // no saturar cuota
    }
    return traducidos.join(' ').trim() || null;
}

// --- Fallback local para mangas (cacheado: evita readFileSync por mensaje) ---
let _mangasCache = null;
let _mangasCacheMtime = 0;
function cargarMangasLocal() {
    try {
        const f = path.join(__dirname, 'mangas.json');
        if (!fs.existsSync(f)) return [];
        const st = fs.statSync(f);
        if (_mangasCache && st.mtimeMs === _mangasCacheMtime) return _mangasCache;
        _mangasCache = JSON.parse(fs.readFileSync(f, 'utf8'));
        _mangasCacheMtime = st.mtimeMs;
        return _mangasCache;
    } catch (e) { return _mangasCache || []; }
}

// ============================================================
//              DASHBOARD HTTP (nativo, sin express)
// ============================================================
// Solo 3 rutas (/, /health, /reset-session): express (~20MB baseline en
// 512MB) era sobredimensionado. http nativo hace lo mismo.
const http = require('http');
function numJid(jid) {
    return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

// Envoltorios secundarios que WhatsApp envía junto al mensaje original (ej. copia
// asociada HD/álbum o edición) con otro msg.key.id; desenvolverlos duplicaba !s.
const IGNORED_WRAPPER_TYPES = new Set([
    'associatedChildMessage',
    'editedMessage',
    'groupStatusMessage',
    'groupStatusMessageV2'
]);

function unwrapMessage(raw) {
    let content = raw;
    for (let i = 0; i < 6 && content; i++) {
        if (content.associatedChildMessage || content.editedMessage || content.groupStatusMessage || content.groupStatusMessageV2) {
            return content;
        }
        const next = content.deviceSentMessage?.message
            || content.ephemeralMessage?.message
            || content.viewOnceMessage?.message
            || content.viewOnceMessageV2?.message
            || content.viewOnceMessageV2Extension?.message
            || content.documentWithCaptionMessage?.message;
        if (!next || next === content) break;
        content = next;
    }
    return content;
}

const INVISIBLE_LEADING_RE = /^[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\s]+|[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\s]+$/g;
function limpiarInicioInvisible(s) {
    return typeof s === 'string' ? s.replace(INVISIBLE_LEADING_RE, '') : '';
}

const inboxDiag = {
    rawFrames: 0,
    upsertCount: 0,
    ciphertextCount: 0,
    lateRecoveredCount: 0,
    statusAcked: 0,
    framesByTag: {},
    baileysLogs: [],
    events: [],
    lastDrops: [],
    lastErrors: []
};
function recordInboxError(cmd, reason) {
    inboxDiag.lastErrors.push({ at: new Date().toISOString(), cmd: cmd || null, reason: String(reason || '').slice(0, 180) });
    if (inboxDiag.lastErrors.length > 25) inboxDiag.lastErrors.shift();
}
function construirAckStatus(node) {
    if (!node || !node.attrs || !node.attrs.id || !node.attrs.from) return null;
    const { attrs } = node;
    const stanza = {
        tag: 'ack',
        attrs: {
            id: attrs.id,
            to: attrs.from,
            class: node.tag || 'status'
        }
    };
    if (attrs.participant) stanza.attrs.participant = attrs.participant;
    if (attrs.recipient) stanza.attrs.recipient = attrs.recipient;
    if (attrs.type) stanza.attrs.type = attrs.type;
    return stanza;
}
function logInboxDiag(entry) {
    const item = { at: new Date().toISOString(), ...entry };
    inboxDiag.events.push(item);
    if (inboxDiag.events.length > 30) inboxDiag.events.shift();
    if (entry.drop) {
        inboxDiag.lastDrops.push(item);
        if (inboxDiag.lastDrops.length > 25) inboxDiag.lastDrops.shift();
    }
}
function crearBaileysLogger() {
    const level = process.env.BAILEYS_LOG_LEVEL || 'warn';
    const capture = {
        write(chunk) {
            try {
                const o = JSON.parse(chunk);
                if (o.level >= 40) {
                    inboxDiag.baileysLogs.push({
                        at: new Date().toISOString(),
                        lvl: o.level,
                        msg: String(o.msg || '').slice(0, 200),
                        err: o.err?.message || o.error?.message || o.e?.message || null
                    });
                    if (inboxDiag.baileysLogs.length > 25) inboxDiag.baileysLogs.shift();
                }
            } catch (_) { }
            if (process.env.BAILEYS_LOG_LEVEL && process.env.BAILEYS_LOG_LEVEL !== 'silent') {
                process.stdout.write(chunk);
            }
        }
    };
    return pino({ level }, capture);
}


// Caja de estado del dashboard: la usan / y /estado.json, para que la
// pagina se actualice sin recargarse (el QR solo se reemplaza cuando
// WhatsApp emite uno nuevo).
function renderStatusBox() {
    const statusHtml = botState.isConnected
        ? '<p style="color:#22c55e;font-size:1.5em">✅ BOT ONLINE</p>'
        : botState.pairingCode
            ? `<p style="color:#94a3b8">CÓDIGO DE VINCULACIÓN:</p>
                   <p style="font-size:3em;letter-spacing:10px;color:#facc15;font-weight:bold">${botState.pairingCode}</p>
                   <p style="color:#64748b;font-size:0.8em">WhatsApp → Dispositivos vinculados → Vincular con número</p>`
            : `<p style="color:#eab308;font-size:1.2em">⏳ ${botState.status}</p>`;

    const qrHtml = (!botState.isConnected && botState.qrDataUrl)
        ? `<div style="margin-top:16px">
                   <p style="color:#94a3b8;margin-bottom:8px">QR DE VINCULACION:</p>
                   <img src="${botState.qrDataUrl}" alt="QR WhatsApp" style="background:#fff;padding:10px;border-radius:10px;max-width:280px;width:100%;display:block;margin:0 auto">
                   <p style="color:#64748b;font-size:0.8em;margin-top:8px">WhatsApp -> Dispositivos vinculados -> Vincular dispositivo</p>
                   <p style="color:#475569;font-size:0.75em;margin-top:4px">Se renueva solo cada ~20 s (lo exige WhatsApp).</p>
               </div>`
        : '';

    return {
        html: statusHtml + qrHtml,
        connected: botState.isConnected,
        sig: botState.isConnected ? 'on' : `${botState.qrAt}|${botState.pairingCode || ''}`
    };
}

async function dashboardHandler(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const sendJson = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
    };

    if (url.pathname === '/' && req.method === 'GET') {
        const box = renderStatusBox();
        const up = Math.floor((Date.now() - botState.startTime) / 1000);
        const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60), s = up % 60;
        const dbBadge = db.isConnected()
            ? '<span style="background:#166534;color:#4ade80;padding:2px 8px;border-radius:10px">TURSO ✅</span>'
            : '<span style="background:#7f1d1d;color:#fca5a5;padding:2px 8px;border-radius:10px">LOCAL 📁</span>';

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Diky Bot</title><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{background:#0f172a;color:#e2e8f0;font-family:'Segoe UI',sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh}
    .c{background:#1e293b;padding:40px;border-radius:20px;border:1px solid #334155;max-width:500px;width:90%;text-align:center}
    h1{color:#38bdf8;margin-bottom:20px}
    .sb{background:#0f172a;padding:25px;border-radius:15px;margin:15px 0;border:2px solid ${box.connected ? '#22c55e' : '#eab308'}}
    .st{text-align:left;margin-top:20px;font-size:0.9em;color:#94a3b8}
    .st p{padding:5px 0;border-bottom:1px solid #334155}
    .st b{color:#e2e8f0}
    </style></head><body><div class="c">
    <h1>😺 Diky Bot V3</h1>
    <div class="sb" id="box">${box.html}</div>
    <div class="st">
        <p>⏱️ <b>Uptime:</b> <span id="uptime">${h}h ${m}m ${s}s</span></p>
        <p>📨 <b>Mensajes:</b> <span id="msgs">${botState.msgCount}</span></p>
        <p>☁️ <b>DB:</b> <span id="db">${dbBadge}</span></p>
        <p>🔧 <b>Admin:</b> <span id="admin">${ADMIN_NUM || '⚠️'}</span></p>
        <p><b>Ultimo error:</b> <span id="err">${botState.lastDisconnectCode || '-'} ${botState.lastDisconnectReason || ''}</span></p>
    </div></div>
    <script>
    (function () {
        var box = document.getElementById('box');
        var lastSig = ${JSON.stringify(box.sig)};
        function fmt(total) {
            var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
            return h + 'h ' + m + 'm ' + s + 's';
        }
        function pintar(d) {
            if (d.sig !== lastSig) { box.innerHTML = d.html; lastSig = d.sig; }
            box.style.borderColor = d.connected ? '#22c55e' : '#eab308';
            document.getElementById('uptime').textContent = fmt(d.uptime);
            document.getElementById('msgs').textContent = d.msgs;
            document.getElementById('db').innerHTML = d.db;
            document.getElementById('admin').textContent = d.admin;
            document.getElementById('err').textContent = d.err;
        }
        function tick() {
            fetch('/estado.json', { cache: 'no-store' }).then(function (r) {
                return r.ok ? r.json() : null;
            }).then(function (d) {
                if (d) pintar(d);
            }).catch(function () { });
        }
        // Sin recargar la pagina: el QR se reemplaza solo cuando WhatsApp lo renueva.
        setInterval(tick, 5000);
    })();
    </script></body></html>`);
        return;
    }

    if (url.pathname === '/estado.json' && req.method === 'GET') {
        const box = renderStatusBox();
        sendJson(200, {
            html: box.html,
            sig: box.sig,
            connected: box.connected,
            uptime: Math.floor((Date.now() - botState.startTime) / 1000),
            msgs: botState.msgCount,
            db: db.isConnected()
                ? '<span style="background:#166534;color:#4ade80;padding:2px 8px;border-radius:10px">TURSO ✅</span>'
                : '<span style="background:#7f1d1d;color:#fca5a5;padding:2px 8px;border-radius:10px">LOCAL 📁</span>',
            admin: ADMIN_NUM || '⚠️',
            err: `${botState.lastDisconnectCode || '-'} ${botState.lastDisconnectReason || ''}`.trim()
        });
        return;
    }
    // Diagnóstico temporal (solo localhost): forma real de los participantes.
    if (url.pathname === '/debug/kick' && req.method === 'GET') {
        const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
        if (ip !== '127.0.0.1' && ip !== '::1') { sendJson(403, { ok: false }); return; }
        if (!activeSock) { sendJson(503, { ok: false, error: 'sin socket' }); return; }
        const gid = url.searchParams.get('id') || '';
        try {
            const meta = await activeSock.groupMetadata(gid);
            const parts = meta.participants || [];
            const dom = {};
            for (const p of parts) { const d = String(p.id || '').split('@')[1] || '?'; dom[d] = (dom[d] || 0) + 1; }
            const tel = parts.filter(p => p.phoneNumber).map(p => String(p.phoneNumber).split('@')[0].split(':')[0]);
            const muestra = tel.slice(0, 4).map(n => `${n.slice(0, 4)}***${n.slice(-2)} (${n.length})`);
            const lid = parts.filter(p => p.lid).length;
            // Auto-test del resolver con datos reales: se prueban variantes de
            // formato de teléfonos reales y solo se informa si resuelven o no.
            const resolver = require('./utils/kickResolver');
            const indice = resolver.indiceDe(parts);
            const pruebas = indice.filter((m) => m.p.phoneNumber).slice(0, 6).map((m) => {
                const pn = resolver.soloDigitos(m.p.phoneNumber);
                const local = pn.slice(-10);
                return {
                    largo: pn.length,
                    exacto: !!resolver.resolverNumero(indice, pn).miembro,
                    ultimos10: !!resolver.resolverNumero(indice, local).miembro,
                    conCero: !!resolver.resolverNumero(indice, '0' + local).miembro,
                    sinPais: !!resolver.resolverNumero(indice, pn.slice(2)).miembro
                };
            });
            sendJson(200, { ok: true, addressingMode: meta.addressingMode || null, total: parts.length, dominios: dom, conPhoneNumber: tel.length, conLid: lid, muestraTelefonos: muestra, pruebas });
        } catch (e) { sendJson(500, { ok: false, error: e.message }); }
        return;
    }
    if (url.pathname === '/debug/inbox' && req.method === 'GET') {
        const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
        if (ip !== '127.0.0.1' && ip !== '::1') { sendJson(403, { ok: false }); return; }
        sendJson(200, {
            ok: true,
            version: '4.0.0-hybrid',
            rustEngine: rustBridge.getInfo(),
            connected: botState.isConnected,
            privadoActivo: !!botState.privadoActivo,
            ...inboxDiag
        });
        return;
    }
    if (url.pathname === '/health' && req.method === 'GET') {
        const mem = process.memoryUsage();
        const queues = [...colaSalida.entries()].map(([chatId, state]) => ({
            chatId,
            size: state.cola.length,
            procesando: state.procesando,
            slow: esChatLento(chatId),
            errors: state.errors || 0,
            lastSendAgoMs: state.lastSendAt ? Date.now() - state.lastSendAt : null
        }));
        sendJson(200, {
            ok: true,
            version: '4.0.0-hybrid',
            rustEngine: rustBridge.getInfo(),
            connected: botState.isConnected,
            authPaused: !!botState.authPaused,
            privadoActivo: !!botState.privadoActivo,
            instancia: {
                id: botState.instanceId,
                servicio: process.env.RENDER_SERVICE_ID || os.hostname(),
                commit: process.env.RENDER_GIT_COMMIT || '(local)',
                uptimeSeg: Math.floor((Date.now() - botState.startTime) / 1000)
            },
            memMB: {
                rss: +(mem.rss / 1048576).toFixed(1),
                heapUsed: +(mem.heapUsed / 1048576).toFixed(1),
                heapTotal: +(mem.heapTotal / 1048576).toFixed(1)
            },
            latencia: resumenLatencias(),
            stickersPool: { ...stickerPool.getStats(), cacheCleanups: _stickerCleanups },
            stickersCache: getStickerCacheStats(),
            stickerGate: { ...stickerGate },
            antiBan: antiBanGuard.getStats(),
            reachout: { ...reachout },
            inFlightMsgs: mensajesEnVuelo,
            groupMetaCached: groupMetaCache.size,
            groupMetaStats,
            lastDisconnect: {
                code: botState.lastDisconnectCode,
                reason: botState.lastDisconnectReason,
                at: botState.lastDisconnectAt || null
            },
            queues
        });
        return;
    }

    if (url.pathname === '/instancias' && req.method === 'GET') {
        // Cuántos procesos están vivos AHORA con la misma sesión de WhatsApp.
        // 1 = todo bien. 2+ = error 440 y comandos atendidos por el que gane.
        db.instanciasActivas().then(lista => {
            sendJson(200, { ok: true, total: lista.length, instancias: lista });
        }).catch(e => sendJson(500, { ok: false, error: e.message }));
        return;
    }

    if (url.pathname === '/reset-session' && req.method === 'GET') {
        const token = process.env.RESET_SESSION_TOKEN;
        if (!token || url.searchParams.get('token') !== token) {
            sendJson(403, { ok: false, error: 'RESET_SESSION_TOKEN invalido o no configurado' });
            return;
        }
        resetAuthSession('dashboard reset').then(() => {
            sendJson(200, { ok: true, message: 'Sesion de WhatsApp borrada. Render reiniciara el bot.' });
            setTimeout(() => process.exit(0), 800);
        }).catch((e) => sendJson(500, { ok: false, error: e.message }));
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
}

async function resetAuthSession(reason = 'manual reset') {
    if (tursoAuthCancel) {
        try { tursoAuthCancel(); } catch (e) { }
    }
    tursoAuthFlush = null;
    tursoAuthCancel = null;
    try { await db.init(); } catch (e) { }
    await db.nukeSession().catch(() => { });
    if (fs.existsSync(AUTH_DIR)) fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    botState.isConnected = false;
    botState.pairingCode = null;
    botState.qrDataUrl = null;
    botState.qrAt = 0;
    botState.status = 'Sesion borrada. Reiniciando...';
    console.log(`[AUTH RESET] ${reason}`);
}

// ============================================================
//                     STICKER UTILS
// ============================================================
// La detección de formato vive en utils/media.js (la comparten este archivo y
// los comandos: !s, !toimg, !setportada).
const { esBufferAnimado, extParaBuffer, extraerAudioSticker } = require('./utils/media');
const { prepararAudioParaSticker } = require('./utils/stickerSonido');

async function convertirAWebp(buffer, isVideo = false) {
    return convertirAWebpBuffer(buffer, isVideo, { ffmpegPath: FFMPEG_PATH });
}

// Pool combinado de stickers: en PC aprovecha múltiples hilos/paralelismo local;
// en Render (512MB / 0.1 vCPU) cae a 1 ffmpeg secuencial si no hay worker PC.
const ES_ENTORNO_PC = !process.env.RENDER && !process.env.RENDER_SERVICE_ID;
const stickerPool = new StickerPool({
    maxLocal: envInt('MAX_STICKERS_LOCAL', ES_ENTORNO_PC ? 4 : 1, 1),
    maxQueue: envInt('MAX_COLA_STICKERS', 200, 20),
    workerJobTimeoutMs: envInt('WORKER_JOB_TIMEOUT_MS', 60000, 10000),
    localRunner: ({ buffer, esVideo, necesitaAudio, audioBuffer, segundos }) => procesarStickerCompleto({
        buffer,
        esVideo,
        necesitaAudio,
        audioBuffer,
        segundos,
        ffmpegPath: FFMPEG_PATH,
        // En PC corre audio y WebP en paralelo por defecto; en Render (512MB) secuencial salvo override.
        parallelAudio: process.env.STICKER_AUDIO_PARALELO !== undefined
            ? process.env.STICKER_AUDIO_PARALELO === '1'
            : ES_ENTORNO_PC,
        videoThreads: envInt('STICKER_VIDEO_THREADS', ES_ENTORNO_PC ? 2 : 1, 1),
        calidad: process.env.STICKER_CALIDAD || null
    })
});

const httpServer = http.createServer(dashboardHandler).listen(PORT, '0.0.0.0', () => console.log(`🌐 Dashboard en puerto ${PORT}`));
if (process.env.ALLOW_PC_WORKER === '1') {
    stickerPool.attachServer(httpServer);
    console.log('🔌 [PC Worker] WebSocket habilitado (ALLOW_PC_WORKER=1)');
} else {
    console.log('🔒 [PC Worker] WebSocket deshabilitado (ALLOW_PC_WORKER != 1)');
}

// AUTO-DESPERTADOR (anti-sleep de Render Free): Render duerme el servicio a
// los 15 min sin tráfico entrante. Un ping interno cada 10 min cuenta como
// tráfico y lo mantiene despierto 24/7 (~720 h/mes < 750 h del plan Free,
// SIEMPRE que exista UNA sola instancia en la cuenta). No afecta a los
// usuarios: es una request interna al propio /health.
if (process.env.RENDER_EXTERNAL_URL) {
    onceInterval('ping-antisleep', () => {
        fetch(`${process.env.RENDER_EXTERNAL_URL}/health`).catch(() => { });
    }, 10 * 60 * 1000);
    console.log(`⏰ Anti-sleep activo: ping cada 10 min a ${process.env.RENDER_EXTERNAL_URL}/health`);
}

// ============================================================
//                     BOT PRINCIPAL
// ============================================================
// Guard contra timers duplicados en reconexiones (fuga RAM en 512MB):
// startBot() se re-ejecuta en cada reconnect; sin esto cada setInterval
// se duplicaba y acumulaba queries + closures con sock viejo.
function onceInterval(key, fn, ms) {
    if (!global.__botTimers) global.__botTimers = {};
    if (global.__botTimers[key]) clearInterval(global.__botTimers[key]);
    global.__botTimers[key] = setInterval(fn, ms);
    return global.__botTimers[key];
}
// Guard anti-sockets-duplicados (causa del 440 conflict): si startBot se
// re-ejecuta mientras el socket anterior sigue vivo, se cierra el viejo antes
// de crear el nuevo; y los reintentos de reconexión se programan una sola vez.
let activeSock = null;
let reconnectTimer = null;
function scheduleReconnect(ms, motivo) {
    botState.status = motivo;
    if (reconnectTimer) {
        if (VERBOSE_LOGS) console.log(`⏳ Reconnect ya programado, se ignora (${motivo})`);
        return;
    }
    console.log(`🔄 Reconectando en ${Math.round(ms / 1000)}s... (${motivo})`);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; startBot(); }, ms);
}
// ============================================================
async function startBot() {
    botState.status = 'Cargando motor...';
    console.log('🚀 Iniciando Diky Bot V3...');

    // Turso y la versión del protocolo se piden EN PARALELO: antes eran dos
    // esperas de red en serie que alargaban cada arranque en frío.
    // La versión se pide a web.whatsapp.com (sw.js): el JSON de Baileys se
    // queda viejo y WhatsApp responde 405 "client_too_old" cuando el cliente
    // no alcanza la versión mínima. fetchLatestBaileysVersion queda de respaldo.
    const [dbListo, versionWa] = await Promise.all([
        db.init().catch(() => false),
        fetchLatestWaWebVersion().then(r => r.version).catch(() => undefined)
    ]);
    let waVersion = versionWa;
    if (!waVersion) {
        waVersion = await fetchLatestBaileysVersion().then(r => r.version).catch(() => undefined);
    }
    if (waVersion) console.log(`📡 Versión WA Web: ${waVersion.join('.')}`);
    else console.warn('⚠️ No se pudo obtener versión WA, usando default');

    if (dbListo) {
        // revive silencios guardados en DB (tarjeta de silencio) al arrancar
        const activos = await db.silenciadosActivos().catch(() => []);
        for (const s of activos) botState.silenciados.set(String(s.user_id).replace(/\D/g, ''), Number(s.hasta));
        db.limpiarSilenciados().catch(() => {});
    }
    handler.loadCommands(); // Punto 1: Carga dinámica de módulos

    // Auth: Turso Cloud → fallback local
    let authState, saveCreds;
    const tursoAuth = await useTursoAuthState();
    if (tursoAuth) {
        console.log('🔐 Auth: Turso Cloud');
        authState = tursoAuth.state;
        saveCreds = tursoAuth.saveCreds;
        tursoAuthFlush = tursoAuth.flush || null;
        tursoAuthCancel = tursoAuth.cancelPending || null;
    } else {
        console.log('📁 Auth: Local (.bot_session)');
        const local = await useMultiFileAuthState(AUTH_DIR);
        authState = local.state;
        saveCreds = local.saveCreds;
        tursoAuthFlush = null;
        tursoAuthCancel = null;
    }

    // Latido de instancia: permite detectar dos procesos peleando la misma
    // sesión de WhatsApp (error 440 + Bad MAC + "Key used already") y ver qué
    // commit corre cada uno desde /health, sin acceso a los logs de Render.
    // Va ANTES del candado para que la instancia en espera sea visible.
    const SERVICIO_RENDER = process.env.RENDER_SERVICE_ID || os.hostname();
    const COMMIT_DESPLEGADO = process.env.RENDER_GIT_COMMIT || '(local)';
    onceInterval('latido-instancia', () => {
        db.latirInstancia(botState.instanceId, SERVICIO_RENDER, COMMIT_DESPLEGADO, botState.isConnected, PUBLIC_RENDER_URL).catch(() => { });
    }, 30000);
    db.limpiarInstanciasViejas().catch(() => { });
    await db.latirInstancia(botState.instanceId, SERVICIO_RENDER, COMMIT_DESPLEGADO, false, PUBLIC_RENDER_URL).catch(() => { });

    // CANDADO DE INSTANCIA ÚNICA: si hay otra instancia viva (latido < 45 s)
    // con esta misma sesión, NO abrir el socket de WhatsApp. Dos procesos con
    // la misma sesión se descifran los mensajes entre sí y el que pierde tira
    // "Key used already" / "Bad MAC" en bucle, además del 440. El dashboard y
    // /health siguen funcionando mientras espera; reintenta cada 15 s.
    // Gana la instancia que lleva MÁS tiempo viva (empate → id menor), así un
    // duplicado que arranca después nunca le roba la sesión al que ya estaba
    // sirviendo, y dos arranques simultáneos no se bloquean entre sí.
    if (dbListo) {
        const MI_UPTIME = Math.round(process.uptime());
        for (let intento = 1; ; intento++) {
            const otras = (await db.instanciasActivas().catch(() => []))
                .filter(i => i.id !== botState.instanceId && i.haceSeg <= 45);
            if (!otras.length) break;
            const gano = !otras.some(i => (i.uptime || 0) > MI_UPTIME)
                && !otras.some(i => (i.uptime || 0) === MI_UPTIME && i.id < botState.instanceId);
            if (gano) break;
            if (intento === 1 || intento % 4 === 0) {
                console.warn(`🔒 [LOCK] Otra instancia está viva con esta sesión: id=${otras[0].id} servicio=${otras[0].servicio} commit=${otras[0].commit} (latido hace ${otras[0].haceSeg}s). No abro WhatsApp para no pelear la sesión (440/Bad MAC). Borrá o pausá el servicio duplicado en Render.`);
            }
            botState.status = `⏸ Esperando: otra instancia activa (${otras[0].id})`;
            await new Promise(r => setTimeout(r, 15000));
        }
    }

    // Cerrar socket anterior si sigue vivo (evita 2 sockets con la misma
    // sesión = error 440 conflict que deja al bot sordo).
    if (activeSock) {
        try { activeSock.end(undefined); } catch (e) { }
        activeSock = null;
    }

    // Crear socket con versión dinámica y huella coherente con el sistema operativo
    const sock = makeWASocket({
        auth: authState,
        printQRInTerminal: false,
        logger: crearBaileysLogger(),
        browser: process.platform === 'win32' ? Browsers.windows('Chrome') : Browsers.ubuntu('Chrome'),
        version: waVersion,
        connectTimeoutMs: 120000,
        keepAliveIntervalMs: 30000,
        retryRequestDelayMs: 250,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false, // Ahorra CPU y RAM
        msgRetryCounterCache,
        getMessage: async (key) => {
            const entry = key?.id ? recentSentMessages.get(key.id) : null;
            if (entry && (Date.now() - entry.ts < 10 * 60 * 1000)) return entry.msg;
            return undefined;
        },
        cachedGroupMetadata: async (jid) => {
            if (!activeSock || !jid || !jid.endsWith('@g.us')) return undefined;
            return (await obtenerGroupMetadataCached(activeSock, jid)) || undefined;
        }
    });
    activeSock = sock;
    if (sock.ws && typeof sock.ws.on === 'function') {
        // Workaround Baileys #2858: WhatsApp envía estados como stanza <status> de nivel
        // superior; si no se responde con <ack class="status">, el servidor congela la
        // entrega de mensajes en vivo (notify) y solo suelta bloques offline al reconectar.
        sock.ws.on('CB:status', async (node) => {
            try {
                const ack = construirAckStatus(node);
                if (ack && typeof sock.sendNode === 'function') {
                    await sock.sendNode(ack);
                    inboxDiag.statusAcked++;
                }
            } catch (err) {
                console.warn('⚠️ [STATUS ACK] Error:', err?.message || err);
            }
        });
        sock.ws.on('CB:message', () => { inboxDiag.rawFrames++; });
        sock.ws.on('frame', (f) => {
            const t = (f && typeof f === 'object' && f.tag) ? String(f.tag) : 'bin';
            inboxDiag.framesByTag[t] = (inboxDiag.framesByTag[t] || 0) + 1;
        });
    }

    const needsPairingCode = PAIRING_METHOD === 'code' && !sock.authState.creds.registered && BOT_NUMBER;
    let pairingRequested = false;

    // PRIMERO registrar event handlers
    sock.ev.on('creds.update', saveCreds);

    // --- CONEXIÓN ---
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (update.reachoutTimeLock) aplicarReachout(update.reachoutTimeLock);

        if (qr) {
            try {
                botState.qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 280 });
                botState.qrAt = Date.now();
                if (!botState.pairingCode) botState.status = 'QR listo para vincular.';
            } catch (e) {
                console.error('[QR] Error generando QR:', e.message);
            }
        }

        // Si recibimos QR y necesitamos pairing, pedirlo ahora
        if (qr && needsPairingCode && !pairingRequested) {
            const now = Date.now();
            const waitMs = botState.nextPairingRequestAt - now;
            if (waitMs > 0) {
                const waitMin = Math.ceil(waitMs / 60000);
                botState.status = `WhatsApp bloqueo codigos. Espera ${waitMin} min.`;
                if (VERBOSE_LOGS) console.log(`[PAIRING] En backoff, faltan ${waitMin} min.`);
                return;
            }

            // Si ya tenemos un código activo, no pedir otro tan rápido
            if (botState.pairingCode && (now - botState.pairingCodeAt < PAIRING_CODE_TTL_MS)) {
                console.log('♻️ Usando código existente:', botState.pairingCode);
                botState.status = `Vincula con: ${botState.pairingCode}`;
                return;
            }
            botState.pairingCode = null;

            pairingRequested = true;
            const phoneClean = BOT_NUMBER.replace(/[^0-9]/g, '');
            console.log(`📱 Solicitando código de vinculación para: ${phoneClean}...`);
            botState.status = `Generando para ${phoneClean}...`;

            try {
                // Esperar 5 segundos para asegurar que el socket esté totalmente listo
                await delay(5000);
                const code = await sock.requestPairingCode(phoneClean);
                botState.pairingCode = code;
                botState.pairingCodeAt = Date.now();
                botState.nextPairingRequestAt = botState.pairingCodeAt + PAIRING_MIN_INTERVAL_MS;
                botState.pairingFailures = 0;
                console.log('🔑 ¡NUEVO CÓDIGO GENERADO!:', code);
                botState.status = `VINCULAR CON: ${code}`;
            } catch (e) {
                console.error('❌ Error al solicitar código:', e.message);
                pairingRequested = false;
                botState.pairingFailures++;
                const isRateLimit = e.message.includes('rate-overlimit') || e.message.includes('too many') || e.message.includes('429');
                const backoffMs = isRateLimit
                    ? PAIRING_RATE_LIMIT_BACKOFF_MS
                    : Math.min(PAIRING_MIN_INTERVAL_MS * botState.pairingFailures, PAIRING_RATE_LIMIT_BACKOFF_MS);
                botState.nextPairingRequestAt = Date.now() + backoffMs;
                const waitMin = Math.ceil(backoffMs / 60000);
                botState.status = `WhatsApp rechazo el codigo. Espera ${waitMin} min.`;
                console.log(`[PAIRING] Pausa ${waitMin} min para evitar bloqueo de WhatsApp.`);
            }
        }

        if (connection === 'open') {
            console.log('✅ BOT CONECTADO');
            botState.isConnected = true;
            botState.authPaused = false;
            limpiarPausaAuth(AUTH_PAUSED_PATH);
            botState.pairingCode = null;
            botState.qrDataUrl = null;
            botState.qrAt = 0;
            botState.status = 'Online';
            botState.seConectoAlgunaVez = true; // Marcar que SÍ logró conectarse
            errores401 = 0; // Reset del contador de errores al conectar exitosamente
            errores403 = 0;

            // 🚦 ¿La cuenta está restringida ahora mismo? (solo informa)
            actualizarReachout(sock).catch(() => { });
            onceInterval('reachout', () => { actualizarReachout(sock).catch(() => { }); }, 15 * 60 * 1000);

            // 🔄 Cargar comandos explícitamente (evita problemas de carga circular)
            handler.loadCommands();

            // 🔄 Registrar validaciones de comandos (después de cargar todos los comandos)
            handler.registerAllValidations();

            // --- GESTOR DE SUBASTAS (Segundo Plano) ---
            onceInterval('subastas', async () => {
                try {
                    if (!db.isConnected()) return;
                    const subastas = await db.obtenerSubastasActivas();
                    const ahora = Date.now();
                    for (const s of subastas) {
                        if (ahora > s.end_time) {
                            await db.finalizarSubasta(s.id);
                            if (s.highest_bidder_id) {
                                // Hay ganador. Intentamos cobrar.
                                const bidderOk = await db.deducirMonedas(s.highest_bidder_id, s.current_bid);
                                if (bidderOk) {
                                    await db.sumarMonedas(s.seller_id, s.current_bid);
                                    await db.agregarItem(s.highest_bidder_id, s.item_name, 1);
                                    if (s.chat_id) {
                                        enviarConCola(sock, s.chat_id, {
                                            text: `*Subasta finalizada*\nObjeto: *${s.item_name.toUpperCase()}*\nGanador: @${s.highest_bidder_id.split('@')[0]}\nPrecio final: *${s.current_bid}* diky`,
                                            mentions: [s.highest_bidder_id]
                                        }).catch(() => { });
                                    }
                                } else {
                                    await db.agregarItem(s.seller_id, s.item_name, 1);
                                    if (s.chat_id) {
                                        enviarConCola(sock, s.chat_id, { text: `La subasta #${s.id} (*${s.item_name}*) se canceló: el ganador (@${s.highest_bidder_id.split('@')[0]}) no tenía dinero. Objeto devuelto al vendedor.`, mentions: [s.highest_bidder_id] }).catch(() => { });
                                    }
                                }
                            } else {
                                await db.agregarItem(s.seller_id, s.item_name, 1);
                                if (s.chat_id) {
                                    enviarConCola(sock, s.chat_id, { text: `La subasta #${s.id} (*${s.item_name}*) terminó sin ofertas. Objeto devuelto al vendedor.` }).catch(() => { });
                                }
                            }
                        }
                    }
                } catch (e) { console.error('Error en intervalo subastas:', e); }
            }, 60000);

            // --- RECORDATORIOS (!recordar): revisa vencidos cada 30s ---
            // Liviano: 1 query con LIMIT 10, solo envía los vencidos.
            onceInterval('recordatorios', async () => {
                try {
                    if (!db.isConnected()) return;
                    const vencidos = await db.recordatoriosVencidos(Date.now(), 10);
                    for (const r of vencidos) {
                        if (!r.chat_id) continue;
                        await enviarConCola(sock, r.chat_id, {
                            text: `Recordatorio\n@${(r.user_id || '').split('@')[0]}: ${r.texto}`,
                            mentions: r.user_id ? [r.user_id] : []
                        }).catch(() => { });
                    }
                } catch (e) { console.error('Error en intervalo recordatorios:', e.message); }
            }, 30000);

            // Sincronización del catálogo EN SEGUNDO PLANO: antes eran 21
            // escrituras EN SERIE dentro del handler de conexión, así que el
            // bot tardaba en quedar listo después de cada reinicio.
            const local = cargarMangasLocal();
            if (local.length > 0 && db.isConnected()) {
                setImmediate(() => {
                    (async () => {
                        console.log('🔄 Sincronizando catálogo con la DB (fondo)...');
                        for (const m of local) {
                            await db.guardarManga(m.codigo, m.titulo, m.carpeta, m.resumen, m.generos).catch(() => { });
                        }
                    })().catch(() => { });
                });
            }
            // Heartbeat: Guardar credenciales y claves Signal pendientes cada 10 minutos
            onceInterval('heartbeat', async () => {
                if (botState.isConnected && tursoAuthFlush) {
                    try {
                        await tursoAuthFlush();
                        console.log('💓 Heartbeat: Sesión sincronizada con Turso.');
                    } catch (e) { }
                } else if (botState.isConnected && saveCreds) {
                    try {
                        await saveCreds();
                        console.log('💓 Heartbeat: Sesión sincronizada con Turso.');
                    } catch (e) { }
                }
            }, 10 * 60 * 1000);
        }

        if (connection === 'close') {
            botState.isConnected = false;
            const error = lastDisconnect?.error;
            const code = (new Boom(error))?.output?.statusCode;
            botState.lastDisconnectCode = code || null;
            botState.lastDisconnectReason = (error?.message || 'Sin mensaje').slice(0, 180);
            botState.lastDisconnectAt = Date.now();
            console.log(`🔌 Conexión cerrada. Código: ${code} | Razón: ${error?.message || 'Sin mensaje'}`);
            if (code === 440) {
                console.log('⚠️ 440 conflict: otra instancia tiene esta misma sesión abierta (2 deploys solapados u otro proceso con la misma cuenta). Esa otra copia debe apagarse o se seguirán pateando.');
            }

            const authDecision = clasificarDesconexionAuth(code, { errores401, errores403 }, DisconnectReason);
            errores401 = authDecision.errores401;
            errores403 = authDecision.errores403;

            if (authDecision.handled) {
                if (authDecision.shouldReset) {
                    console.log(`🚪 Sesión rechazada (${authDecision.reason}). Limpiando credenciales para generar QR nuevo...`);
                    botState.seConectoAlgunaVez = false;
                    await resetAuthSession(authDecision.reason);
                } else if (authDecision.shouldStop) {
                    console.log(`⛔ ${authDecision.status}`);
                    botState.status = authDecision.status;
                    botState.authPaused = true;
                    escribirPausaAuth(AUTH_PAUSED_PATH, {
                        code,
                        reason: authDecision.reason,
                        status: authDecision.status
                    });
                    return;
                } else {
                    console.log(`⚠️ Desconexión auth: ${authDecision.status}`);
                }
                botState.status = authDecision.status;
                scheduleReconnect(authDecision.waitMs, authDecision.status);
                return;
            }

            // Si hay código de pairing activo, reconectar SIN borrar nada
            if (botState.pairingCode) {
                console.log(`⏳ Código activo (${botState.pairingCode}), reconectando...`);
                botState.status = `Código: ${botState.pairingCode} - ¡Ingresalo ya!`;
                const waitMs = Math.max(PAIRING_CODE_TTL_MS - (Date.now() - botState.pairingCodeAt), 30000);
                botState.nextPairingRequestAt = Date.now() + waitMs;
                scheduleReconnect(waitMs, `Código: ${botState.pairingCode} - ¡Ingresalo ya!`);
                return;
            }

            // Reconexión normal para cualquier otro error
            const reason = code || 'Desconocido';
            botState.status = `Reconectando... (Error: ${reason})`;
            scheduleReconnect(code === 440 ? 15000 : 8000, `Reconectando... (Error: ${reason})`);
        }
    });

    // 🔒 Deduplicación de mensajes: WhatsApp/Baileys puede reenviar el mismo
    // mensaje reciente en el evento messages.upsert tras una reconexion del
    // socket (keepalive de WhatsApp, blips de red, etc.), incluso con el
    // proceso Node corriendo 24/7 sin parar. Sin este filtro, el bot procesaba
    // el mismo comando dos veces en paralelo, causando ejecuciones dobles y
    // el tipico "mensaje + error de que no se pudo ejecutar" por choque de
    // candados/sesiones entre ambas ejecuciones simultaneas.
    const mensajesProcesadosIds = new Map(); // msg.key.id -> timestamp
    const TTL_DEDUP_MS = 2 * 60 * 1000; // 2 minutos es de sobra para cualquier reenvio

    // Semáforo de mensajes en vuelo (ver PROCESAMIENTO CONCURRENTE más abajo).
    const MAX_MSG_CONCURRENT = envInt('PERF_MAX_MSG_CONCURRENT', 32, 8);
    const MAX_MSG_QUEUE = envInt('PERF_MAX_MSG_QUEUE', 150, 32);
    const esperaSlotMensaje = [];
    function adquirirSlotMensaje() {
        if (mensajesEnVuelo < MAX_MSG_CONCURRENT) {
            mensajesEnVuelo++;
            return Promise.resolve(true);
        }
        if (esperaSlotMensaje.length >= MAX_MSG_QUEUE) {
            return Promise.resolve(false);
        }
        return new Promise(resolve => esperaSlotMensaje.push(resolve));
    }
    function liberarSlotMensaje() {
        if (esperaSlotMensaje.length > 0) {
            esperaSlotMensaje.shift()(true);
            return;
        }
        mensajesEnVuelo = Math.max(0, mensajesEnVuelo - 1);
    }

    // Deduplicador de bienvenidas: el mismo join puede llegar por 2 vías
    // (messageStubType en upsert + evento group-participants.update). Ventana
    // de 10 min por grupo+usuario para saludar una sola vez.
    const welcomeDedup = new Map(); // `${groupId}:${user}` -> timestamp
    const TTL_WELCOME_DEDUP_MS = 10 * 60 * 1000;
    function yaSaludado(groupId, user) {
        const key = `${groupId}:${(user || '').split('@')[0]}`;
        const ahora = Date.now();
        const ts = welcomeDedup.get(key);
        if (ts && (ahora - ts < TTL_WELCOME_DEDUP_MS)) return true;
        welcomeDedup.set(key, ahora);
        if (welcomeDedup.size > 500) {
            const oldest = welcomeDedup.keys().next().value;
            welcomeDedup.delete(oldest);
        }
        return false;
    }
    // Normaliza un participante que puede venir como JID string, JSON string
    // (messageStubParameters) u objeto { phoneNumber } de Baileys.
    function normWelcomeJid(p) {
        if (!p) return null;
        if (typeof p === 'string') {
            const t = p.trim();
            if (t.startsWith('{')) {
                try {
                    const o = JSON.parse(t);
                    if (o && o.phoneNumber) return o.phoneNumber;
                } catch (_) { return null; }
            }
            return t.includes('@') ? t : `${t}@s.whatsapp.net`;
        }
        if (typeof p === 'object') return p.phoneNumber || p.id || null;
        return null;
    }

    // Dedupe + interruptor en un solo lugar para las tres vías de entrada.
    // Se consulta la config ANTES de marcar a nadie: si la bienvenida está
    // apagada no se quema el dedupe de 10 minutos.
    async function entradasNuevas(groupId, jids) {
        const conf = await db.tieneBienvenida(groupId).catch(() => ({ activa: false }));
        if (!conf.activa) return [];
        return (jids || []).map(normWelcomeJid).filter(p => p && !yaSaludado(groupId, p));
    }

    async function salidasNuevas(groupId, jids) {
        const conf = await db.tieneDespedida(groupId).catch(() => ({ activa: false }));
        if (!conf.activa) return [];
        return (jids || []).map(normWelcomeJid).filter(p => p && !yaDespedido(groupId, p));
    }

    onceInterval('dedup-cleaner', () => {
        const ahora = Date.now();
        for (const [id, ts] of mensajesProcesadosIds.entries()) {
            if (ahora - ts > TTL_DEDUP_MS) mensajesProcesadosIds.delete(id);
        }
    }, 5 * 60 * 1000);

    // --- MENSAJES ---
    async function ingestarMensajeEntrante(sock, msg, ahora) {
        // IGNORAR mensajes extremadamente viejos (más de 5 minutos) para evitar lag
        const msgTime = Number(msg.messageTimestamp || 0);
        if (msgTime && ahora - msgTime > 300) {
            logInboxDiag({ isGroup: !!msg.key?.remoteJid?.endsWith('@g.us'), fromMe: !!msg.key?.fromMe, ageSec: ahora - msgTime, drop: 'too_old' });
            return;
        }

        // Detectar uniones al grupo por stub (funciona sin ser admin).
        const remoteJidStub = msg.key.remoteJid;
        if (remoteJidStub?.endsWith('@g.us') && [27, 31, 71].includes(msg.messageStubType)) {
            const partes = (msg.messageStubParameters || []).map(normWelcomeJid).filter(Boolean);
            if (partes.length > 0) {
                groupMetaCache.delete(remoteJidStub);
                botState.adminCache.delete(remoteJidStub);
                console.log(`👥 [STUB] Entrada de ${partes.length} usuario(s) a ${remoteJidStub}`);
                const pendientes = await entradasNuevas(remoteJidStub, partes);
                saludarEntradas(sock, remoteJidStub, pendientes);
            }
        }

        // Salidas del grupo por stub (28=REMOVE, 32=LEAVE).
        if (remoteJidStub?.endsWith('@g.us') && [28, 32].includes(msg.messageStubType)) {
            const partes = (msg.messageStubParameters || []).map(normWelcomeJid).filter(Boolean);
            if (partes.length > 0) {
                groupMetaCache.delete(remoteJidStub);
                botState.adminCache.delete(remoteJidStub);
                console.log(`👋 [STUB] Salida de ${partes.length} usuario(s) de ${remoteJidStub}`);
                const salientes = await salidasNuevas(remoteJidStub, partes);
                despedirSalidas(sock, remoteJidStub, salientes);
            }
        }

        // Sin cuerpo y sin stub de entrada/salida: no hay nada que procesar.
        if (!msg.message) {
            if (msg.messageStubType === 2) inboxDiag.ciphertextCount++;
            logInboxDiag({ isGroup: !!msg.key?.remoteJid?.endsWith('@g.us'), fromMe: !!msg.key?.fromMe, stub: msg.messageStubType || null, drop: 'no_message' });
            return;
        }
        const rawTipo = getContentType(msg.message);
        if (IGNORED_WRAPPER_TYPES.has(rawTipo)) {
            logInboxDiag({ isGroup: !!msg.key?.remoteJid?.endsWith('@g.us'), fromMe: !!msg.key?.fromMe, rawTipo, drop: 'ignored_wrapper' });
            return;
        }
        const unwrappedMsg = unwrapMessage(msg.message);
        if (unwrappedMsg && unwrappedMsg !== msg.message) msg.message = unwrappedMsg;
        if (IGNORED_WRAPPER_TYPES.has(getContentType(msg.message))) {
            logInboxDiag({ isGroup: !!msg.key?.remoteJid?.endsWith('@g.us'), fromMe: !!msg.key?.fromMe, rawTipo, drop: 'ignored_wrapper' });
            return;
        }

        // Detectar mensajes de sistema de unión al grupo (alternativa sin ser admin)
        const isGroupMsg = msg.key.remoteJid?.endsWith('@g.us');
        if (isGroupMsg) {
            const groupNotif = msg.message?.groupParticipantAddMessage ||
                               msg.message?.groupParticipantAddedMessage;
            if (groupNotif) {
                const participants = groupNotif.participants || [];
                const groupId = msg.key.remoteJid;
                groupMetaCache.delete(groupId);
                console.log(`👥 [SISTEMA] Detectada entrada de ${participants.length} usuario(s) a ${groupId}`);
                const nuevos = await entradasNuevas(groupId, participants);
                saludarEntradas(sock, groupId, nuevos);
                return;
            }
        }

        const chatId = msg.key.remoteJid;
        const fromMe = msg.key.fromMe;

        // 🔒 Descartar si este mensaje (por su ID unico) ya fue procesado recientemente
        const msgId = msg.key.id;
        if (msgId) {
            if (mensajesProcesadosIds.has(msgId)) return;
            mensajesProcesadosIds.set(msgId, Date.now());
            if (mensajesProcesadosIds.size > 2000) {
                const limite = Date.now() - TTL_DEDUP_MS;
                for (const [id, ts] of mensajesProcesadosIds) {
                    if (ts < limite) mensajesProcesadosIds.delete(id);
                    if (mensajesProcesadosIds.size <= 1500) break;
                }
            }
        }

        const tipo = getContentType(msg.message);

        let texto = '';
        if (tipo === 'conversation') texto = msg.message.conversation || '';
        else if (tipo === 'extendedTextMessage') texto = msg.message.extendedTextMessage?.text || '';
        else if (tipo === 'imageMessage') texto = msg.message.imageMessage?.caption || '';
        else if (tipo === 'videoMessage') texto = msg.message.videoMessage?.caption || '';
        else if (tipo === 'documentMessage') texto = msg.message.documentMessage?.caption || '';
        const textoLimpioIni = limpiarInicioInvisible(texto);

        if (fromMe && !textoLimpioIni.startsWith('!')) return;

        const sender = msg.key.participant || chatId;
        const juegoActivo = botState.juegos[chatId];
        let tieneMangaSesionUpsert = false;
        if (botState.mangaSessions && botState.mangaSessions.size > 0) {
            const TTL_MANGA_UPSERT = 5 * 60 * 1000;
            const nowUpsert = Date.now();
            for (const [k, s] of botState.mangaSessions.entries()) {
                if (k.startsWith(`${chatId}_`) && (nowUpsert - s.ts <= TTL_MANGA_UPSERT)) {
                    tieneMangaSesionUpsert = true;
                    break;
                }
            }
        }
        let tieneNovelaSesionUpsert = false;
        if (botState.novelaSessions && botState.novelaSessions.size > 0) {
            const TTL_NOVELA_UPSERT = 5 * 60 * 1000;
            const nowUpsertN = Date.now();
            for (const [k, s] of botState.novelaSessions.entries()) {
                if (k.startsWith(`${chatId}_`) && (nowUpsertN - s.ts <= TTL_NOVELA_UPSERT)) {
                    tieneNovelaSesionUpsert = true;
                    break;
                }
            }
        }
        const participaEnJuego = tieneMangaSesionUpsert || tieneNovelaSesionUpsert || (juegoActivo && (
            juegoActivo.tipo === 'ahorcado' ||
            (juegoActivo.responder && normJid(juegoActivo.responder) === normJid(sender)) ||
            (juegoActivo.pareja && normJid(juegoActivo.pareja) === normJid(sender)) ||
            (juegoActivo.solicitante && normJid(juegoActivo.solicitante) === normJid(sender))
        ));
        const isCommand = textoLimpioIni.startsWith('!');
        const botBare = (sock.user?.id || '').split(':')[0];
        const mentionedJid = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
        const isMentioned = botBare && (
            texto.includes(`@${botBare}`) ||
            texto.toLowerCase().includes('diky') ||
            mentionedJid.some(jid => jid.includes(botBare)) ||
            msg.message?.extendedTextMessage?.contextInfo?.participant?.includes(botBare)
        );

        if (!isCommand && !participaEnJuego && !isMentioned) {
            logInboxDiag({ isGroup: !!isGroupMsg, fromMe: !!fromMe, rawTipo, tipo, isCmd: false, drop: 'not_relevant' });
            return;
        }
        logInboxDiag({ isGroup: !!isGroupMsg, fromMe: !!fromMe, rawTipo, tipo, isCmd: !!isCommand, drop: null });
        const esStickerCmd = /^!(sa|s|sticker)(\s|$)/i.test(textoLimpioIni);
        (async () => {
            if (!esStickerCmd) {
                const okSlot = await adquirirSlotMensaje();
                if (!okSlot) return;
            }
            try {
                await procesarMensaje(sock, msg);
                botState.msgCount++;
            } catch (e) {
                console.error('❌ Error procesando mensaje:', e.message);
                recordInboxError(isCommand ? textoLimpioIni.split(/\s+/)[0] : 'msg', e.message);
            } finally {
                if (!esStickerCmd) liberarSlotMensaje();
            }
        })();
    }

    sock.ev.on('messages.upsert', async (upsert) => {
        inboxDiag.upsertCount += (upsert.messages || []).length;
        // CRÍTICO: Solo procesar mensajes NUEVOS. 'append' es historial de WhatsApp y causa
        // respuestas duplicadas o perdidas.
        if (upsert.type !== 'notify') {
            if ((upsert.messages || []).length > 0) {
                logInboxDiag({ upsertType: upsert.type, count: upsert.messages.length, drop: 'non_notify' });
            }
            return;
        }

        const messages = upsert.messages || [];
        const ahora = Math.floor(Date.now() / 1000);

        for (const msg of messages) {
            await ingestarMensajeEntrante(sock, msg, ahora);
        }
    });

    // --- BIENVENIDAS (evento de participantes; funciona sin ser admin,
    // pero WhatsApp no siempre lo entrega: el stub en upsert es el respaldo) ---
    sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
        if (id) {
            groupMetaCache.delete(id);
            botState.adminCache.delete(id);
        }
        console.log(`👥 [ADMIN] Evento grupo: ${action} en ${id} para ${participants.length} usuarios`);
        if (action === 'add') {
            const pendientes = await entradasNuevas(id, participants);
            saludarEntradas(sock, id, pendientes);
            return;
        }
        if (action === 'remove' || action === 'leave') {
            const salientes = await salidasNuevas(id, participants);
            despedirSalidas(sock, id, salientes);
        }
    });

    sock.ev.on('groups.update', (updates) => {
        for (const u of updates || []) {
            if (u?.id) {
                groupMetaCache.delete(u.id);
                botState.adminCache.delete(u.id);
            }
        }
    });

    let last463RefreshAt = 0;
    sock.ev.on('messages.update', async (updates) => {
        let hubo463 = false;
        const ahora = Math.floor(Date.now() / 1000);
        for (const u of updates || []) {
            if (u?.update?.message && u?.key?.id && !mensajesProcesadosIds.has(u.key.id)) {
                inboxDiag.lateRecoveredCount++;
                await ingestarMensajeEntrante(sock, {
                    key: u.key,
                    message: u.update.message,
                    messageTimestamp: u.update.messageTimestamp || ahora,
                    pushName: u.update.pushName || ''
                }, ahora).catch(() => { });
            }
            if (!esActualizacion463(u)) continue;
            reachout.bloqueos463++;
            hubo463 = true;
            if (u.key?.remoteJid) marcarChatLento(u.key.remoteJid);
        }
        if (hubo463 && Date.now() - last463RefreshAt > 60000) {
            last463RefreshAt = Date.now();
            console.warn('🚦 [ACK 463] WhatsApp rechazó un envío (reachout timelock / tctoken).');
            actualizarReachout(sock).catch(() => { });
        }
    });

    // Keep-alive para Render
    if (RENDER_URL) {
        onceInterval('keepalive', () => axios.get(RENDER_URL).catch(() => { }), 4 * 60 * 1000);
    }

    // --- MODO DIOS AUTOMÁTICO (Cada 5 horas recarga al Admin) ---
    onceInterval('modo-dios', async () => {
        if (ADMIN_NUM) {
            const adminJid = ADMIN_NUM + '@s.whatsapp.net';
            try {
                console.log('⚡ [MODO DIOS] Restaurando stats del Administrador Principal...');
                await db.actualizarUsuario(adminJid, {
                    monedas: 1000000000,
                    xp: 1000000,
                    nivel: 999,
                    inventario: JSON.stringify({
                        pico_platino: 99,
                        cebo: 99,
                        silencio: 99,
                        fruta: 99,
                        escudo: 99,
                        pocion_xp: 99
                    })
                });
            } catch (e) {
                console.error('❌ Error en recarga Modo Dios:', e.message);
            }
        }
    }, 5 * 60 * 60 * 1000); // 5 Horas

    // --- SORTEO DE LOTERÍA AUTOMÁTICO (Cada 6 horas) ---
    onceInterval('loteria', async () => {
        if (!botState.loteria || botState.loteria.participantes.length === 0) return;
        const pool = botState.loteria.participantes;
        const winner = pool[Math.floor(Math.random() * pool.length)];
        const premio = botState.loteria.pozo;

        try {
            await db.sumarMonedas(winner, premio);
            const u = await db.obtenerUsuario(winner);
            const alias = u.nombre_wa || winner.split('@')[0];

            // Notificar al ganador (Buscamos un grupo activo o enviamos al admin como log)
            // Para simplicidad, se registra y el usuario lo verá en su perfil
            console.log(`🎫 [LOTERÍA] Sorteo realizado. Ganador: ${alias} | Premio: ${premio} diky.`);

            // Reset
            botState.loteria = { participantes: [], pozo: 0 };
        } catch (e) {
            console.error('❌ Error en sorteo de lotería:', e.message);
        }
    }, 6 * 60 * 60 * 1000);
}

// ============================================================
//                     PROCESADOR DE MENSAJES
// ============================================================
async function procesarMensaje(sock, msg) {
    try {
        const chatId = msg.key.remoteJid;
        const sender = msg.key.participant || chatId;
        const isGroup = chatId.endsWith('@g.us');
        const unwrappedProc = unwrapMessage(msg.message);
        if (unwrappedProc && unwrappedProc !== msg.message) msg.message = unwrappedProc;
        const msgType = getContentType(msg.message);

        // --- ESCÁNER: stickers con sonido que llegan de WhatsApp real ---
        // Registra el formato EXACTO del audio embebido (campo 26) para
        // replicarlo en los que envía el bot. Solo corre si el sticker trae
        // audio; cero costo para el resto del tráfico.
        if (msg.message?.stickerMessage?.audioMessage) {
            try {
                const a = msg.message.stickerMessage.audioMessage;
                console.log(`\n🔬 [SONIDO-DE-VERDAD] sticker recibido con audio embebido:`);
                console.log(`   mimetype: ${a.mimetype}`);
                console.log(`   seconds: ${a.seconds} | ptt: ${a.ptt} | viewOnce: ${a.viewOnce}`);
                console.log(`   waveform: ${a.waveform ? a.waveform.length + ' bytes' : 'AUSENTE'} | streamingSidecar: ${a.streamingSidecar ? a.streamingSidecar.length + ' bytes' : 'no'}`);
                console.log(`   fileLength: ${a.fileLength} | url: ${String(a.url || '').slice(0, 70)}`);
                console.log(`   directPath: ${String(a.directPath || '').slice(0, 70)}`);
                console.log(`   mediaKeyTimestamp: ${a.mediaKeyTimestamp}\n`);
            } catch (e) { }
        }

        // --- SILENCIO CHECK ---
        const silenciadoHasta = botState.silenciados.get(numJid(sender));
        if (silenciadoHasta && Date.now() < silenciadoHasta) {
            if (VERBOSE_LOGS) console.log(`[SILENT] comando ignorado: sender ${(sender || '').split('@')[0]} silenciado hasta ${new Date(silenciadoHasta).toISOString()}`);
            return;
        }

        // --- EXTRACCIÓN Y LIMPIEZA ---
        const quotedMsgId = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage ?
            msg.message.extendedTextMessage.contextInfo.stanzaId :
            (msg.message?.extendedTextMessage?.contextInfo?.stanzaId);
        const quotedParticipant = msg.message?.extendedTextMessage?.contextInfo?.participant;

        let txt = '';
        if (msgType === 'conversation') txt = msg.message.conversation || '';
        else if (msgType === 'extendedTextMessage') txt = msg.message.extendedTextMessage?.text || '';
        else if (msgType === 'imageMessage') txt = msg.message.imageMessage?.caption || '';
        else if (msgType === 'videoMessage') txt = msg.message.videoMessage?.caption || '';
        else if (msgType === 'documentMessage') txt = msg.message.documentMessage?.caption || '';
        txt = limpiarInicioInvisible(txt);
        const pushName = msg.pushName || '';

        const cleanTxt = (rust && typeof rust.normalizarComando === 'function')
            ? rust.normalizarComando(txt)
            : txt.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.,]$/, "");
        let cmd = cleanTxt;
        const isCommand = cmd.startsWith('!');
        const cleanNumber = (n) => (n || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        const senderClean = cleanNumber(sender);
        const botNumClean = cleanNumber(sock.user?.id || BOT_NUMBER || '');
        const esNumeroVinculado = Boolean(
            msg.key?.fromMe
            || (botNumClean.length >= 7 && senderClean === botNumClean)
        );
        const cmdInicio = isCommand ? cmd.split(' ')[0] : '';
        // Por defecto ignora en silencio TODO al privado (ni DB, ni leído, ni respuesta);
        // solo el número vinculado del bot puede activar/desactivar con `!privado on/off`.
        if (!permitirMensajePrivado({
            isGroup,
            esNumeroVinculado,
            esComandoPrivado: cmdInicio === '!privado',
            privadoActivo: !!botState.privadoActivo
        })) {
            antiBanGuard.registrarDmBloqueado();
            return;
        }
        const juegoActivo = botState.juegos[chatId];

        // --- AFK + ACTIVIDAD (solo grupos, sin costo por mensaje) ---
        if (isGroup) {
            // 1. Quien escribe deja de estar AFK (aviso de vuelta, sin bloquear)
            if (botState.afkCache.has(sender)) {
                botState.afkCache.delete(sender);
                db.clearAFK(sender).catch(() => {});
                enviarConCola(sock, chatId, {
                    text: `@${sender.split('@')[0]} volvió. Ya no está AFK.`,
                    mentions: [sender]
                }).catch(() => {});
            }
            // 2. Conteo para !topactivos (se guarda en Turso con el batch de 1 min)
            batchActividad(chatId, sender);
            // 3. Si mencionan a alguien AFK, avisar con su motivo
            const mencs = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid
                || msg.message?.imageMessage?.contextInfo?.mentionedJid || [];
            const ausentes = mencs.filter(j => j && j !== sender && botState.afkCache.has(j));
            if (ausentes.length > 0) {
                (async () => {
                    const lineas = [];
                    for (const j of ausentes.slice(0, 3)) {
                        const mem = botState.afkCache.get(j);
                        let motivo = mem?.motivo, ts = mem?.ts;
                        if (!motivo) {
                            const row = await db.getAFK(j).catch(() => null);
                            if (!row) { botState.afkCache.delete(j); continue; }
                            motivo = row.motivo; ts = row.ts;
                            botState.afkCache.set(j, { motivo, ts });
                        }
                        const mins = Math.max(1, Math.round((Date.now() - (ts || Date.now())) / 60000));
                        lineas.push(`@${j.split('@')[0]} está AFK (hace ~${mins} min).\nMotivo: ${motivo || 'sin motivo'}`);
                    }
                    if (lineas.length > 0) {
                        await enviarConCola(sock, chatId, { text: lineas.join('\n\n'), mentions: ausentes });
                    }
                })().catch(() => {});
            }
        }

        // --- REGISTRO INTELIGENTE DE NOMBRE (WhatsApp Nickname) ---
        // Nunca con mensajes propios (fromMe): el pushName ahí es el del
        // perfil del teléfono del bot y renombraría filas ajenas a 'Dex'.
        if (pushName && isCommand && !msg.key.fromMe) {
            const ahoraNombre = Date.now();
            if (ahoraNombre - (nombreWaSync.get(sender) || 0) > NOMBRE_WA_TTL_MS) {
                nombreWaSync.set(sender, ahoraNombre);
                if (nombreWaSync.size > 1000) nombreWaSync.delete(nombreWaSync.keys().next().value);
                db.obtenerUsuario(sender)
                    .then(u => {
                        if (u && u.nombre_wa !== pushName) {
                            return db.actualizarUsuario(sender, { nombre_wa: pushName });
                        }
                    })
                    .catch(() => { });
            }
        }

        // --- FILTRO DE RELEVANCIA (Ahorro de CPU) ---
        const senderJidClean = (sender || '').split('@')[0].split(':')[0];
        let tieneMangaSesion = false;
        if (botState.mangaSessions && botState.mangaSessions.size > 0) {
            const TTL_MANGA_SES = 5 * 60 * 1000;
            const nowMs = Date.now();
            for (const [k, s] of botState.mangaSessions.entries()) {
                if (k.startsWith(`${chatId}_`) && (nowMs - s.ts <= TTL_MANGA_SES)) {
                    tieneMangaSesion = true;
                    break;
                }
            }
        }
        let tieneNovelaSesion = false;
        if (botState.novelaSessions && botState.novelaSessions.size > 0) {
            const TTL_NOVELA_SES = 5 * 60 * 1000;
            const nowMsN = Date.now();
            for (const [k, s] of botState.novelaSessions.entries()) {
                if (k.startsWith(`${chatId}_`) && (nowMsN - s.ts <= TTL_NOVELA_SES)) {
                    tieneNovelaSesion = true;
                    break;
                }
            }
        }

        const participaEnJuego = tieneMangaSesion || tieneNovelaSesion || (juegoActivo && (
            juegoActivo.tipo === 'ahorcado' ||
            (juegoActivo.responder && normJid(juegoActivo.responder) === normJid(sender)) ||
            (juegoActivo.pareja && normJid(juegoActivo.pareja) === normJid(sender)) ||
            (juegoActivo.solicitante && normJid(juegoActivo.solicitante) === normJid(sender))
        ));

        if (!isCommand && !participaEnJuego && !isGroup) return;

        // --- SETUP DE PRIVILEGIOS (solo para comandos) ---
        const isGlobalAdmin = ADMIN_NUMBERS_CLEAN.some(adminClean =>
            senderClean.includes(adminClean) || adminClean.includes(senderClean)
        );
        let isAdmin = isGlobalAdmin;

        if (isCommand && isGroup && !isAdmin) {
            const esAdminEn = (lista) =>
                lista.includes(senderClean) || lista.includes(sender) ||
                lista.some(a => senderClean.includes(a) || a.includes(senderClean));

            const cached = botState.adminCache.get(chatId);
            const ahora = Date.now();
            let lista = cached && (ahora - cached.time < TTL_ADMIN) ? cached.admins : null;

            // Si el remitente NO está en la lista (posible admin nuevo con caché
            // viejo), refrescar de forma esperada con timeout en vez de usar el
            // caché vencido: así el primer comando del nuevo admin ya funciona.
            if (!lista || !esAdminEn(lista)) {
                const lastFetch = adminFetchAt.get(chatId) || 0;
                const cachedMeta = groupMetaCache.get(chatId);
                if (cachedMeta?.participants) {
                    lista = normalizarAdminsMeta(cachedMeta.participants);
                    botState.adminCache.set(chatId, { admins: lista, time: Date.now() });
                } else if (!lista || (ahora - lastFetch >= ADMIN_FETCH_MIN_MS)) {
                    adminFetchAt.set(chatId, ahora);
                    const metadata = await obtenerGroupMetadataCached(sock, chatId);
                    if (metadata?.participants) {
                        lista = normalizarAdminsMeta(metadata.participants);
                    }
                } else {
                    // Throttle activo con caché previa: refresco en segundo plano
                    obtenerGroupMetadataCached(sock, chatId).catch(() => { });
                }
            }

            if (lista && esAdminEn(lista)) {
                isAdmin = true;
            } else if (VERBOSE_LOGS) {
                console.log(`[ADMIN] ${chatId} ${senderClean} no es admin (lista: ${lista ? lista.length : 'sin caché'}).`);
            }
        }

        // --- LÓGICA DE RESPUESTA A JUEGOS Y SESIONES INTERACTIVAS ---
        const marcarLeido = () => {
            if (!msg.key?.fromMe && msg.key?.id && chatId) {
                sock.readMessages([msg.key]).catch(() => {});
            }
        };
        if (botState.juegos[chatId]) {
            if (participaEnJuego) marcarLeido();
            const context = { chatId, sender, cmd, txt, quotedMsgId, botState, db, isCommand };
            const wasGameResponse = await handleGameResponse(sock, msg, context);
            if (wasGameResponse) return;
        }

        if (tieneMangaSesion) {
            marcarLeido();
            const context = {
                chatId, sender, cmd, txt, msg, botState, db, isCommand, isGroup, isAdmin, isGlobalAdmin,
                pushName, downloadMediaMessage, traducirConCache, FFMPEG_PATH, ADMIN_NUM,
                quotedMsgId, quotedParticipant, msgType
            };
            const wasMangaResponse = await handleMangaSession(sock, msg, context);
            if (wasMangaResponse) return;
        }

        if (tieneNovelaSesion) {
            marcarLeido();
            const context = {
                chatId, sender, cmd, txt, msg, botState, db, isCommand, isGroup, isAdmin, isGlobalAdmin,
                pushName, quotedMsgId, quotedParticipant, msgType
            };
            const wasNovelaResponse = await handleNovelaSession(sock, msg, context);
            if (wasNovelaResponse) return;
        }

        if (isCommand) {
            const start = cmd.split(' ')[0];
            if (start === '!privado' && !esNumeroVinculado) return;
            // 🔍 DEBUG LOG — Eliminar cuando todo funcione
            if (VERBOSE_LOGS) console.log(`[CMD] ${start} | sender=${sender} | isGlobalAdmin=${isGlobalAdmin} | isGroup=${isGroup} | chatId=${chatId?.slice(-10)}`);
            // 🛡️ ANTI-DUPLICADO: mismo remitente + mismo comando + mismo texto
            // + misma cita en <5s se descarta (dos instancias vivas procesando
            // el mismo mensaje, o eco duplicado de WhatsApp). No es castigo:
            // un humano casi nunca repite el comando idéntico en 5 segundos.
            if (!globalThis.__dupCmd) globalThis.__dupCmd = new Map();
            const esStickerIlimitado = UNLIMITED_STICKER_CMDS.has(start);
            const tieneMediaPropia = msgType === 'imageMessage' || msgType === 'videoMessage' || msgType === 'documentMessage';
            const dupId = (esStickerIlimitado || tieneMediaPropia) ? `|${msg.key?.id || ''}` : '';
            const dupKey = `${sender}|${chatId}|${start}|${txt}|${quotedMsgId || ''}${dupId}`;
            const ahoraDup = Date.now();
            const ultimoDup = globalThis.__dupCmd.get(dupKey) || 0;
            if (!esStickerIlimitado && ahoraDup - ultimoDup < 5000) {
                if (VERBOSE_LOGS) console.log(`[DUP] ${start} duplicado (<5s), se ignora.`);
                return;
            }
            globalThis.__dupCmd.set(dupKey, ahoraDup);
            if (globalThis.__dupCmd.size > 500) {
                for (const [k, ts] of globalThis.__dupCmd) {
                    if (ahoraDup - ts > 5000) globalThis.__dupCmd.delete(k);
                    if (globalThis.__dupCmd.size <= 400) break;
                }
            }
            const comandosValidos = [
                '!menu', '!menu2', '!help', '!ping', '!s', '!sticker', '!sa', '!v', '!toimg', '!ascii', // !sa: sticker con audio, comando separado
                '!efecto', '!efectos', '!invertir', '!pixel', '!blur', '!gris', '!sepia', '!espejo', '!rotar', '!circulo', '!deepfry', '!meme', '!optimizar',
                '!stexto', '!wanted', '!marco', '!collage', '!reversa', '!rapido', '!lento', '!topdf', '!quote', '!cita',
                '!ardilla', '!grave', '!robot', '!eco', '!reversa_audio',
                '!profile', '!p', '!perfil', '!config', '!marry', '!divorce',
                '!catalogo', '!manga', '!modomanga', '!leer', '!buscar', '!recomanga', '!parar', '!setmanga', '!sincronizar',
                '!decir', '!setdecir', '!letra', '!waifu', '!trace', '!personaje', '!anime', '!proximo', '!estrenos', '!temporada', '!wiki', '!estudio', '!recomendar', '!random',
                '!quiz', '!quizanime', '!adivina', '!matematicas', '!bandera', '!ahorcado', '!ahorcadoanime', '!sopaletras', '!inglish', '!pescar', '!pokemon', '!duelo', '!duelo_real', '!aceptar',
                '!slot', '!ruleta', '!ruleta_rusa', '!ppt', '!pptx', '!minar', '!apostar', '!dado', '!moneda', '!8ball',
                '!bj', '!blackjack', '!poker', '!minas', '!carta', '!donde', '!deljuego', '!suelten', '!carrera',
                '!puente', '!mazmorra', '!cofre', '!bomba', '!cazar',
                '!roast', '!cumplido', '!ship', '!love', '!gay', '!iq', '!suerte', '!top', '!horoscopo', '!seria', '!kill', '!chiste', '!hacker', '!reto', '!verdad',
                '!pat', '!hug', '!kiss', '!slap', '!punch', '!cry', '!dance', '!bite', '!highfive',
                '!fumar', '!cafe', '!puchero', '!sonrojar', '!baka', '!dormir', '!comiendo', '!pensar',
                '!patear', '!celebrar', '!aburrido', '!risa', '!smug', '!stare',
                '!tag', '!reglas', '!setreglas', '!borrareglas', '!kick', '!adm', '!promover', '!bot', '!bienvenida', '!setbienvenida', '!despedida', '!setdespedida', '!setportada', '!setsticker', '!news', '!broadcast', '!anuncio', '!sorteo', '!rifa',
                '!tienda', '!comprar', '!vender', '!inventario', '!mejor', '!bounty', '!regalar', '!regalaritem', '!dar',
                '!antispam', '!mododios', '!remoto', '!autoadmin', '!antifarma', '!reacciones', '!privado',
                '!prestigio', '!loteria', '!clase', '!trivia', '!daily', '!w', '!slut', '!robar', '!canjear',
                '!subastar', '!subastas', '!ofertar',
                '!waifus', '!mascotas', '!alimentar', '!casar', '!proponer', '!logros', '!tareas',
                '!ver',
                '!reconovela', '!novela',
                '!dinosaurios', '!aves', '!dragones', '!acuaticos', '!salvajes', '!miticos',
                '!parque', '!principal', '!lucha', '!escudo',
                '!aceptar_lucha', '!rechazar_lucha', '!comprar_mascota', '!rechazar',
                '!emojimix', '!ttt', '!warn', '!unwarn', '!warns', '!afk', '!encuesta', '!topactivos', '!fantasmas', '!recordar', '!recordatorios',
                '!gstick', '!stick', '!misstickers', '!borrastick',
                '!pptpvp', '!c4', '!quizduelo', '!bingo',
                '!dados', '!tirar', '!numero', '!mates', '!carrera2', '!avanza', '!naval', '!fuego', '!reflejos', '!maraton', '!simon',
                '!hongbao', '!abrir', '!mentiroso', '!apuesta', '!duda', '!cadena', '!traidor', '!soy', '!votar', '!botella', '!girar',
                '!pares', '!voltea', '!ahorcado2', '!palabra', '!palabron', '!esgrima', '!tira', '!puja', '!miento', '!cual', '!globo', '!inflar', '!anagrama', '!rima',
                '!wordle', '!intruso', '!supervivencia', '!cazatesoros', '!ruleta2', '!escalera', '!caja',
            ];
            const comandosValidosSet = globalThis.__comandosValidosSet || (globalThis.__comandosValidosSet = new Set(comandosValidos));

            if (FAST_COMMANDS.has(start) && (handler.commands.has(start) || comandosValidosSet.has(start))) {
                marcarLeido();
                const args = txt.split(' ').slice(1);
                const sockProxy = crearSockProxy(sock, { queueSend: false, permitirReacciones: false, comando: start });
                const extras = {
                    start, cmd, txt, args, sender, pushName, isGroup, isAdmin, isGlobalAdmin, esNumeroVinculado,
                    botState, db, delay, FFMPEG_PATH, ADMIN_NUM,
                    traducirConCache, convertirAWebp, extraerAudioSticker, prepararAudioParaSticker, downloadMediaMessage,
                    quotedMsgId, quotedParticipant, msgType,
                    sockOriginal: sock
                };
                const fastStart = Date.now();
                const executedFast = await handler.handleCommand(start, sockProxy, chatId, msg, args, extras);
                if (executedFast) {
                    registrarLatencia(start, Date.now() - fastStart);
                    return;
                }
            }

            // --- RATE LIMIT DE STICKERS (anti-ban): 1 cada 45s por usuario, cooldown global, máx N/min por grupo ---
            if (esStickerIlimitado) {
                if (isGlobalAdmin) {
                    stickerGate.adminSkip++;
                } else {
                    // 1) Límite de 45 s del usuario, SIEMPRE primero: si ya hizo un
                    //    sticker tiene que ver cuánto le falta, aunque el bot esté en
                    //    su pausa global de 4 s (antes se salía en silencio en el global
                    //    y por eso el aviso "no salía nunca" al reintentar seguido).
                    const stickerWait = consultarCooldown(sender, '!s-user', STICKER_USER_COOLDOWN_MS);
                    if (stickerWait > 0) {
                        stickerGate.userHits++;
                        const avisoKey = `${start}-wait-notice`;
                        if (consultarCooldown(sender, avisoKey, AVISO_STICKER_COOLDOWN_MS) === 0) {
                            const enviado = await enviarAvisoInmediato(
                                sock, chatId, msg,
                                textoAvisoSticker({ comando: start, segundos: stickerWait }),
                                { pausaGlobal, antiBanGuard }
                            );
                            if (enviado) {
                                verificarCooldown(sender, avisoKey, AVISO_STICKER_COOLDOWN_MS);
                                stickerGate.notices++;
                            }
                        }
                        return;
                    }
                    // 2) Cooldown global: mínimo N segundos entre CUALQUIER sticker del bot.
                    //    Si frena, avisa cuánto falta: antes salía en silencio.
                    const stickerGlobalWait = verificarCooldown('BOT', '!s-global', STICKER_GLOBAL_COOLDOWN_MS);
                    if (stickerGlobalWait > 0) {
                        const avisoKey = `${start}-global-notice`;
                        if (consultarCooldown(sender, avisoKey, AVISO_STICKER_COOLDOWN_MS) === 0) {
                            const enviado = await enviarAvisoInmediato(
                                sock, chatId, msg,
                                textoAvisoSticker({ comando: start, segundos: stickerGlobalWait }),
                                { pausaGlobal, antiBanGuard }
                            );
                            if (enviado) {
                                verificarCooldown(sender, avisoKey, AVISO_STICKER_COOLDOWN_MS);
                                stickerGate.notices++;
                            }
                        }
                        return;
                    }
                    // 3) Presupuesto por grupo/minuto (desactivado si es 0)
                    if (isGroup && STICKER_GROUP_PER_MIN > 0) {
                        const ahora = Date.now();
                        let budget = stickerGroupBudget.get(chatId);
                        if (!budget || ahora - budget.windowStart > 60000) {
                            budget = { count: 0, windowStart: ahora };
                            stickerGroupBudget.set(chatId, budget);
                        }
                        if (budget.count >= STICKER_GROUP_PER_MIN) {
                            const restantes = Math.max(1, Math.ceil((60000 - (ahora - budget.windowStart)) / 1000));
                            if (consultarCooldown(chatId, 'sticker-group-notice', AVISO_STICKER_COOLDOWN_MS) === 0) {
                                const enviado = await enviarAvisoInmediato(
                                    sock, chatId, msg,
                                    textoAvisoGrupo({ segundos: restantes }),
                                    { pausaGlobal, antiBanGuard }
                                );
                                if (enviado) {
                                    verificarCooldown(chatId, 'sticker-group-notice', AVISO_STICKER_COOLDOWN_MS);
                                    stickerGate.notices++;
                                }
                            }
                            return;
                        }
                        budget.count++;
                    }
                    // 4) Recién ahora se marca el turno del usuario: si el sticker
                    //    igual no se hace (global o cupo del grupo), no se le castiga.
                    verificarCooldown(sender, '!s-user', STICKER_USER_COOLDOWN_MS);
                }
            }

            // --- COOLDOWN GLOBAL (anti-spam / anti rate-limit de WhatsApp) ---
            const cooldownMs = (isAdmin || esNumeroVinculado) ? 0 : 300;
            if (cooldownMs > 0) {
                const globalWait = verificarCooldown(sender, 'global', cooldownMs);
                if (globalWait > 0) {
                    return;
                }
            }

            if (handler.commands.has(start) || comandosValidosSet.has(start)) {
                // --- SOLO SI ES COMANDO HACEMOS LOS CHECKS PESADOS ---

                // 1. ¿Grupo Activo? (Optimizado con caché combinada)
                let groupConfig = { active: null, ai: { activado: false } };
                if (isGroup && !['!ping', '!bot', '!privado'].includes(start)) {
                    groupConfig = await obtenerConfigGrupo(chatId);
                    const active = groupConfig.active;

                    if (!active && !isAdmin) {
                        return enviarConCola(sock, chatId, {
                            text: 'El bot no está activado en este grupo.\nUn administrador debe escribir !bot on para activarlo.'
                        }, { quoted: msg });
                    }
                }
                const groupConf = groupConfig.active;

                // 2. SISTEMA DE COOLDOWN POR COMANDO
                // RPG: 6 segundos POR USUARIO (no bloquea a otros usuarios del grupo)
                const rpgCmds = ['!pescar', '!minar', '!cazar', '!duelo_real', '!pokemon'];
                if (rpgCmds.includes(start)) {
                    const rpgWait = verificarCooldown(sender, start, 6000);
                    if (rpgWait > 0 && !isAdmin) {
                        return sock.sendMessage(chatId, { text: `Espera ${rpgWait}s para volver a usar ${start}.` }, { quoted: msg });
                    }
                }

                // Multimedia pesados: 8 seg para usuarios normales (!s / !sticker libres sin cooldown)
                if (!isAdmin) {
                    const heavyCmds = ['!v', '!trace', '!top', '!waifu', '!kill', '!slap', '!punch', '!toimg'];
                    if (heavyCmds.includes(start)) {
                        const wait = verificarCooldown(sender, start, 8000);
                        if (wait > 0) return sock.sendMessage(chatId, { text: `Espera ${wait}s para volver a usar ${start}.` }, { quoted: msg });
                    }
                }

                // 3. Modo Admin (Restricción)
                const isModoAdminActivo = groupConf ? groupConf.modo_admin === 1 : (botState.modoAdmin[chatId] || false);
                if (isGroup && isModoAdminActivo && !isAdmin && !(start === '!privado' && esNumeroVinculado)) {
                    if (VERBOSE_LOGS) console.log(`[SILENT] ${start} ignorado: modo admin activo y sender no es admin`);
                    return;
                }

                // 3.5. Modo Manga (solo comandos de manga + admin)
                const isModoMangaActivo = groupConf ? groupConf.modo_manga === 1 : (botState.mangaMode.get(chatId) || false);
                if (isGroup && isModoMangaActivo) {
                    const mangaAllowed = [
                        '!manga', '!leer', '!catalogo', '!buscar', '!recomanga', '!parar', '!setmanga',
                        '!bot', '!adm', '!menu', '!menu2', '!help', '!ping'
                    ];
                    if (!mangaAllowed.includes(start) && !(start === '!privado' && esNumeroVinculado)) {
                        if (VERBOSE_LOGS) console.log(`[SILENT] ${start} ignorado: modo manga activo`);
                        return; // Silenciosamente ignorar
                    }
                }

                // --- ESTADÍSTICAS Y RACHAS (Write-Behind: acumula en RAM, sincroniza cada 2 min) ---
                batchRegistrarComando(sender);
                batchActualizarRacha(sender);

                // --- SISTEMA ANTI-SPAM (NUEVO - PER GRUPO) ---
                // !s y !sticker quedan exentos para poder crear stickers sin límite
                const isAntiSpamActivo = groupConf ? groupConf.antispam === 1 : botState.antiSpam.active;
                if (isAntiSpamActivo && !isAdmin && !esNumeroVinculado && !esStickerIlimitado) {
                    const ahora = Date.now();
                    if (rust && typeof rust.spamCheck === 'function') {
                        const spamInfo = rust.spamCheck(`${chatId}:${sender}`, txt, ahora);
                        if (spamInfo && spamInfo.isSpam) {
                            if (verificarCooldown(sender, 'spam-sim', 15000) === 0) {
                                sock.sendMessage(chatId, { text: 'Anti-spam: evita repetir el mismo comando en ráfaga.' }, { quoted: msg }).catch(() => { });
                            }
                            return;
                        }
                    }
                    let stats = botState.antiSpam.tracker.get(sender);

                    if (!stats || (ahora - stats.startTime > botState.antiSpam.interval)) {
                        stats = { count: 1, startTime: ahora };
                    } else {
                        stats.count++;
                    }
                    botState.antiSpam.tracker.set(sender, stats);

                    // Límite de tamaño del tracker para evitar memory leak
                    if (botState.antiSpam.tracker.size > 1000) {
                        const oldest = botState.antiSpam.tracker.keys().next().value;
                        botState.antiSpam.tracker.delete(oldest);
                    }

                    if (stats.count > botState.antiSpam.limit) {
                        botState.silenciados.set(numJid(sender), ahora + botState.antiSpam.banTime);
                        botState.antiSpam.tracker.delete(sender); // Limpiar rastro tras baneo
                        return sock.sendMessage(chatId, {
                            text: `Anti-spam: superaste 100 comandos por hora.\nQuedas silenciado 2 horas.`
                        }, { quoted: msg });
                    }

                    // Limpieza periódica del Map (para no saturar RAM) - 20% probabilidad
                    if (Math.random() < 0.20) {
                        for (const [uid, s] of botState.antiSpam.tracker.entries()) {
                            if (ahora - s.startTime > botState.antiSpam.interval) botState.antiSpam.tracker.delete(uid);
                        }
                    }
                }

                if (isAdmin && VERBOSE_LOGS) {
                    console.log(`📡 Admin Cmd: ${cmd}`);
                }

                marcarLeido();

                // 4. Reacción inmediata
                let emoji = '⚡';

                // Reacciones temáticas
                switch (start) {
                    case '!menu': case '!menu2': emoji = '📜'; break;
                    case '!ping': emoji = '📡'; break;
                    case '!v': emoji = '🎨'; break;
                    case '!s': case '!sticker': case '!sa': emoji = '🖼️'; break;
                    case '!kill': case '!slap': case '!punch': emoji = '💢'; break;
                    case '!pat': case '!hug': case '!kiss': case '!sonrojar': case '!puchero': emoji = '💕'; break;
                    case '!cry': emoji = '😭'; break;
                    case '!dance': emoji = '💃'; break;
                    case '!bite': emoji = '👄'; break;
                    case '!highfive': emoji = '🙌'; break;
                    case '!fumar': case '!cafe': emoji = '🚬'; break;
                    case '!dormir': emoji = '😴'; break;
                    case '!comiendo': emoji = '😋'; break;
                    case '!aburrido': emoji = '🥱'; break;
                    case '!celebrar': emoji = '🥳'; break;
                    case '!tienda': emoji = '🏷️'; break;
                    case '!vender': emoji = '💰'; break;
                    case '!inventario': emoji = '🎒'; break;
                    case '!mejor': emoji = '🏆'; break;
                    case '!profile': case '!p': case '!perfil': emoji = '👤'; break;
                    case '!ver': emoji = '📸'; break;
                    case '!marry': emoji = '💍'; break;
                    case '!bounty': emoji = '💀'; break;
                    case '!minar': emoji = '⛏️'; break;
                    case '!pescar': emoji = '🎣'; break;
                    case '!cazar': emoji = '🏹'; break;
                    case '!duelo': emoji = '⚔️'; break;
                    case '!apostar': case '!slot': case '!ruleta': emoji = '🎰'; break;
                    case '!bj': case '!poker': emoji = '🃏'; break;
                    case '!minas': emoji = '💣'; break;
                    case '!quiz': case '!quizanime': case '!adivina': case '!bandera': emoji = '❓'; break;
                    case '!robar': emoji = '🦹‍♂️'; break;
                    case '!bienvenida': case '!setbienvenida': emoji = '👋'; break;
                    case '!waifus': emoji = '🎀'; break;
                    case '!mascotas': emoji = '🐾'; break;
                    case '!comprar_mascota': emoji = '🐕'; break;
                    case '!alimentar': emoji = '🥩'; break;
                    case '!casar': emoji = '💍'; break;
                    case '!divorciar': emoji = '💔'; break;
                    case '!aceptar': emoji = '✅'; break;
                    case '!duelo_real': emoji = '⚔️'; break;
                    // 🐾 Mascotas v2.0
                    case '!dinosaurios': emoji = '🦖'; break;
                    case '!aves': emoji = '🦅'; break;
                    case '!dragones': emoji = '🐉'; break;
                    case '!acuaticos': emoji = '🌊'; break;
                    case '!salvajes': emoji = '🐾'; break;
                    case '!miticos': emoji = '🌟'; break;
                    case '!comprar_mascota': emoji = '🛍️'; break;
                    case '!parque': emoji = '🌳'; break;
                    case '!principal': emoji = '⭐'; break;
                    case '!lucha': emoji = '⚔️'; break;
                    case '!escudo': emoji = '🛡️'; break;
                    case '!aceptar_lucha': emoji = '✅'; break;
                    case '!rechazar_lucha': emoji = '❌'; break;
                }

                // Omitir reacciones cosméticas bajo ráfaga para no duplicar envíos Signal al grupo
                const colaChatSize = colaSalida.get(chatId)?.cola?.length || 0;
                const reaccionesGrupoActivas = isGroup && groupConf?.reacciones === 1;
                const enviarReaccionCosmetica = reaccionesGrupoActivas && !esChatLento(chatId) && mensajesEnVuelo <= 3 && colaChatSize < 2 && stickerPool.queue.length < 2;

                // Efecto de Grimorio (Solo si no hay ráfaga y es un comando que suele usar economía)
                if (enviarReaccionCosmetica && ['!menu', '!tienda', '!minar', '!perfil', '!p'].includes(start)) {
                    db.obtenerUsuario(sender).then(u => {
                        if (u && u.inventario) {
                            try {
                                const inv = JSON.parse(u.inventario);
                                if (inv.grimorio > 0) sock.sendMessage(chatId, { react: { text: '🔮', key: msg.key } }).catch(() => { });
                            } catch (e) { }
                        }
                    }).catch(() => { });
                }

                if (enviarReaccionCosmetica) {
                    sock.sendMessage(chatId, { react: { text: emoji, key: msg.key } }).catch(() => { });
                }

                // 5. EJECUTAR COMANDO MODULAR
                const args = txt.split(' ').slice(1);

                // Proxy de sock: intercepta sendMessage y relayMessage para pasar por cola
                // y suprimir reacciones en chats/DMs donde estén desactivadas.
                const sockProxy = crearSockProxy(sock, { queueSend: true, permitirReacciones: reaccionesGrupoActivas, comando: start });

                const extras = {
                    start, cmd, txt, args, sender, pushName, isGroup, isAdmin, isGlobalAdmin, esNumeroVinculado,
                    botState, db, delay, FFMPEG_PATH, ADMIN_NUM, antiBanGuard,
                    traducirConCache, convertirAWebp, extraerAudioSticker, prepararAudioParaSticker, downloadMediaMessage,
                    stickerPool,
                    limpiarCachePostSticker,
                    getMediaConn: (force = false) => (sock.refreshMediaConn ? sock.refreshMediaConn(!!force).catch(() => null) : Promise.resolve(null)),
                    quotedMsgId, quotedParticipant, msgType,
                    sockOriginal: sock // Para comandos express que necesitan bypass de cola
                };

                // isHeavy: comandos que usan FFmpeg o descargas pesadas y por tanto deben
                // respetar el limite de procesos concurrentes (esperarSlotHeavy).
                // !s y !sticker ya no usan esta cola: van directo por stickerPool (PC + Render).
                const isHeavy = [
                    '!v', '!trace', '!toimg',
                    '!pat', '!hug', '!kill', '!kiss', '!slap', '!punch', '!cry', '!dance', '!bite', '!highfive',
                    '!fumar', '!cafe', '!puchero', '!sonrojar', '!baka', '!dormir', '!comiendo', '!pensar',
                    '!patear', '!celebrar', '!aburrido', '!risa', '!smug', '!stare',
                    '!waifus'
                ].includes(start);
                if (isHeavy) {
                    const gotSlot = await esperarSlotHeavy();
                    if (!gotSlot) {
                        return enviarConCola(sock, chatId, { text: 'Hay muchas tareas en espera. Intenta en unos segundos.' }, { quoted: msg });
                    }
                }

                try {
                    const cmdStartTime = Date.now();
                    const mExecuted = await handler.handleCommand(start, sockProxy, chatId, msg, args, extras);
                    const cmdDuration = Date.now() - cmdStartTime;
                    registrarLatencia(start, cmdDuration);
                    // Log comandos lentos (>15s; incluye composing 1.5-6.8s + cola)
                    if (cmdDuration > 15000) {
                        console.log(`[SLOW CMD] ${start}: ${cmdDuration}ms - posible bottleneck`);
                    }
                    if (mExecuted) return;
                } catch (e) {
                    console.error(`Error en handler ${start}:`, e.message);
                    recordInboxError(start, e.message);
                } finally {
                    // SIEMPRE liberar el slot, sin importar si hubo error o no
                    if (isHeavy) liberarSlotHeavy();
                }
            } else if (!isGroup || isAdmin || isGlobalAdmin || (botState.groupCache.get(chatId) || {}).active) {
                // El mensaje empieza con "!" pero ese comando no existe. Antes el
                // bot se quedaba en silencio y el usuario no sabía si lo habían
                // ignorado. Se avisa una vez cada 15s por usuario, y solo en
                // grupos donde el bot está activado (para no meter ruido).
                if (verificarCooldown(sender, 'cmd-desconocido', 15000) === 0) {
                    let sug = '';
                    try {
                        if (rust && typeof rust.fuzzyIndexCreate === 'function' && typeof rust.fuzzyIndexQuery === 'function') {
                            if (!globalThis.__fuzzyCmdLista) {
                                globalThis.__fuzzyCmdLista = [...comandosValidosSet];
                                globalThis.__fuzzyCmdIdx = rust.fuzzyIndexCreate(globalThis.__fuzzyCmdLista);
                            }
                            const hits = rust.fuzzyIndexQuery(globalThis.__fuzzyCmdIdx, start, 1);
                            const sugCmd = Array.isArray(hits) && hits.length > 0 ? globalThis.__fuzzyCmdLista[hits[0].index] : '';
                            if (sugCmd) {
                                sug = `\n¿Quisiste decir *${sugCmd}*?`;
                            }
                        }
                    } catch (_) { }
                    enviarConCola(sock, chatId, {
                        text: `No conozco el comando ${start}.${sug}\nEscribe !menu para ver la lista.`
                    }, { quoted: msg }).catch(() => { });
                }
            }
        }

    } catch (e) {
        console.error('❌ Error fatal en procesarMensaje:', e.message);
    }
}

// ============================================================
//                     ¡ARRANCAR! 🚀
// ============================================================
console.log('😺 Iniciando Diky Bot V3...');
startBot();

// --- CIERRE LIMPIO (FLUSH DB) ---
// Un solo par de handlers: antes había dos registrados y el primero en
// ejecutarse cortaba al segundo, así que el flush del batch podía quedar a
// medias. Ahora se hace todo acá, en orden y con try/catch.
let cerrando = false;
async function apagar(motivo) {
    if (cerrando) return;
    cerrando = true;
    console.log(`🛑 [Shutdown] Guardando datos... (${motivo})`);
    try { stickerPool.close(); } catch (e) { }
    // Avisar ya que esta instancia se apaga: su latido desaparece al instante
    // y el reinicio (deploy) de otro servicio no espera un latido de un
    // proceso que ya murió.
    try { await Promise.race([db.apagarInstancia(botState.instanceId).catch(() => { }), new Promise(r => setTimeout(r, 2000))]); } catch (e) { }
    // Tope de seguridad: si Turso no responde, el proceso igual termina
    // (antes un flush colgado dejaba el deploy viejo "vivo" hasta el SIGKILL).
    const tope = new Promise(r => setTimeout(r, 8000));
    try { if (tursoAuthFlush) await Promise.race([tursoAuthFlush(), tope]); } catch (e) { }
    try { await Promise.race([flushStatsBatch(), tope]); } catch (e) { console.error('❌ [Shutdown] flush stats:', e.message); }
    try { require('./utils/localCache').localCache.flush(); } catch (e) { }
    try { if (db.flushPendingUpdates) await Promise.race([db.flushPendingUpdates(), tope]); } catch (e) { }
    process.exit(0);
}
process.on('SIGINT', () => apagar('SIGINT'));
process.on('SIGTERM', () => apagar('SIGTERM'));

// --- MANEJO DE ERRORES GLOBALES (Para evitar crashes silenciosos en Render) ---
process.on('uncaughtException', (err) => {
    console.error('❌ [FATAL ERROR] Uncaught Exception:', err.message);
});
process.on('unhandledRejection', (reason) => {
    console.error('❌ [FATAL ERROR] Unhandled Rejection:', reason?.message || reason);
});

// HF Re-trigger build log
