/**
 * 🧪 Tests de bienvenida/despedida: oleadas de stickers e interruptores.
 * Uso: node scripts/test-bienvenida.js
 */
'use strict';
const assert = require('assert');
const { stickersDeOleada, crearAcumuladorOleadas } = require('../utils/oleada');
const { enviarStickersSiActivo } = require('../utils/stickersBienvenida');
const settings = require('../commands/settings');
const portadas = require('../commands/portadas');
const { PORTADAS_VALIDAS, STICKERS_VALIDOS } = require('../database');
const {
    letrasElegantes,
    saludoPorHora,
    construirBienvenida,
    construirDespedida
} = require('../utils/bienvenidaMensajes');

let pasadas = 0;
function ok(nombre, fn) {
    fn();
    pasadas++;
    console.log(`✅ ${nombre}`);
}

async function okAsync(nombre, fn) {
    await fn();
    pasadas++;
    console.log(`✅ ${nombre}`);
}

function mockSock() {
    const enviados = [];
    return {
        enviados,
        sock: {
            sendMessage: async (jid, content) => {
                enviados.push({ jid, content });
                return { key: { id: `M${enviados.length}` } };
            }
        }
    };
}

function textoDe(e) { return e?.content?.caption || e?.content?.text || ''; }

// --- 1. Cálculo puro de stickers por oleada ---
ok('1 persona → 1 sticker', () => assert.strictEqual(stickersDeOleada(1), 1));
ok('5 personas → 5 stickers (normal)', () => assert.strictEqual(stickersDeOleada(5), 5));
ok('6 personas → 1 solo sticker', () => assert.strictEqual(stickersDeOleada(6), 1));
ok('20 personas → 1 solo sticker', () => assert.strictEqual(stickersDeOleada(20), 1));
ok('0 personas → 0 stickers', () => assert.strictEqual(stickersDeOleada(0), 0));
ok('umbral configurable', () => assert.strictEqual(stickersDeOleada(3, 2), 1));

ok('la DB acepta la clave sticker_despedida', () => assert.ok(PORTADAS_VALIDAS.includes('sticker_despedida')));
ok('las claves del interruptor son bienvenida y despedida', () => assert.deepStrictEqual(STICKERS_VALIDOS, ['bienvenida', 'despedida']));

// --- 1b. Mensajes dinámicos de bienvenida/despedida ---
ok('letras elegantes para el nombre del grupo', () => {
    assert.strictEqual(letrasElegantes('Team Anime 3'), '𝑻𝒆𝒂𝒎 𝑨𝒏𝒊𝒎𝒆 𝟑');
});

ok('letras elegantes respeta acentos y emojis', () => {
    const salida = letrasElegantes('Ñandú ✨');
    assert.ok(salida.includes('Ñ'));
    assert.ok(salida.includes('ú'));
    assert.ok(salida.includes('✨'));
});

ok('saludo según la hora', () => {
    assert.strictEqual(saludoPorHora(3), 'Buena madrugada');
    assert.strictEqual(saludoPorHora(9), 'Buenos días');
    assert.strictEqual(saludoPorHora(15), 'Buenas tardes');
    assert.strictEqual(saludoPorHora(21), 'Buenas noches');
});

const MEDIODIA = new Date(2026, 0, 1, 10, 0, 0).getTime();

ok('bienvenida dinámica con grupo, mención y frase', () => {
    const texto = construirBienvenida({ nombre: '5491122334455', grupo: 'Diky Fans', ahora: MEDIODIA, rnd: () => 0 });
    assert.ok(texto.includes('Buenos días'), texto);
    assert.ok(texto.includes('Llegó a'), texto);
    assert.ok(texto.includes('𝑫𝒊𝒌𝒚 𝑭𝒂𝒏𝒔'), texto);
    assert.ok(texto.includes('» @5491122334455'), texto);
    assert.ok(texto.includes('¡Pásala genial'), texto);
    assert.ok(texto.includes('*!menu*'), texto);
});

ok('bienvenida sin nombre de grupo no rompe', () => {
    const texto = construirBienvenida({ nombre: '123', rnd: () => 0 });
    assert.ok(texto.includes('Llegó alguien nuevo'), texto);
    assert.ok(!texto.includes('undefined'), texto);
});

ok('bienvenida con mensaje propio respeta el texto', () => {
    const texto = construirBienvenida({ nombre: '123', grupo: 'G', custom: 'Lean las reglas, gracias.', rnd: () => 0 });
    assert.ok(texto.includes('Lean las reglas, gracias.'), texto);
    assert.ok(!texto.includes('¡Pásala genial'), texto);
});

ok('si el mensaje propio ya tiene !menu no lo repite', () => {
    const texto = construirBienvenida({ nombre: '123', grupo: 'G', custom: 'Usá !menu para todo.', rnd: () => 0 });
    assert.strictEqual((texto.match(/!menu/gi) || []).length, 1, texto);
});

ok('despedida dinámica tipo Team Anime', () => {
    const texto = construirDespedida({ nombre: '5491122334455', grupo: 'Diky Fans', rnd: () => 0 });
    assert.ok(texto.includes('¡*Adiós*!'), texto);
    assert.ok(texto.includes('Se va de'), texto);
    assert.ok(texto.includes('𝑫𝒊𝒌𝒚 𝑭𝒂𝒏𝒔'), texto);
    assert.ok(texto.includes('» @5491122334455'), texto);
    assert.ok(texto.includes('¡Esperamos que vuelvas pronto!'), texto);
    assert.ok(texto.includes('aquí te esperamos'), texto);
});

ok('la frase cambia según el azar', () => {
    const a = construirDespedida({ nombre: '1', grupo: 'G', rnd: () => 0 });
    const b = construirDespedida({ nombre: '1', grupo: 'G', rnd: () => 0.99 });
    assert.notStrictEqual(a, b);
});

// --- 2. Acumulador con timers falsos ---
function armarAcumulador() {
    const tareas = [];
    let reloj = 1000;
    const acc = crearAcumuladorOleadas({
        ahora: () => reloj,
        programar: (fn, ms) => { tareas.push({ fn, ms }); return tareas.length; },
        cancelar: () => {}
    });
    return { acc, tareas, avanzar: (ms) => { reloj += ms; } };
}

ok('oleada de 7: mensajes a todos, 1 sticker', () => {
    const { acc, tareas } = armarAcumulador();
    const vistos = [];
    for (let i = 0; i < 7; i++) acc.agregar('g@g.us', `u${i}@s.whatsapp.net`, (n, jids) => vistos.push({ n, jids: jids.length }));
    tareas[tareas.length - 1].fn();
    assert.deepStrictEqual(vistos, [{ n: 1, jids: 7 }]);
    assert.strictEqual(acc.pendientes(), 0);
});

ok('oleada de 3: un sticker por persona', () => {
    const { acc, tareas } = armarAcumulador();
    const vistos = [];
    for (let i = 0; i < 3; i++) acc.agregar('g2@g.us', `x${i}@s.whatsapp.net`, (n, jids) => vistos.push({ n, jids: jids.length }));
    tareas[tareas.length - 1].fn();
    assert.deepStrictEqual(vistos, [{ n: 3, jids: 3 }]);
});

ok('el mismo jid no se cuenta dos veces', () => {
    const { acc, tareas } = armarAcumulador();
    const vistos = [];
    for (let i = 0; i < 3; i++) acc.agregar('g3@g.us', 'mismo@s.whatsapp.net', (n) => vistos.push(n));
    tareas[tareas.length - 1].fn();
    assert.deepStrictEqual(vistos, [1]);
});

ok('dos grupos se cierran por separado', () => {
    const { acc, tareas } = armarAcumulador();
    const vistos = [];
    acc.agregar('a@g.us', 'u1@s.whatsapp.net', (n) => vistos.push(['a', n]));
    acc.agregar('b@g.us', 'u2@s.whatsapp.net', (n) => vistos.push(['b', n]));
    tareas[0].fn();
    tareas[1].fn();
    assert.deepStrictEqual(vistos, [['a', 1], ['b', 1]]);
});

// --- 3. Envío del sticker respetando el interruptor ---
async function testStickerSender() {
    const log = { log() {}, error() {} };
    const mkSock = () => { const enviados = []; return { enviados, sock: { sendMessage: async (jid, c) => { enviados.push(c); } } }; };

    await okAsync('sticker apagado: no manda nada', async () => {
        const { sock, enviados } = mkSock();
        const n = await enviarStickersSiActivo({ sock, db: { stickerActivo: async () => false }, groupId: 'g@g.us', clave: 'bienvenida', sticker: Buffer.from('X'), cantidad: 3, log });
        assert.strictEqual(n, 0);
        assert.strictEqual(enviados.length, 0);
    });

    await okAsync('sin sticker configurado: no manda nada', async () => {
        const { sock, enviados } = mkSock();
        const n = await enviarStickersSiActivo({ sock, db: { stickerActivo: async () => true }, groupId: 'g@g.us', clave: 'despedida', sticker: null, cantidad: 2, log });
        assert.strictEqual(n, 0);
        assert.strictEqual(enviados.length, 0);
    });

    await okAsync('la despedida nace APAGADA si no hay fila', async () => {
        const { sock, enviados } = mkSock();
        let defectoVisto = null;
        const db = { stickerActivo: async (clave, chat, defecto) => { defectoVisto = defecto; return defecto; } };
        const n = await enviarStickersSiActivo({ sock, db, groupId: 'g@g.us', clave: 'despedida', sticker: Buffer.from('X'), cantidad: 1, log });
        assert.strictEqual(n, 0);
        assert.strictEqual(enviados.length, 0);
        assert.strictEqual(defectoVisto, false);
    });

    await okAsync('la bienvenida nace ACTIVA si no hay fila', async () => {
        const { sock, enviados } = mkSock();
        let defectoVisto = null;
        const db = { stickerActivo: async (clave, chat, defecto) => { defectoVisto = defecto; return defecto; } };
        const n = await enviarStickersSiActivo({ sock, db, groupId: 'g@g.us', clave: 'bienvenida', sticker: Buffer.from('X'), cantidad: 1, log });
        assert.strictEqual(n, 1);
        assert.strictEqual(enviados.length, 1);
        assert.strictEqual(defectoVisto, true);
    });

    await okAsync('encendido: manda la cantidad pedida', async () => {
        const { sock, enviados } = mkSock();
        const n = await enviarStickersSiActivo({ sock, db: { stickerActivo: async () => true }, groupId: 'g@g.us', clave: 'bienvenida', sticker: Buffer.from('X'), cantidad: 3, log });
        assert.strictEqual(n, 3);
        assert.strictEqual(enviados.length, 3);
    });

    await okAsync('un fallo de red no corta el resto', async () => {
        let i = 0;
        const sock = { sendMessage: async () => { i++; if (i === 2) throw new Error('boom'); } };
        const n = await enviarStickersSiActivo({ sock, db: { stickerActivo: async () => true }, groupId: 'g@g.us', clave: 'despedida', sticker: Buffer.from('X'), cantidad: 3, log });
        assert.strictEqual(n, 2);
        assert.strictEqual(i, 3);
    });
}

// --- 4. Comandos ---
function dbComandos() {
    const calls = [];
    return {
        calls,
        tieneBienvenida: async () => ({ activa: true, mensaje: 'Hola {usuario}' }),
        tieneDespedida: async () => ({ activa: true, mensaje: 'Adiós {usuario}' }),
        stickerActivo: async () => true,
        setStickerActivo: async (clave, chatId, activo) => { calls.push({ clave, chatId, activo }); return { ok: true }; },
        getPortada: async () => null,
        setPortada: async (clave) => { calls.push({ clave }); return { ok: true }; }
    };
}

function extrasComando(db, start, over = {}) {
    return {
        start,
        isGroup: true,
        isAdmin: true,
        isGlobalAdmin: false,
        sender: 'admin@s.whatsapp.net',
        db,
        botState: { groupCache: new Map() },
        downloadMediaMessage: async () => Buffer.from('STICKER'),
        ...over
    };
}

async function testComandos() {
    await okAsync('!bienvenida sticker off guarda el apagado', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['sticker', 'off'], extrasComando(db, '!bienvenida'));
        assert.deepStrictEqual(db.calls, [{ clave: 'bienvenida', chatId: 'g@g.us', activo: false }]);
        assert.match(textoDe(enviados[0]), /DESACTIVADO/);
    });

    await okAsync('!despedida sticker on guarda el encendido', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['sticker', 'on'], extrasComando(db, '!despedida'));
        assert.deepStrictEqual(db.calls, [{ clave: 'despedida', chatId: 'g@g.us', activo: true }]);
        assert.match(textoDe(enviados[0]), /ACTIVADO/);
    });

    await okAsync('sticker sin on/off muestra el uso', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['sticker', 'quizas'], extrasComando(db, '!bienvenida'));
        assert.strictEqual(db.calls.length, 0);
        assert.match(textoDe(enviados[0]), /!bienvenida sticker on\/off/);
    });

    await okAsync('!bienvenida ver muestra el estado del sticker', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['ver'], extrasComando(db, '!bienvenida'));
        assert.match(textoDe(enviados[0]), /Sticker: \*ACTIVO\*/);
    });

    await okAsync('!bienvenida test muestra el estilo dinámico', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['test'], extrasComando(db, '!bienvenida'));
        const texto = textoDe(enviados[0]);
        assert.match(texto, /Prueba de bienvenida/);
        assert.match(texto, /Llegó a/);
        assert.match(texto, /» @admin/);
    });

    await okAsync('!despedida test muestra el estilo dinámico', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['test'], extrasComando(db, '!despedida'));
        const texto = textoDe(enviados[0]);
        assert.match(texto, /Prueba de despedida/);
        assert.match(texto, /Se va de|Se va alguien/);
        assert.match(texto, /» @admin/);
    });

    await okAsync('!setsticker despedida guarda sticker_despedida y lo activa', async () => {
        const db = dbComandos();
        const { sock, enviados } = mockSock();
        const msg = { key: {}, message: { stickerMessage: { mimetype: 'image/webp' } } };
        await portadas.execute(sock, 'g@g.us', msg, ['despedida'], extrasComando(db, '!setsticker'));
        assert.deepStrictEqual(db.calls, [
            { clave: 'sticker_despedida' },
            { clave: 'despedida', chatId: 'g@g.us', activo: true }
        ]);
        assert.match(textoDe(enviados[0]), /despedida/);
        assert.match(textoDe(enviados[0]), /ACTIVADO/);
    });

    await okAsync('!despedida ver nace DESACTIVADO (default false)', async () => {
        const db = dbComandos();
        let defectoVisto = null;
        db.stickerActivo = async (clave, chat, defecto) => { defectoVisto = defecto; return defecto; };
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['ver'], extrasComando(db, '!despedida'));
        assert.match(textoDe(enviados[0]), /Sticker: \*DESACTIVADO\*/);
        assert.strictEqual(defectoVisto, false);
    });

    await okAsync('!bienvenida ver nace ACTIVO (default true)', async () => {
        const db = dbComandos();
        let defectoVisto = null;
        db.stickerActivo = async (clave, chat, defecto) => { defectoVisto = defecto; return defecto; };
        const { sock, enviados } = mockSock();
        await settings.execute(sock, 'g@g.us', { key: {} }, ['ver'], extrasComando(db, '!bienvenida'));
        assert.match(textoDe(enviados[0]), /Sticker: \*ACTIVO\*/);
        assert.strictEqual(defectoVisto, true);
    });

    await okAsync('!setsticker bienvenida no toca el interruptor', async () => {
        const db = dbComandos();
        const { sock } = mockSock();
        const msg = { key: {}, message: { stickerMessage: { mimetype: 'image/webp' } } };
        await portadas.execute(sock, 'g@g.us', msg, ['bienvenida'], extrasComando(db, '!setsticker'));
        assert.deepStrictEqual(db.calls, [{ clave: 'sticker_bienvenida' }]);
    });

    await okAsync('!setsticker sin argumento sigue siendo bienvenida', async () => {
        const db = dbComandos();
        const { sock } = mockSock();
        const msg = { key: {}, message: { stickerMessage: { mimetype: 'image/webp' } } };
        await portadas.execute(sock, 'g@g.us', msg, [], extrasComando(db, '!setsticker'));
        assert.deepStrictEqual(db.calls, [{ clave: 'sticker_bienvenida' }]);
    });
}

(async () => {
    await testStickerSender();
    await testComandos();
    console.log(`\n🎉 ${pasadas} comprobaciones de bienvenida/despedida pasaron.`);
})().catch((e) => {
    console.error('\n❌ Falló un test de bienvenida/despedida:', e.message);
    process.exit(1);
});
