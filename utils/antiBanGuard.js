/**
 * 🛡️ ESCUDO ANTI-BAN RÁPIDO (PC Residencial + Presupuesto Global + Warm-up)
 *
 * Objetivo: respuestas ágiles (~1-2s en uso normal) eliminando ráfagas no
 * controladas, DMs fríos a desconocidos y bucles de reconexión tras 403/405.
 */
'use strict';

const fs = require('fs');

const MS_MIN = 60 * 1000;
const MS_HORA = 60 * 60 * 1000;
const MS_DIA = 24 * MS_HORA;

function leerEntero(valor, defecto, minimo = 1) {
    const n = parseInt(valor, 10);
    if (!Number.isFinite(n)) return defecto;
    return Math.max(minimo, n);
}

function parsearInicioWarmup(raw) {
    if (!raw) return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    const s = String(raw).trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const ts = Date.parse(`${s}T00:00:00Z`);
        return Number.isFinite(ts) ? ts : null;
    }
    const ts = Date.parse(s);
    return Number.isFinite(ts) ? ts : null;
}

function calcularPerfilWarmup({ warmupStartDate, now = Date.now(), env = process.env } = {}) {
    const maxMinNormal = leerEntero(env?.ACCOUNT_MAX_MSG_PER_MIN, 24, 4);
    const maxHoraNormal = leerEntero(env?.ACCOUNT_MAX_MSG_PER_HOUR, 450, 20);
    const queueBaseNormal = leerEntero(env?.PERF_QUEUE_MIN_MS, 1000, 500);
    const maxKickNormal = leerEntero(env?.KICK_MAX_PER_CMD, 15, 1);

    const inicio = parsearInicioWarmup(warmupStartDate !== undefined ? warmupStartDate : env?.WARMUP_START_DATE);
    if (inicio !== null) {
        const diasTranscurridos = Math.max(1, Math.floor(Math.max(0, now - inicio) / MS_DIA) + 1);
        if (diasTranscurridos <= 3) {
            return {
                fase: 'warmup_inicio',
                dia: diasTranscurridos,
                maxPorMin: Math.min(maxMinNormal, 10),
                maxPorHora: Math.min(maxHoraNormal, 120),
                queueBaseMs: Math.max(queueBaseNormal, 1800),
                maxKick: Math.min(maxKickNormal, 5)
            };
        }
        if (diasTranscurridos <= 7) {
            return {
                fase: 'warmup_medio',
                dia: diasTranscurridos,
                maxPorMin: Math.min(maxMinNormal, 18),
                maxPorHora: Math.min(maxHoraNormal, 260),
                queueBaseMs: Math.max(queueBaseNormal, 1300),
                maxKick: Math.min(maxKickNormal, 10)
            };
        }
        return {
            fase: 'normal',
            dia: diasTranscurridos,
            maxPorMin: maxMinNormal,
            maxPorHora: maxHoraNormal,
            queueBaseMs: queueBaseNormal,
            maxKick: maxKickNormal
        };
    }

    return {
        fase: 'normal',
        dia: null,
        maxPorMin: maxMinNormal,
        maxPorHora: maxHoraNormal,
        queueBaseMs: queueBaseNormal,
        maxKick: maxKickNormal
    };
}

function calcularTypingMs(texto, { rnd = Math.random, lento = false } = {}) {
    const len = typeof texto === 'string' ? texto.length : 0;
    const base = Math.min(Math.max(len * 10, 450), 1600);
    const jitter = Math.floor(rnd() * 350);
    const total = base + jitter;
    return lento ? Math.min(3000, Math.round(total * 1.5)) : total;
}

function permitirMensajePrivado({
    isGroup = false,
    esNumeroVinculado = false,
    esComandoPrivado = false,
    privadoActivo = false
} = {}) {
    if (isGroup) return true;
    // El comando especial !privado solo lo puede ejecutar el número vinculado del bot.
    if (esComandoPrivado) return !!esNumeroVinculado;
    return !!privadoActivo;
}

function crearPresupuestoCuenta(opts = {}) {
    const now = typeof opts.now === 'function' ? opts.now : Date.now;
    const sleep = typeof opts.sleep === 'function'
        ? opts.sleep
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const env = opts.env || process.env;
    const fixedMin = Number(opts.maxPorMin) > 0 ? Number(opts.maxPorMin) : null;
    const fixedHora = Number(opts.maxPorHora) > 0 ? Number(opts.maxPorHora) : null;

    // Buffer circular con índice head (evita splice O(N) y cruces N-API repetidos por timestamp)
    const envios = [];
    let head = 0;
    const despedidasSuprimidas = new Map(); // groupId -> untilTs
    const stats = {
        frenosSuaves: 0,
        frenosDuros: 0,
        dmsBloqueados: 0
    };

    function podar(t) {
        const limiteHora = t - MS_HORA;
        while (head < envios.length && envios[head] <= limiteHora) head++;
        if (head > 512 && head * 2 >= envios.length) {
            envios.splice(0, head);
            head = 0;
        }
    }

    function contarUltimoMinuto(t) {
        const limiteMin = t - MS_MIN;
        let count = 0;
        for (let i = envios.length - 1; i >= head; i--) {
            if (envios[i] > limiteMin) count++;
            else break;
        }
        return count;
    }

    function getPerfil() {
        const p = calcularPerfilWarmup({
            warmupStartDate: opts.warmupStartDate,
            now: now(),
            env
        });
        return {
            ...p,
            maxPorMin: fixedMin ?? p.maxPorMin,
            maxPorHora: fixedHora ?? p.maxPorHora
        };
    }

    async function esperarTurno() {
        for (let intentos = 0; intentos < 4; intentos++) {
            const t = now();
            podar(t);
            const perfil = getPerfil();
            const enMin = contarUltimoMinuto(t);
            const enHora = envios.length - head;

            if (enMin >= perfil.maxPorMin) {
                const idxViejoMin = envios.length - perfil.maxPorMin;
                const espera = Math.min(65000, Math.max(1000, (envios[idxViejoMin] + MS_MIN) - t + 150));
                stats.frenosDuros++;
                await sleep(espera);
                continue;
            }
            if (enHora >= perfil.maxPorHora) {
                const espera = Math.min(65000, Math.max(2000, (envios[head] + MS_HORA) - t + 250));
                stats.frenosDuros++;
                await sleep(espera);
                continue;
            }
            if (enMin >= Math.ceil(perfil.maxPorMin * 0.7)) {
                const ratio = enMin / perfil.maxPorMin;
                const microFreno = Math.round(400 + (ratio - 0.7) * 2600);
                stats.frenosSuaves++;
                await sleep(Math.min(1400, Math.max(350, microFreno)));
            }
            return;
        }
    }

    function registrarEnvio() {
        const t = now();
        podar(t);
        envios.push(t);
    }

    function puedeEnviarAvisoRapido() {
        const t = now();
        podar(t);
        const perfil = getPerfil();
        const enMin = contarUltimoMinuto(t);
        return enMin < Math.max(1, Math.floor(perfil.maxPorMin * 0.8)) && (envios.length - head) < perfil.maxPorHora;
    }

    function suprimirDespedidas(groupId, duracionMs = 45000) {
        if (!groupId) return;
        const hasta = now() + Math.max(1000, Number(duracionMs) || 45000);
        const previo = despedidasSuprimidas.get(groupId) || 0;
        despedidasSuprimidas.set(groupId, Math.max(previo, hasta));
    }

    function despedidaSuprimida(groupId) {
        if (!groupId) return false;
        const hasta = despedidasSuprimidas.get(groupId) || 0;
        if (hasta > now()) return true;
        if (hasta) despedidasSuprimidas.delete(groupId);
        return false;
    }

    function registrarDmBloqueado() {
        stats.dmsBloqueados++;
    }

    function getStats() {
        const t = now();
        podar(t);
        const perfil = getPerfil();
        return {
            faseWarmup: perfil.fase,
            diaWarmup: perfil.dia,
            msgsUltimoMin: contarUltimoMinuto(t),
            maxPorMin: perfil.maxPorMin,
            msgsUltimaHora: envios.length - head,
            maxPorHora: perfil.maxPorHora,
            maxKick: perfil.maxKick,
            queueBaseMs: perfil.queueBaseMs,
            ...stats
        };
    }

    return {
        getPerfil,
        esperarTurno,
        registrarEnvio,
        puedeEnviarAvisoRapido,
        suprimirDespedidas,
        despedidaSuprimida,
        registrarDmBloqueado,
        getStats
    };
}

function escribirPausaAuth(filePath, info = {}) {
    if (!filePath) return false;
    try {
        const payload = {
            pausedAt: new Date().toISOString(),
            code: info.code ?? null,
            reason: info.reason || 'auth_stop',
            status: info.status || ''
        };
        fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
        return true;
    } catch (_) {
        return false;
    }
}

function leerPausaAuth(filePath) {
    if (!filePath) return null;
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function limpiarPausaAuth(filePath) {
    if (!filePath) return false;
    try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        return true;
    } catch (_) {
        return false;
    }
}

module.exports = {
    calcularPerfilWarmup,
    calcularTypingMs,
    crearPresupuestoCuenta,
    permitirMensajePrivado,
    escribirPausaAuth,
    leerPausaAuth,
    limpiarPausaAuth
};
