'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { native: rust, getInfo } = require('../utils/rustBridge');
const { esWebpAnimado } = require('../utils/media');
const { convertirAWebpBuffer } = require('../utils/stickerProcessor');
const efectosCmd = require('../commands/efectos');
const mascotasCmd = require('../commands/mascotas');
const economyCmd = require('../commands/economy');
const funCmd = require('../commands/fun');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function assertPng(buf, label) {
    assert(Buffer.isBuffer(buf) && buf.length > 1500, `${label}: debe ser PNG >1.5KB`);
    assert.deepStrictEqual(buf.subarray(0, 8), PNG_MAGIC, `${label}: cabecera PNG inválida`);
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`✅ ${name}`);
    } catch (e) {
        failed++;
        console.error(`❌ ${name}: ${e.stack || e.message}`);
    }
}

(async () => {
    await test('v4.3+ Rust engine loaded', () => {
        const info = getInfo();
        assert.strictEqual(info.active, true);
        assert.match(info.engine, /^diky_core-4\.\d+\.\d+-rust$/);
    });

    await test('tarjetas visuales (perfil, parque, mejor, top) soportan nombres Unicode raros sin fallar', async () => {
        const perfilPng = await rust.renderPerfilCardAsync(
            '𝕯𝖊𝖝 亗 ⚡',
            '🔱 Deidad',
            520,
            1200,
            104000,
            250000,
            'Hacker',
            3,
            '82.5',
            'Fénix 🔥',
            'Millonario | Leyenda | Gladiador'
        );
        assertPng(perfilPng, 'perfil');

        const parquePng = await rust.renderParqueCardAsync(
            '𝕯𝖊𝖝 🔥',
            4,
            1,
            1,
            'T-Rex\t2\t1\t1\t92\t45\t101\tdinosaurio\nFénix\t0\t2\t0\t60\t12\t100\tave\nKraken\t1\t1\t0\t25\t99\t118\tacuatico'
        );
        assertPng(parquePng, 'parque');

        const mejorPng = await rust.renderMejorCardAsync(
            'LEADERBOARD GLOBAL',
            'Top niveles y prestigio',
            '𝕯𝖊𝖝\tLVL 520\t250k diky\nᴅᴇx_2\tLVL 310\t90k diky\n山田太郎\tLVL 210\t45k diky\nAna\tLVL 85\t12k diky'
        );
        assertPng(mejorPng, 'mejor');

        const topPng = await rust.renderTopCardAsync(
            'Los más pro 🔥',
            '1\t𝕯𝖊𝖝 💎\n2\tᴅᴇx\n3\t山田\n4\tAna\n5\tLuis'
        );
        assertPng(topPng, 'top');
    });

    await test('aplicarEfectoImagenAsync cubre todos los efectos estaticos (PNG y WebP+EXIF)', async () => {
        const png = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
        for (const eff of ['invertir', 'gris', 'sepia', 'pixel', 'blur', 'espejo', 'rotar', 'deepfry', 'circulo']) {
            const outPng = await rust.aplicarEfectoImagenAsync(png, eff, '', '', false, 'p', 'a');
            assertPng(outPng, `efecto ${eff} png`);
        }
        const memeSticker = await rust.aplicarEfectoImagenAsync(png, 'meme', 'Arriba', 'Abajo', true, 'pack-test', 'autor-test');
        assert(Buffer.isBuffer(memeSticker) && memeSticker.length > 1000, 'meme sticker válido');
        assert.strictEqual(memeSticker.subarray(0, 4).toString('ascii'), 'RIFF');
        assert(memeSticker.includes(Buffer.from('EXIF')), 'meme sticker debe tener EXIF');
    });

    await test('optimizarWebpAnimadoAsync y efectos animados funcionan sobre WebP animado real', async () => {
        const stk = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));
        const opt = await rust.optimizarWebpAnimadoAsync(stk, 180 * 1024, 'pack', 'autor');
        assert(Buffer.isBuffer(opt) && opt.length > 500, 'debe devolver WebP optimizado');
        assert.strictEqual(opt.subarray(0, 4).toString('ascii'), 'RIFF');
        assert(opt.includes(Buffer.from('EXIF')), 'optimizado conserva EXIF');

        if (esWebpAnimado(stk)) {
            assert(opt.length <= 180 * 1024, `debe comprimir bajo 180KB (fue ${opt.length})`);
            assert(esWebpAnimado(opt), 'debe conservar animación');
            const invAnim = await rust.aplicarEfectoImagenAsync(stk, 'invertir', '', '', true, 'pack', 'autor');
            assert(Buffer.isBuffer(invAnim) && esWebpAnimado(invAnim), 'efecto animado preserva ANIM');
        }
    });

    await test('comandos !efectos, !pixel, !meme y !optimizar responden correctamente', async () => {
        const png = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
        const sent = [];
        const sock = {
            sendMessage: async (jid, content, opts) => { sent.push({ jid, content, opts }); return { key: { id: 'M' } }; }
        };
        const msgWithImg = { key: { remoteJid: 'g@g.us', id: 'IMG1' }, message: { imageMessage: { mimetype: 'image/png' } } };
        await efectosCmd.execute(sock, 'g@g.us', msgWithImg, [], { start: '!efectos', downloadMediaMessage: async () => png });
        await efectosCmd.execute(sock, 'g@g.us', msgWithImg, ['sticker'], { start: '!pixel', downloadMediaMessage: async () => png });
        await efectosCmd.execute(sock, 'g@g.us', msgWithImg, ['Hola', '|', 'Mundo'], { start: '!meme', downloadMediaMessage: async () => png });
        assert.strictEqual(sent.length, 3);
        assert(typeof sent[0].content.text === 'string' && sent[0].content.text.includes('!invertir'));
        assert(Buffer.isBuffer(sent[1].content.sticker), '!pixel sticker debe enviar sticker');
        assertPng(sent[2].content.image, '!meme foto');

        // !optimizar sobre WebP
        const stk = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));
        const msgStk = { key: { remoteJid: 'g@g.us', id: 'STK1' }, message: { stickerMessage: { isAnimated: esWebpAnimado(stk) } } };
        await efectosCmd.execute(sock, 'g@g.us', msgStk, ['150'], { start: '!optimizar', downloadMediaMessage: async () => stk });
        assert(sent.length >= 4);
    });

    await test('!parque, !mejor y !top generan tarjetas PNG cuando Rust esta activo', async () => {
        const sent = [];
        const sock = {
            sendMessage: async (jid, content, opts) => { sent.push({ jid, content, opts }); return { key: { id: 'C' } }; },
            groupMetadata: async () => ({
                participants: [
                    { id: '111@s.whatsapp.net' },
                    { id: '222@s.whatsapp.net' },
                    { id: '333@s.whatsapp.net' }
                ]
            })
        };
        const dbMock = {
            obtenerUsuario: async () => ({ nombre_wa: '𝕯𝖊𝖝 🔥', monedas: 50000 }),
            getMascotasPaginadas: async () => ({
                total: 2,
                paginas: 1,
                mascotas: [
                    { tipo: 'T-Rex', version: 1, cantidad: 1, es_principal: 1, hambre: 90, comidas_total: 40 },
                    { tipo: 'Fénix', version: 0, cantidad: 1, es_principal: 0, hambre: 70, comidas_total: 10 }
                ]
            }),
            obtenerTopMonedas: async () => [{ user_id: '111@s.whatsapp.net', nombre_wa: '𝕯𝖊𝖝', monedas: 90000, nivel: 120 }],
            obtenerTopNivel: async () => [{ user_id: '111@s.whatsapp.net', nombre_wa: '𝕯𝖊𝖝', monedas: 90000, nivel: 120 }],
            obtenerUsuariosBatch: async () => ({ '111@s.whatsapp.net': { nombre_wa: '𝕯𝖊𝖝' } })
        };

        await mascotasCmd.execute(sock, 'g@g.us', { key: { id: '1' } }, [], {
            start: '!parque', sender: '111@s.whatsapp.net', db: dbMock, botState: {}, isGlobalAdmin: false, isAdmin: false, ADMIN_NUM: ''
        });
        await economyCmd.execute(sock, 'g@g.us', { key: { id: '2' } }, ['all'], {
            start: '!mejor', sender: '111@s.whatsapp.net', db: dbMock, botState: {}, isGlobalAdmin: false, isAdmin: false, ADMIN_NUM: ''
        });
        await funCmd.execute(sock, 'g@g.us', { key: { id: '3' } }, ['pro'], {
            start: '!top', isGroup: true, sender: '111@s.whatsapp.net', db: dbMock
        });

        assert.strictEqual(sent.length, 3);
        assertPng(sent[0].content.image, '!parque card');
        assertPng(sent[1].content.image, '!mejor card');
        assertPng(sent[2].content.image, '!top card');
    });

    await test('convertirAWebpBuffer optimiza WebP animado pesado si excede maxBytes', async () => {
        const stk = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));
        const out = await convertirAWebpBuffer(stk, false, { maxBytes: 120 * 1024, optimizar: true });
        assert(Buffer.isBuffer(out) && out.length > 500);
        assert.strictEqual(out.subarray(0, 4).toString('ascii'), 'RIFF');
    });

    console.log(`\nResultado v4.3.0: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
})();
