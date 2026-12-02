'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Image: WebpImage } = require('node-webpmux');

const rust = require('../native/diky_core.node');
const { agregarExifSticker, construirExif } = require('../utils/stickerExif');
const { quitarEmojis } = require('../utils/texto');
const { validarOggOpus, calcularWaveformDesdePcm } = require('../utils/stickerSonido');
const { primerFrameWebp, esWebpAnimado, esBufferAnimado, extParaBuffer } = require('../utils/media');
const { RateLimiter } = require('../utils/rateLimiter');
const { crearPresupuestoCuenta } = require('../utils/antiBanGuard');
const stickerCache = require('../utils/stickerCache');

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

function makeVp8lWebp(w = 64, h = 64) {
    const out = Buffer.alloc(28);
    out.write('RIFF', 0, 'ascii');
    out.writeUInt32LE(20, 4);
    out.write('WEBP', 8, 'ascii');
    out.write('VP8L', 12, 'ascii');
    out.writeUInt32LE(8, 16);
    out[20] = 0x2f;
    const packed = ((w - 1) & 0x3FFF) | (((h - 1) & 0x3FFF) << 14);
    out.writeUInt32LE(packed >>> 0, 21);
    return out;
}

function makeAnimWebp(w = 128, h = 128) {
    // VP8X + ANIM + 1 ANMF containing VP8L frame
    const vp8lChunk = makeVp8lWebp(w, h).subarray(12); // 16 bytes
    const anmfData = Buffer.alloc(16 + vp8lChunk.length);
    anmfData.writeUIntLE(w - 1, 6, 3);
    anmfData.writeUIntLE(h - 1, 9, 3);
    anmfData.writeUIntLE(100, 12, 3);
    vp8lChunk.copy(anmfData, 16);

    const vp8x = Buffer.alloc(18);
    vp8x.write('VP8X', 0, 'ascii');
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = 0x02; // ANIM
    vp8x.writeUIntLE(w - 1, 12, 3);
    vp8x.writeUIntLE(h - 1, 15, 3);

    const anim = Buffer.alloc(14);
    anim.write('ANIM', 0, 'ascii');
    anim.writeUInt32LE(6, 4);

    const anmfHdr = Buffer.alloc(8);
    anmfHdr.write('ANMF', 0, 'ascii');
    anmfHdr.writeUInt32LE(anmfData.length, 4);

    const body = Buffer.concat([vp8x, anim, anmfHdr, anmfData]);
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 'ascii');
    riff.writeUInt32LE(body.length + 4, 4);
    riff.write('WEBP', 8, 'ascii');
    return Buffer.concat([riff, body]);
}

(async () => {
    await test('Rust addon loaded with expected engineVersion', () => {
        assert.match(rust.engineVersion, /^diky_core-4\.\d+\.\d+-rust$/);
    });

    await test('agregarExifSticker (Rust) produces valid EXIF readable by node-webpmux on static VP8L', async () => {
        const src = makeVp8lWebp(120, 80);
        const out = await agregarExifSticker(src, 'pack-test', 'autor-test');
        assert(Buffer.isBuffer(out) && out.length > src.length);
        const img = new WebpImage();
        await img.load(out);
        assert(img.exif && img.exif.length > 22);
        const json = JSON.parse(img.exif.subarray(22).toString('utf8'));
        assert.strictEqual(json['sticker-pack-id'], 'diky-bot');
        assert.strictEqual(json['sticker-pack-name'], 'pack-test');
        assert.strictEqual(json['sticker-pack-publisher'], 'autor-test');
    });

    await test('agregarExifSticker (Rust) preserves ANIM/ANMF & passes node-webpmux on real sticker_bienvenida.webp', async () => {
        const realWebp = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));
        const out = await agregarExifSticker(realWebp, 'grupo-v4', 'autor-v4');
        const img = new WebpImage();
        await img.load(out);
        const json = JSON.parse(img.exif.subarray(22).toString('utf8'));
        assert.strictEqual(json['sticker-pack-name'], 'grupo-v4');
        assert.strictEqual(json['sticker-pack-publisher'], 'autor-v4');
    });

    await test('primerFrameWebp + inspeccionarMedia parity on animated WebP, GIF, MP4', () => {
        const anim = makeAnimWebp(100, 90);
        assert.strictEqual(esWebpAnimado(anim), true);
        assert.strictEqual(esBufferAnimado(anim), true);
        assert.strictEqual(extParaBuffer(anim, true), 'webp');

        const first = primerFrameWebp(anim);
        assert(Buffer.isBuffer(first));
        assert.strictEqual(first.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.strictEqual(first.subarray(8, 12).toString('ascii'), 'WEBP');

        const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
        assert.strictEqual(esBufferAnimado(gif), true);
        assert.strictEqual(extParaBuffer(gif, true), 'gif');

        const mp4 = Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00', 'latin1');
        assert.strictEqual(esBufferAnimado(mp4), true);
        assert.strictEqual(extParaBuffer(mp4, true), 'mp4');
    });

    await test('quitarEmojis parity across complex Unicode, kaomoji, banners, and whitespace', () => {
        const cases = [
            'Hola 😀 mundo ✅🎉',
            'Bandera 🇦🇷 y familia 👨‍👩‍👧‍👦',
            'Tecla 1️⃣ y #️⃣ y *️⃣',
            'Hola (╯°□°）╯︵ ┻━┻ listo',
            '¯\\_(ツ)_/¯ Listo ( ^_^ )',
            '✨ ─── MENU ─── ✨\n\n\nLinea 2',
            '*Negrita* ¿Qué tal? ¡Bien! !menu',
            '   😀\t\t\n\n\nTexto   con   espacios  '
        ];
        const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3]/gu;
        const KEYCAP = /[0-9#*]\uFE0F?\u20E3/gu;
        const BANNER = /[\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2605\u2606\u2726\u2727]{2,}/gu;
        const KAOMOJI = [/¯\\_\(ツ\)_\/¯/gu, /\(╯.*?╯︵\s*┻━┻/gu, /\(\s*\^[_\-.~]?\^\s*\)/gu, /\(づ｡◕‿‿◕｡\)づ/gu];
        const jsClean = (t) => {
            let l = t.replace(KEYCAP, ' ');
            for (const re of KAOMOJI) l = l.replace(re, ' ');
            return l.replace(EMOJI, ' ').replace(BANNER, ' ').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        };
        for (const c of cases) {
            assert.strictEqual(quitarEmojis(c), jsClean(c), `Mismatch on: ${JSON.stringify(c)}`);
        }
    });

    await test('OGG/Opus validation, PCM waveform, and Protobuf field scan', () => {
        const pages = [];
        for (let i = 0; i < 3; i++) {
            const body = i === 0 ? Buffer.from('OpusHead12345678901234567890') : Buffer.alloc(40, 0xaa);
            const hdr = Buffer.alloc(28);
            hdr.write('OggS', 0, 'ascii');
            hdr[26] = 1;
            hdr[27] = body.length;
            pages.push(hdr, body);
        }
        const validOgg = Buffer.concat(pages);
        assert.strictEqual(validarOggOpus(validOgg), true);
        assert.strictEqual(validarOggOpus(validOgg.subarray(0, 60)), false);

        const pcm = Buffer.alloc(1280);
        for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(Math.sin(i) * 12000), i);
        const wf = calcularWaveformDesdePcm(pcm);
        assert(Buffer.isBuffer(wf) && wf.length === 64);
        assert(Math.max(...wf) === 100);

        const pb = Buffer.from([0x08, 0x01, 0xD2, 0x01, 0x05, 1, 2, 3, 4, 5]);
        const extracted = rust.escanearProtobufCampo(pb, 0, pb.length, 26);
        assert.deepStrictEqual(extracted, Buffer.from([1, 2, 3, 4, 5]));
    });

    await test('RateLimiter, AntiBanGuard, and StickerCache off-heap stores', async () => {
        const rl = new RateLimiter();
        for (let i = 0; i < 5; i++) {
            const r = rl.check('user:heavy', 'test-user');
            assert.strictEqual(r.allowed, true);
        }
        const blocked = rl.check('user:heavy', 'test-user');
        assert.strictEqual(blocked.allowed, false);
        assert(blocked.retryAfter >= 1);

        let clock = 1_000_000;
        const guard = crearPresupuestoCuenta({ now: () => clock, maxPorMin: 3, maxPorHora: 10 });
        guard.registrarEnvio();
        guard.registrarEnvio();
        assert.strictEqual(guard.getStats().msgsUltimoMin, 2);
        guard.suprimirDespedidas('g1@g.us', 5000);
        assert.strictEqual(guard.despedidaSuprimida('g1@g.us'), true);
        clock += 6000;
        assert.strictEqual(guard.despedidaSuprimida('g1@g.us'), false);

        stickerCache.limpiarCacheMemoriaStickers();
        const saved = await stickerCache.guardarStickerCache('k-test', {
            url: 'https://mmg.whatsapp.net/d/f/x?oe=ffffffff',
            mediaKey: Buffer.alloc(32, 1),
            fileSha256: Buffer.alloc(32, 2),
            fileEncSha256: Buffer.alloc(32, 3),
            fileLength: 1234
        }, null, { conAudio: false });
        assert.strictEqual(saved, true);
        const loaded = await stickerCache.obtenerStickerCache('k-test', null, { conAudio: false });
        assert(loaded && loaded.fileLength === 1234);
        assert.strictEqual(stickerCache.getStats().ram, 1);
        stickerCache.limpiarCacheMemoriaStickers();
    });

    console.log(`\nPARIDAD RUST: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
