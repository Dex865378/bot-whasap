'use strict';

// Pausa global compartida para rate-limits (429). No depende de Baileys ni de
// timers reales: el test inyecta now/sleep y puede avanzar el reloj.
function crearPausaGlobal(opts = {}) {
    const baseMs = Number(opts.baseMs) > 0 ? Number(opts.baseMs) : 60000;
    const maxMs = Number(opts.maxMs) > 0 ? Number(opts.maxMs) : 300000;
    const resetMs = Number(opts.resetMs) > 0 ? Number(opts.resetMs) : 600000;
    const now = typeof opts.now === 'function' ? opts.now : Date.now;
    const sleep = typeof opts.sleep === 'function'
        ? opts.sleep
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    let hasta = 0;
    let actual = 0;
    let ultimo = null;

    function msRestantes() {
        return Math.max(0, hasta - now());
    }

    function activar() {
        const t = now();
        // Si pasó mucho tiempo sin 429, el próximo vuelve a empezar en baseMs.
        if (ultimo !== null && t - ultimo > resetMs) actual = 0;
        ultimo = t;
        actual = actual > 0 ? Math.min(maxMs, actual * 2) : baseMs;
        hasta = Math.max(hasta, t + actual);
        return actual;
    }

    async function esperar() {
        for (;;) {
            const falta = hasta - now();
            if (falta <= 0) return;
            await sleep(falta);
        }
    }

    return { activar, esperar, msRestantes };
}

module.exports = { crearPausaGlobal };
