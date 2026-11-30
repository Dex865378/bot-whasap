'use strict';

// Stickers de bienvenida/despedida. Respeta el interruptor por grupo
// (db.stickerActivo) y nunca lanza: el saludo ya se mandó, un sticker que
// falla no puede romper el evento de WhatsApp ni el resto del bot.

async function enviarStickersSiActivo({
    sock,
    db,
    groupId,
    clave,           // 'bienvenida' | 'despedida'
    sticker,
    cantidad = 1,
    etiqueta = clave,
    log = console
} = {}) {
    if (!sticker || !sock || !groupId) return 0;
    const n = Math.max(0, Math.floor(Number(cantidad) || 0));
    if (n === 0) return 0;

    // La bienvenida nace ACTIVA (es el comportamiento de siempre); la despedida
    // nace APAGADA porque antes no mandaba sticker y nadie lo pidió.
    let activo = clave !== 'despedida';
    try {
        if (db && typeof db.stickerActivo === 'function') activo = await db.stickerActivo(clave, groupId, activo);
    } catch (_) {
        // ante la duda, mantener el default de cada clave
    }
    if (!activo) {
        if (log && typeof log.log === 'function') {
            log.log(`[STICKER] ${etiqueta} desactivado en ${String(groupId).slice(-10)} (usa !${clave} sticker on)`);
        }
        return 0;
    }

    let enviados = 0;
    for (let i = 0; i < n; i++) {
        try {
            await sock.sendMessage(groupId, { sticker });
            enviados++;
        } catch (e) {
            if (log && typeof log.error === 'function') log.error(`❌ Error sticker ${etiqueta}:`, e.message);
        }
    }
    return enviados;
}

module.exports = { enviarStickersSiActivo };
