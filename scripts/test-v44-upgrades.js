'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { native: rust, getInfo } = require('../utils/rustBridge');
const { esWebpAnimado } = require('../utils/media');
const { LocalDiskCache } = require('../utils/localCache');
const { resolverFfmpeg } = require('../utils/stickerProcessor');
const efectosCmd = require('../commands/efectos');
const audioFxCmd = require('../commands/audiofx');
const funCmd = require('../commands/fun');
const economyCmd = require('../commands/economy');
const ocioCmd = require('../commands/ocio');
const casinoCmd = require('../commands/casino');
const mascotasCmd = require('../commands/mascotas');
const stickersCmd = require('../commands/stickers');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function assertPng(buf, label) {
    assert(Buffer.isBuffer(buf) && buf.length > 1000, `${label}: debe ser PNG >1KB`);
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
    const samplePng = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));

    await test('v4.4.0 Rust engine activo', () => {
        const info = getInfo();
        assert.strictEqual(info.active, true);
        assert.strictEqual(info.engine, 'diky_core-4.4.0-rust');
    });

    await test('#1 stickerTextoAnimadoAsync genera WebP animado + EXIF', async () => {
        const stk = await rust.stickerTextoAnimadoAsync('Hola Diky v4.4', 'neon', 'p', 'a');
        assert(Buffer.isBuffer(stk) && stk.length > 2000);
        assert(esWebpAnimado(stk), 'debe ser WebP animado');
        assert(stk.includes(Buffer.from('EXIF')), 'debe tener EXIF');
    });

    await test('#3 !wanted y !marco generan tarjetas PNG con foto incrustada', async () => {
        const w = await rust.renderWantedCardAsync(samplePng, '𝕯𝖊𝖝 🔥', '250,000');
        assertPng(w, 'wanted');
        const m1 = await rust.renderMarcoCardAsync(samplePng, 'polaroid', 'Recuerdo');
        assertPng(m1, 'marco polaroid');
        const m2 = await rust.renderMarcoCardAsync(samplePng, 'oro', 'Diky');
        assertPng(m2, 'marco oro');
    });

    await test('#4 crearCollageAsync junta 2-4 fotos (PNG y sticker)', async () => {
        const colPng = await rust.crearCollageAsync([samplePng, samplePng, samplePng], false, 'p', 'a');
        assertPng(colPng, 'collage png');
        const colStk = await rust.crearCollageAsync([samplePng, samplePng], true, 'p', 'a');
        assert(Buffer.isBuffer(colStk) && colStk.subarray(0, 4).toString('ascii') === 'RIFF');
        assert(colStk.includes(Buffer.from('EXIF')));
    });

    await test('#5 !reversa, !rapido, !lento sobre WebP animado', async () => {
        const baseAnim = await rust.stickerTextoAnimadoAsync('ANIM TEST', 'neon', 'p', 'a');
        for (const modo of ['reversa', 'rapido', 'lento']) {
            const out = await rust.transformarWebpAnimadoAsync(baseAnim, modo, 'p', 'a');
            assert(Buffer.isBuffer(out) && esWebpAnimado(out), `${modo} debe mantener animación`);
            assert(out.includes(Buffer.from('EXIF')), `${modo} conserva EXIF`);
        }
    });

    await test('#7, #8, #9, #10, #11, #25 tarjetas visuales y tableros sin cuadritos', async () => {
        assertPng(await rust.renderTableroCardAsync('ttt', 'TTT', 'Turno X', 'XO..X...O'), 'ttt');
        assertPng(await rust.renderTableroCardAsync('c4', 'C4', 'Turno R', '.'.repeat(36) + 'RA....'), 'c4');
        assertPng(await rust.renderTableroCardAsync('naval', 'NAVAL', 'Tiros', 'HM' + '.'.repeat(23)), 'naval');
        assertPng(await rust.renderTableroCardAsync('ahorcado', 'AHORCADO', '3 vidas', '3|N A _ U T _'), 'ahorcado');
        assertPng(await rust.renderVsCardAsync('ARENA', '𝕯𝖊𝖝', 'ATK 110', 'Kai', 'ATK 95', 'Dex', 'Victoria epica'), 'vs');
        assertPng(await rust.renderShipCardAsync('Ana', 'Luis', 92, 'Pareja perfecta'), 'ship');
        assertPng(await rust.renderListaCardAsync('TOP ACTIVOS', 'Grupo', '#a855f7', '#1 Dex\t150 msgs\t100\tbar'), 'lista');
    });

    await test('#23 y #20 !topdf y compresión automática de PDF pesado', async () => {
        const bigPng = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
        const pages = Array.from({ length: 6 }, () => bigPng);
        const pdf = await rust.ensamblarPdfAsync(pages);
        assert(Buffer.isBuffer(pdf) && pdf.subarray(0, 5).toString('ascii') === '%PDF-');
        // Cuando las páginas son > 350KB, debe comprimir en JPEG (mucho menor que 6 * raw)
        const rawSum = pages.reduce((a, b) => a + b.length, 0);
        assert(pdf.length < rawSum, `PDF debe comprimir páginas pesadas (${pdf.length} vs raw ${rawSum})`);
    });

    await test('#24 !quote / !cita genera sticker WebP + EXIF', async () => {
        const sent = [];
        const sock = { sendMessage: async (j, c) => sent.push(c) };
        const msgQ = {
            key: { remoteJid: 'g@g.us', id: 'Q1' },
            message: {
                extendedTextMessage: {
                    text: '!quote',
                    contextInfo: {
                        participant: '5491111@s.whatsapp.net',
                        quotedMessage: { conversation: 'Esto es una cita épica de prueba para el grupo' }
                    }
                }
            }
        };
        await efectosCmd.execute(sock, 'g@g.us', msgQ, [], {
            start: '!quote', sender: '111@s.whatsapp.net', pushName: 'Tester',
            db: { obtenerUsuario: async () => ({ nombre_wa: '𝕯𝖊𝖝 🔥' }) },
            downloadMediaMessage: async () => Buffer.alloc(0)
        });
        assert(sent.length === 1 && Buffer.isBuffer(sent[0].sticker), '!quote debe enviar sticker');
        assert(sent[0].sticker.subarray(0, 4).toString('ascii') === 'RIFF');
        assert(sent[0].sticker.includes(Buffer.from('EXIF')));
    });

    await test('#13 !ardilla, !grave, !robot, !eco, !reversa_audio (con FFmpeg real si está)', async () => {
        const { execFileSync } = require('child_process');
        const ff = resolverFfmpeg();
        const wav = path.join(os.tmpdir(), `v44_test_${Date.now()}.wav`);
        try {
            execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-y', wav], { windowsHide: true });
            const audioIn = fs.readFileSync(wav);
            for (const cmd of ['!ardilla', '!grave', '!robot', '!eco', '!reversa_audio']) {
                const sent = [];
                const sock = { sendMessage: async (_j, c) => sent.push(c) };
                const msgA = { key: { remoteJid: 'g@g.us' }, message: { audioMessage: { mimetype: 'audio/ogg' } } };
                await audioFxCmd.execute(sock, 'g@g.us', msgA, [], {
                    start: cmd, downloadMediaMessage: async () => audioIn, FFMPEG_PATH: ff
                });
                assert(sent.length === 1 && Buffer.isBuffer(sent[0].audio) && sent[0].ptt === true, `${cmd} debe devolver PTT OGG`);
            }
        } finally {
            try { fs.unlinkSync(wav); } catch (_) { }
        }
    });

    await test('#17 LocalDiskCache acotado (<4MB) persiste y expira correctamente', () => {
        const tmpFile = path.join(os.tmpdir(), `diky_cache_test_${Date.now()}.json`);
        try {
            const c1 = new LocalDiskCache(tmpFile);
            c1.set('u:1', { nombre: 'Dex', monedas: 999 }, 60000);
            assert.strictEqual(c1.flush(), true);
            const c2 = new LocalDiskCache(tmpFile);
            assert.deepStrictEqual(c2.get('u:1'), { nombre: 'Dex', monedas: 999 });
            const st = c2.stats();
            assert(st.kb < st.maxKb && st.maxKb === 4096);
        } finally {
            try { fs.unlinkSync(tmpFile); } catch (_) { }
        }
    });

    await test('#18 búsqueda fuzzy en !comprar_mascota y !stick y #19 spamCheck', async () => {
        const sentM = [];
        const sockM = { sendMessage: async (_j, c) => sentM.push(c) };
        await mascotasCmd.execute(sockM, 'g@g.us', { key: { id: 'M1' } }, ['trexx'], {
            start: '!comprar_mascota', sender: '111@s.whatsapp.net',
            db: { obtenerUsuario: async () => ({ monedas: 100000 }) },
            botState: {}, isGlobalAdmin: false, isAdmin: false, ADMIN_NUM: ''
        });
        assert(sentM[0].text.includes('T-Rex'), `esperado sugerencia T-Rex, fue: ${sentM[0].text}`);

        const sentS = [];
        const sockS = { sendMessage: async (_j, c) => sentS.push(c) };
        await stickersCmd.execute(sockS, 'g@g.us', { key: { id: 'S1' } }, ['risaa'], {
            start: '!stick', sender: '111@s.whatsapp.net',
            db: { obtenerSticker: async () => null, misStickers: async () => ['risa', 'enojo'] }
        });
        assert(sentS[0].text.includes('!stick risa'), `esperado sugerencia !stick risa, fue: ${sentS[0].text}`);

        const r1 = rust.spamCheck('grp:u99', 'mensaje repetido de prueba spam', 1000);
        const r2 = rust.spamCheck('grp:u99', 'mensaje repetido de prueba spam!', 2000);
        const r3 = rust.spamCheck('grp:u99', 'mensaje repetido de prueba spam!!', 3000);
        assert(!r1.isSpam && !r2.isSpam && r3.isSpam, 'spamCheck debe disparar al 3er repetido');
    });

    await test('comandos visuales end-to-end (!ship, !tienda, !inventario, !logros, !tareas, !topactivos)', async () => {
        const sent = [];
        const sock = {
            sendMessage: async (_j, c) => { sent.push(c); return { key: { id: 'OK' } }; },
            groupMetadata: async () => ({ participants: [] })
        };
        const dbMock = {
            obtenerUsuario: async () => ({ nombre_wa: 'Dex', monedas: 15000, inventario: JSON.stringify({ pico_platino: 2, comida: 5 }), victorias_duelo: 6 }),
            topActivos: async () => [{ user_id: '111@s.whatsapp.net', total: 42 }],
            obtenerUsuariosBatch: async () => ({ '111@s.whatsapp.net': { nombre_wa: 'Dex' } })
        };
        await funCmd.execute(sock, 'g@g.us', { message: { extendedTextMessage: { contextInfo: { mentionedJid: ['111@s.whatsapp.net', '222@s.whatsapp.net'] } } } }, [], {
            start: '!ship', isGroup: true, sender: '111@s.whatsapp.net', db: dbMock
        });
        await economyCmd.execute(sock, 'g@g.us', {}, [], { start: '!tienda', sender: '111@s.whatsapp.net', db: dbMock });
        await economyCmd.execute(sock, 'g@g.us', {}, [], { start: '!inventario', sender: '111@s.whatsapp.net', db: dbMock });
        await casinoCmd.execute(sock, 'g@g.us', {}, [], { start: '!logros', sender: '111@s.whatsapp.net', db: dbMock, botState: { juegos: {} } });
        await casinoCmd.execute(sock, 'g@g.us', {}, [], { start: '!tareas', sender: '111@s.whatsapp.net', db: dbMock, botState: { juegos: {} } });
        await ocioCmd.execute(sock, 'g@g.us', {}, [], { start: '!topactivos', isGroup: true, sender: '111@s.whatsapp.net', db: dbMock, botState: { juegos: {} } });
        assert.strictEqual(sent.length, 6);
        sent.forEach((m, idx) => assertPng(m.image, `card #${idx + 1}`));
    });

    await test('uso de memoria RSS estricto (< 450 MB tras batería completa)', () => {
        const rssMb = +(process.memoryUsage().rss / 1048576).toFixed(1);
        console.log(`   RSS actual tras pruebas v4.4: ${rssMb} MB`);
        assert(rssMb < 450, `RSS (${rssMb} MB) superó el límite de 450 MB`);
    });

    console.log(`\nResultado v4.4.0: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
})();
