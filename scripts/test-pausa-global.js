'use strict';
const assert = require('assert');
const { crearPausaGlobal } = require('../utils/pausaGlobal');

function reloj() {
    let t = 0;
    const sleeps = [];
    return {
        now: () => t,
        sleep: async (ms) => { sleeps.push(ms); t += ms; },
        avanzar: (ms) => { t += ms; },
        sleeps
    };
}

async function main() {
    let ok = 0;
    const probar = async (nombre, fn) => {
        try { await fn(); ok++; console.log('  ok  ' + nombre); }
        catch (e) { console.error('  FAIL ' + nombre + '\n       ' + e.message); process.exitCode = 1; }
    };

    await probar('sin 429 no hay pausa', async () => {
        const c = reloj();
        const p = crearPausaGlobal({ now: c.now, sleep: c.sleep });
        assert.strictEqual(p.msRestantes(), 0);
        await p.esperar();
        assert.deepStrictEqual(c.sleeps, []);
    });

    await probar('primer 429 = 60s y esperar duerme hasta el final', async () => {
        const c = reloj();
        const p = crearPausaGlobal({ now: c.now, sleep: c.sleep });
        assert.strictEqual(p.activar(), 60000);
        assert.strictEqual(p.msRestantes(), 60000);
        await p.esperar();
        assert.strictEqual(p.msRestantes(), 0);
        assert.ok(c.sleeps.length >= 1);
        assert.strictEqual(c.sleeps.reduce((a, b) => a + b, 0), 60000);
    });

    await probar('429 seguidos duplican: 60, 120, 240, 300, 300', async () => {
        const c = reloj();
        const p = crearPausaGlobal({ now: c.now, sleep: c.sleep });
        assert.deepStrictEqual([p.activar(), p.activar(), p.activar(), p.activar(), p.activar()], [60000, 120000, 240000, 300000, 300000]);
    });

    await probar('reset tras 10 min sin 429', async () => {
        const c = reloj();
        const p = crearPausaGlobal({ now: c.now, sleep: c.sleep });
        p.activar();
        p.activar();
        c.avanzar(600001);
        assert.strictEqual(p.activar(), 60000);
    });

    await probar('un 429 durante la pausa extiende, no la acorta', async () => {
        const c = reloj();
        const p = crearPausaGlobal({ now: c.now, sleep: c.sleep });
        p.activar();
        c.avanzar(30000);
        p.activar();
        assert.strictEqual(p.msRestantes(), 120000);
    });

    await probar('index.js usa la pausa global en la cola y en el 429', async () => {
        const fs = require('fs');
        const path = require('path');
        const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
        assert.ok(src.includes("require('./utils/pausaGlobal')"), 'debe importar el helper');
        const inicio = src.indexOf('async function procesarColaSalida');
        const fin = src.indexOf('\n// Helper: esperar turno', inicio);
        const cola = src.slice(inicio, fin > 0 ? fin : inicio + 5000);
        assert.ok(cola.includes('pausaGlobal.esperar()'), 'la cola debe esperar la pausa global');
        const rama429 = cola.slice(cola.indexOf('rate-overlimit'));
        assert.ok(rama429.includes('pausaGlobal.activar()'), 'el 429 debe activar la pausa global');
    });

    console.log('\n' + ok + '/6 tests de pausa global OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
