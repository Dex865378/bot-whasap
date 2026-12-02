'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Image: WebpImage } = require('node-webpmux');

const { native: rust, getInfo } = require('../utils/rustBridge');
const { convertirAWebpBuffer } = require('../utils/stickerProcessor');
const { dimensionesWebp } = require('../utils/stickerSonido');
const { ensamblarPDF } = require('../services/mangadex');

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
    await test('v4.2+ Rust engine loaded', () => {
        const info = getInfo();
        assert.strictEqual(info.active, true);
        assert.match(info.engine, /^diky_core-4\.\d+\.\d+-rust$/);
    });

    await test('imagenAStickerWebpAsync converts real imagen_bienvenida.png to 512x512 WebP + EXIF without ffmpeg', async () => {
        const png = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
        const webp = await convertirAWebpBuffer(png, false);
        assert(Buffer.isBuffer(webp) && webp.length > 1000 && webp.length < 200 * 1024);
        assert.strictEqual(webp.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.strictEqual(webp.subarray(8, 12).toString('ascii'), 'WEBP');
        assert.deepStrictEqual(dimensionesWebp(webp), { width: 512, height: 512 });

        const img = new WebpImage();
        await img.load(webp);
        assert(img.exif && img.exif.length > 22);
        const meta = JSON.parse(img.exif.subarray(22).toString('utf8'));
        assert.strictEqual(meta['sticker-pack-id'], 'diky-bot');
    });

    await test('webpAPngAsync converts real sticker_bienvenida.webp (and animated WebP) to valid PNG', async () => {
        const stk = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));
        const png = await rust.webpAPngAsync(stk);
        assert(Buffer.isBuffer(png) && png.length > 1000);
        assert.deepStrictEqual(png.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    });

    await test('ensamblarPDF (lopdf + rayon) builds valid multi-page PDF off-heap', async () => {
        const page = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
        const pdf = await ensamblarPDF([page, page, page], 'TestManga', '1');
        assert(Buffer.isBuffer(pdf) && pdf.length > 5000);
        assert.strictEqual(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
        const pageCount = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
        assert.strictEqual(pageCount, 3, `expected 3 PDF pages, got ${pageCount}`);
    });

    await test('renderPerfilCardAsync (resvg) renders valid PNG card (>=800x420)', async () => {
        const card = await rust.renderPerfilCardAsync(
            'Dex Tester', 'Kage', 215, 14500, 43000, 125000, 'Hacker', 3, '79.4', 'dragon_bebe', 'Millonario | Leyenda'
        );
        assert(Buffer.isBuffer(card) && card.length > 5000);
        assert.deepStrictEqual(card.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        const w = card.readUInt32BE(16);
        const h = card.readUInt32BE(20);
        assert(w >= 800 && h >= 420, `unexpected dimensions ${w}x${h}`);
    });

    await test('fuzzyIndexQuery (nucleo-matcher + Levenshtein) matches subsequences and typos', () => {
        const titles = ['Naruto Shippuden', 'One Piece', 'Jujutsu Kaisen', 'Attack on Titan'];
        const id = rust.fuzzyIndexCreate(titles);
        assert(id > 0);
        const sub = rust.fuzzyIndexQuery(id, 'nrt sh', 3);
        assert(sub.length > 0 && sub[0].index === 0, `expected Naruto Shippuden for 'nrt sh', got ${JSON.stringify(sub)}`);
        const typo = rust.fuzzyIndexQuery(id, 'jujtsu', 3);
        assert(typo.length > 0 && typo[0].index === 2, `expected Jujutsu Kaisen for 'jujtsu', got ${JSON.stringify(typo)}`);
    });

    console.log(`\nUPGRADES v4.2: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
