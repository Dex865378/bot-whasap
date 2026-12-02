'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { performance } = require('perf_hooks');
const PDFDocument = require('pdfkit');

const { native: rust } = require('../utils/rustBridge');
const { convertirAWebpBuffer, resolverFfmpeg } = require('../utils/stickerProcessor');

const execFileAsync = promisify(execFile);

function pdfkitBuild(imageBuffers) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        const doc = new PDFDocument({ autoFirstPage: false, margin: 0 });
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        for (const buf of imageBuffers) {
            const img = doc.openImage(buf);
            const PAGE_W = 620;
            const pageH = img.height * (PAGE_W / img.width);
            doc.addPage({ size: [PAGE_W, pageH], margin: 0 });
            doc.image(img, 0, 0, { width: PAGE_W, height: pageH });
        }
        doc.end();
    });
}

async function ffmpegToPng(webpBuf, ffmpegPath) {
    const tmpIn = path.join(os.tmpdir(), `bench_in_${Date.now()}_${Math.random().toString(36).slice(2)}.webp`);
    const tmpOut = path.join(os.tmpdir(), `bench_out_${Date.now()}_${Math.random().toString(36).slice(2)}.png`);
    await fs.promises.writeFile(tmpIn, webpBuf);
    try {
        await execFileAsync(ffmpegPath, ['-threads', '2', '-i', tmpIn, '-frames:v', '1', '-an', '-y', tmpOut], { timeout: 15000, windowsHide: true });
        return await fs.promises.readFile(tmpOut);
    } finally {
        await fs.promises.unlink(tmpIn).catch(() => {});
        await fs.promises.unlink(tmpOut).catch(() => {});
    }
}

async function main() {
    const ffmpegPath = resolverFfmpeg();
    const samplePng = fs.readFileSync(path.join(__dirname, '..', 'imagen_bienvenida.png'));
    const sampleWebp = fs.readFileSync(path.join(__dirname, '..', 'sticker_bienvenida.webp'));

    // 1. Sticker imagen estática (5 iteraciones): FFmpeg vs Rust SIMD
    await convertirAWebpBuffer(samplePng, false); // warmup
    const tStickFfmpeg0 = performance.now();
    for (let i = 0; i < 5; i++) {
        await convertirAWebpBuffer(samplePng, false, { ffmpegPath, ejecutar: execFileAsync });
    }
    const stickFfmpegMs = +(performance.now() - tStickFfmpeg0).toFixed(2);

    const tStickRust0 = performance.now();
    for (let i = 0; i < 5; i++) {
        await convertirAWebpBuffer(samplePng, false);
    }
    const stickRustMs = +(performance.now() - tStickRust0).toFixed(2);

    // 2. !toimg (5 iteraciones): FFmpeg vs Rust webpAPngAsync
    await rust.webpAPngAsync(sampleWebp);
    const tToimgFf0 = performance.now();
    for (let i = 0; i < 5; i++) {
        await ffmpegToPng(sampleWebp, ffmpegPath);
    }
    const toimgFfMs = +(performance.now() - tToimgFf0).toFixed(2);

    const tToimgRust0 = performance.now();
    for (let i = 0; i < 5; i++) {
        await rust.webpAPngAsync(sampleWebp);
    }
    const toimgRustMs = +(performance.now() - tToimgRust0).toFixed(2);

    // 3. !leer PDF (10 páginas imagen_bienvenida.png x 3 corridas): pdfkit vs lopdf+rayon
    const pages10 = Array.from({ length: 10 }, () => samplePng);
    await pdfkitBuild(pages10);
    await rust.ensamblarPdfAsync(pages10);

    const hPdfKitBefore = process.memoryUsage().heapUsed;
    const tPdfKit0 = performance.now();
    let pdfKitSize = 0;
    for (let i = 0; i < 3; i++) {
        const b = await pdfkitBuild(pages10);
        pdfKitSize = b.length;
    }
    const pdfKitMs = +(performance.now() - tPdfKit0).toFixed(2);
    const hPdfKitDeltaMB = +((process.memoryUsage().heapUsed - hPdfKitBefore) / 1048576).toFixed(2);

    const hRustBefore = process.memoryUsage().heapUsed;
    const tPdfRust0 = performance.now();
    let pdfRustSize = 0;
    for (let i = 0; i < 3; i++) {
        const b = await rust.ensamblarPdfAsync(pages10);
        pdfRustSize = b.length;
    }
    const pdfRustMs = +(performance.now() - tPdfRust0).toFixed(2);
    const hRustDeltaMB = +((process.memoryUsage().heapUsed - hRustBefore) / 1048576).toFixed(2);

    // 4. !perfil card (resvg SVG -> PNG x 20)
    await rust.renderPerfilCardAsync('Dex', 'Kage', 215, 14500, 43000, 125000, 'Hacker', 3, '79.4', 'dragon_bebe', 'Millonario');
    const tCard0 = performance.now();
    let cardSize = 0;
    for (let i = 0; i < 20; i++) {
        const c = await rust.renderPerfilCardAsync('Dex', 'Kage', 215, 14500, 43000, 125000, 'Hacker', 3, '79.4', 'dragon_bebe', 'Millonario');
        cardSize = c.length;
    }
    const cardTotalMs = +(performance.now() - tCard0).toFixed(2);

    const report = [
        '# Benchmark de Mejoras v4.2 (SIMD WebP, resvg, lopdf+rayon, nucleo-matcher)',
        '',
        `**Engine:** ${rust.engineVersion}  `,
        `**Fecha:** ${new Date().toISOString()}`,
        '',
        '| Flujo | Carga | Antes (FFmpeg / pdfkit) | Después (Rust v4.2) | Speedup / Detalle |',
        '|---|---|---:|---:|---|',
        `| Sticker imagen estática (\`!s\` foto) | 5× PNG→WebP 512px + EXIF | ${stickFfmpegMs} ms (${(stickFfmpegMs / 5).toFixed(1)} ms/u) | **${stickRustMs} ms** (${(stickRustMs / 5).toFixed(1)} ms/u) | **${(stickFfmpegMs / stickRustMs).toFixed(2)}x más rápido**, 0 spawns FFmpeg |`,
        `| Sticker a imagen (\`!toimg\`) | 5× WebP→PNG | ${toimgFfMs} ms (${(toimgFfMs / 5).toFixed(1)} ms/u) | **${toimgRustMs} ms** (${(toimgRustMs / 5).toFixed(1)} ms/u) | **${(toimgFfMs / toimgRustMs).toFixed(2)}x más rápido**, 0 temporales |`,
        `| PDF capítulo manga (\`!leer\`) | 3× PDF de 10 págs | ${pdfKitMs} ms (ΔHeap ${hPdfKitDeltaMB} MB, ${(pdfKitSize / 1024).toFixed(0)} KB) | **${pdfRustMs} ms** (ΔHeap ${hRustDeltaMB} MB, ${(pdfRustSize / 1024).toFixed(0)} KB) | **${(pdfKitMs / pdfRustMs).toFixed(2)}x más rápido** |`,
        `| Tarjeta gráfica \`!perfil\` (\`resvg\`) | 20× SVG→PNG 800×420 | N/A (texto) | **${cardTotalMs} ms** (${(cardTotalMs / 20).toFixed(2)} ms/tarjeta) | ${(cardSize / 1024).toFixed(1)} KB PNG HD |`
    ].join('\n') + '\n';

    fs.writeFileSync(path.join(__dirname, '..', 'docs', 'investigacion', 'benchmark-v42-mejoras.md'), report, 'utf8');
    console.log(report);
}

main().catch((e) => { console.error(e); process.exit(1); });
