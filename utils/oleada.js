'use strict';

// Oleadas de entradas/salidas: si a un grupo le entran 15 personas de golpe no
// hay que mandar 15 stickers (spam). Se acumulan los avisos unos segundos y
// recién ahí se decide: hasta `umbral` personas -> un sticker por persona; más
// de `umbral` -> un solo sticker para toda la oleada.
//
// Módulo puro: el reloj y los timers se inyectan para poder testearlo sin
// WhatsApp y sin esperas reales.

const UMBRAL_OLEADA = 5;
const ESPERA_OLEADA_MS = 2500;
const ESPERA_MAXIMA_MS = 8000;

function stickersDeOleada(cantidad, umbral = UMBRAL_OLEADA) {
    const n = Math.max(0, Math.floor(Number(cantidad) || 0));
    if (n === 0) return 0;
    return n > umbral ? 1 : n;
}

function crearAcumuladorOleadas({
    umbral = UMBRAL_OLEADA,
    esperaMs = ESPERA_OLEADA_MS,
    esperaMaximaMs = ESPERA_MAXIMA_MS,
    ahora = Date.now,
    programar = setTimeout,
    cancelar = clearTimeout
} = {}) {
    const grupos = new Map(); // groupId -> { jids, inicio, timer, alCerrar }

    function cerrar(groupId) {
        const estado = grupos.get(groupId);
        if (!estado) return { cantidad: 0, jids: [] };
        grupos.delete(groupId);
        if (estado.timer) cancelar(estado.timer);
        const cantidad = stickersDeOleada(estado.jids.length, umbral);
        try {
            if (typeof estado.alCerrar === 'function') estado.alCerrar(cantidad, estado.jids);
        } catch (_) {
            // Una oleada nunca puede tumbar el flujo del bot.
        }
        return { cantidad, jids: estado.jids };
    }

    function programarCierre(groupId, estado) {
        if (estado.timer) cancelar(estado.timer);
        // Se espera a que deje de llegar gente, pero nunca más que
        // esperaMaximaMs desde la primera entrada: si el grupo sigue sumando
        // no se posterga para siempre.
        const restante = Math.max(0, Math.min(esperaMs, estado.inicio + esperaMaximaMs - ahora()));
        estado.timer = programar(() => cerrar(groupId), restante);
    }

    return {
        agregar(groupId, jid, alCerrar) {
            if (!groupId) return;
            let estado = grupos.get(groupId);
            if (!estado) {
                estado = { jids: [], inicio: ahora(), timer: null, alCerrar: null };
                grupos.set(groupId, estado);
            }
            if (jid && !estado.jids.includes(jid)) estado.jids.push(jid);
            if (typeof alCerrar === 'function') estado.alCerrar = alCerrar;
            programarCierre(groupId, estado);
        },
        cerrar,
        cerrarTodos() { for (const id of [...grupos.keys()]) cerrar(id); },
        pendientes() { return grupos.size; }
    };
}

module.exports = {
    stickersDeOleada,
    crearAcumuladorOleadas,
    UMBRAL_OLEADA,
    ESPERA_OLEADA_MS,
    ESPERA_MAXIMA_MS
};
