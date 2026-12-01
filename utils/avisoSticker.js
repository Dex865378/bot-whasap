'use strict';

function segundos(n) {
    const v = Math.ceil(Number(n));
    return Number.isFinite(v) && v > 0 ? v : 1;
}

function comandoLimpio(comando) {
    const c = String(comando || '!s').trim();
    return /^![a-z0-9_-]+$/i.test(c) ? c : '!s';
}

function textoAvisoSticker({ comando, segundos: s } = {}) {
    return `Espera ${segundos(s)}s para volver a usar ${comandoLimpio(comando)}.`;
}

function textoAvisoGrupo({ segundos: s } = {}) {
    return `Límite de stickers por minuto. Espera ${segundos(s)}s.`;
}

async function enviarAvisoInmediato(sock, chatId, msg, texto, { pausaGlobal, antiBanGuard, timeoutMs = 5000 } = {}) {
    if (!sock?.sendMessage || !texto) return false;
    try {
        if (pausaGlobal?.msRestantes?.() > 0) return false;
        if (antiBanGuard?.puedeEnviarAvisoRapido?.() === false) return false;
    } catch (_) { }
    let timer;
    try {
        await Promise.race([
            sock.sendMessage(chatId, { text: texto }, { quoted: msg }),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('aviso timeout')), timeoutMs);
            })
        ]);
        try { antiBanGuard?.registrarEnvio?.(); } catch (_) { }
        return true;
    } catch (_) {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { textoAvisoSticker, textoAvisoGrupo, enviarAvisoInmediato };
