/**
 * 🧪 Test de avisos de stickers: texto exacto y envío inmediato.
 * Uso: node scripts/test-aviso-sticker.js
 */
'use strict';
const assert = require('assert');
let mod;
try { mod = require('../utils/avisoSticker'); } catch (e) { console.error('Falta utils/avisoSticker.js:', e.message); process.exit(1); }
const { textoAvisoSticker, textoAvisoGrupo, enviarAvisoInmediato } = mod;

let fallos = 0;
async function probar(nombre, fn) {
    try { await fn(); console.log(`✅ ${nombre}`); }
    catch (e) { fallos++; console.error(`❌ ${nombre}\n   ${e.message}`); }
}

(async () => {
    await probar('!s avisa solo de !s, sin mezclar !sa', () => {
        const t = textoAvisoSticker({ comando: '!s', segundos: 12 });
        assert.strictEqual(t, 'Espera 12s para volver a usar !s.');
        assert.ok(!t.includes('!sa'), 'no debe mencionar !sa');
    });

    await probar('!sa avisa solo de !sa, sin mezclar !s', () => {
        const t = textoAvisoSticker({ comando: '!sa', segundos: 7 });
        assert.strictEqual(t, 'Espera 7s para volver a usar !sa.');
        assert.ok(!t.includes('!s '), 'no debe mencionar !s como otro comando');
    });

    await probar('!sticker conserva su propio nombre', () => {
        assert.strictEqual(textoAvisoSticker({ comando: '!sticker', segundos: 3 }), 'Espera 3s para volver a usar !sticker.');
    });

    await probar('normaliza segundos y no permite texto raro', () => {
        assert.strictEqual(textoAvisoSticker({ comando: '!s', segundos: 0 }), 'Espera 1s para volver a usar !s.');
        assert.strictEqual(textoAvisoSticker({ comando: '!s', segundos: 12.4 }), 'Espera 13s para volver a usar !s.');
    });

    await probar('cupo por grupo tiene su propio texto, sin emoji', () => {
        const t = textoAvisoGrupo({ segundos: 18 });
        assert.strictEqual(t, 'Límite de stickers por minuto. Espera 18s.');
        assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(t), 'sin emojis');
    });

    await probar('envía directo, sin typing ni cola', async () => {
        const llamadas = [];
        const sock = {
            sendMessage: async (jid, content, opts) => { llamadas.push({ jid, content, opts }); return { key: { id: 'X' } }; },
            sendPresenceUpdate: async () => { throw new Error('no debe simular typing'); }
        };
        const ok = await enviarAvisoInmediato(sock, '123@s.whatsapp.net', { key: { id: 'M' } }, 'Espera 5s para volver a usar !s.');
        assert.strictEqual(ok, true);
        assert.strictEqual(llamadas.length, 1);
        assert.strictEqual(llamadas[0].content.text, 'Espera 5s para volver a usar !s.');
        assert.deepStrictEqual(llamadas[0].opts.quoted, { key: { id: 'M' } });
    });

    await probar('respeta la pausa global por 429 y no manda nada', async () => {
        let envios = 0;
        const sock = { sendMessage: async () => { envios++; } };
        const pausaGlobal = { msRestantes: () => 60000 };
        const ok = await enviarAvisoInmediato(sock, '123@s.whatsapp.net', {}, 'Espera 5s.', { pausaGlobal });
        assert.strictEqual(ok, false);
        assert.strictEqual(envios, 0);
    });

    if (fallos) { console.error(`\n❌ ${fallos} test(s) de aviso fallaron`); process.exit(1); }
    console.log('\n🎉 TEST AVISO STICKER OK');
})();
