/**
 * 📊 Benchmark Comparativo Aislado: v3 (JS puro en ./bot_whatsapp_3) vs v4 (Híbrido Baileys + Rust N-API)
 * Ejecuta dos subprocesos Node.js idénticos con --expose-gc, sin red ni WhatsApp.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT_V4 = path.join(__dirname, '..');
const ROOT_V3 = path.join(ROOT_V4, 'bot_whatsapp_3');

if (process.argv[2] === '--worker') {
    runWorker(process.argv[3], process.argv[4]).catch((e) => {
        console.error(e);
        process.exit(1);
    });
} else {
    runCoordinator();
}

async function runWorker(label, targetRoot) {
    const Module = require('module');
    const { performance } = require('perf_hooks');

    // Mock Baileys y DB para no requerir sesiones ni red
    const origLoad = Module._load;
    const fakeSock = {
        user: { id: '5491100000000@s.whatsapp.net' },
        ev: { on: () => {} },
        sendMessage: async () => ({ key: { id: 'm1' } }),
        relayMessage: async () => 'r1',
        groupMetadata: async () => ({ id: 'g@g.us', participants: [] }),
        readMessages: async () => {}
    };
    const mockUser = { jid: 'u1@s.whatsapp.net', nombre_wa: 'Bench', monedas: 10000, xp: 500, nivel: 5, prestigio: 0, clase: 'guerrero', racha: 2, inventario: '{}', logros: '[]' };
    const mockDb = new Proxy({
        init: async () => true,
        isConnected: () => true,
        obtenerUsuario: async () => ({ ...mockUser }),
        actualizarUsuario: async () => true,
        sumarMonedas: async () => 10100,
        sumarXP: async () => ({ nivel: 5, subio: false }),
        estaGrupoActivo: async () => ({ activo: 1, bienvenida: 1, despedida: 1, reacciones: 0 }),
        getPortada: async () => null,
        getStickerCache: async () => null,
        saveStickerCache: async () => true
    }, { get(t, p) { return p in t ? t[p] : async () => null; } });

    Module._load = function (request, parent, isMain) {
        if (request === '@whiskeysockets/baileys') {
            return {
                default: () => fakeSock,
                BufferJSON: { replacer: (_, v) => v, reviver: (_, v) => v },
                proto: {
                    Message: {
                        encode: () => ({ finish: () => Buffer.alloc(0) }),
                        decode: () => ({}),
                        AudioMessage: { encode: () => ({ finish: () => Buffer.alloc(0) }), decode: () => ({}) },
                        StickerMessage: { encode: () => ({ finish: () => Buffer.alloc(0) }), decode: () => ({}) }
                    }
                },
                prepareWAMessageMedia: async () => ({}),
                generateWAMessageFromContent: () => ({}),
                getMediaKeys: async () => ({ iv: Buffer.alloc(16), macKey: Buffer.alloc(32) })
            };
        }
        if (request === './database' || request === '../database' || request.endsWith('\\database') || request.endsWith('/database')) {
            return mockDb;
        }
        return origLoad.call(this, request, parent, isMain);
    };

    const forceGc = () => { if (typeof global.gc === 'function') global.gc(); };

    // Cargar core de utilidades y comandos (silenciando logs de carga)
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = () => {};
    console.warn = () => {};

    const handler = require(path.join(targetRoot, 'commandHandler'));
    handler.loadCommands();
    const { agregarExifSticker } = require(path.join(targetRoot, 'utils', 'stickerExif'));
    const { esBufferAnimado, esWebpAnimado, primerFrameWebp } = require(path.join(targetRoot, 'utils', 'media'));
    const { quitarEmojis } = require(path.join(targetRoot, 'utils', 'texto'));
    const { RateLimiter } = require(path.join(targetRoot, 'utils', 'rateLimiter'));
    const { validarOggOpus, calcularWaveformDesdePcm } = require(path.join(targetRoot, 'utils', 'stickerSonido'));
    const stickerCache = require(path.join(targetRoot, 'utils', 'stickerCache'));
    const { crearPresupuestoCuenta } = require(path.join(targetRoot, 'utils', 'antiBanGuard'));

    forceGc();
    const idleMem = process.memoryUsage();
    let peakRss = idleMem.rss;
    let peakHeap = idleMem.heapUsed;
    const trackMem = () => {
        const m = process.memoryUsage();
        if (m.rss > peakRss) peakRss = m.rss;
        if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
    };

    const realWebp = fs.readFileSync(path.join(targetRoot, 'sticker_bienvenida.webp'));
    const animWebp = (() => {
        const w = 128, h = 128;
        const vp8l = Buffer.alloc(16);
        vp8l.write('VP8L', 0, 'ascii'); vp8l.writeUInt32LE(8, 4); vp8l[8] = 0x2f;
        vp8l.writeUInt32LE(((w - 1) & 0x3FFF) | (((h - 1) & 0x3FFF) << 14), 9);
        const anmfData = Buffer.alloc(16 + vp8l.length);
        anmfData.writeUIntLE(w - 1, 6, 3); anmfData.writeUIntLE(h - 1, 9, 3);
        vp8l.copy(anmfData, 16);
        const vp8x = Buffer.alloc(18); vp8x.write('VP8X', 0, 'ascii'); vp8x.writeUInt32LE(10, 4); vp8x[8] = 0x02;
        vp8x.writeUIntLE(w - 1, 12, 3); vp8x.writeUIntLE(h - 1, 15, 3);
        const anim = Buffer.alloc(14); anim.write('ANIM', 0, 'ascii'); anim.writeUInt32LE(6, 4);
        const anmfHdr = Buffer.alloc(8); anmfHdr.write('ANMF', 0, 'ascii'); anmfHdr.writeUInt32LE(anmfData.length, 4);
        const body = Buffer.concat([vp8x, anim, anmfHdr, anmfData]);
        const riff = Buffer.alloc(12); riff.write('RIFF', 0, 'ascii'); riff.writeUInt32LE(body.length + 4, 4); riff.write('WEBP', 8, 'ascii');
        return Buffer.concat([riff, body]);
    })();
    const oggBuf = (() => {
        const pages = [];
        for (let i = 0; i < 3; i++) {
            const body = i === 0 ? Buffer.from('OpusHead12345678901234567890') : Buffer.alloc(60, 0xaa);
            const hdr = Buffer.alloc(28); hdr.write('OggS', 0, 'ascii'); hdr[26] = 1; hdr[27] = body.length;
            pages.push(hdr, body);
        }
        return Buffer.concat(pages);
    })();
    const pcmBuf = Buffer.alloc(3200);
    for (let i = 0; i < pcmBuf.length; i += 2) pcmBuf.writeInt16LE(Math.round(Math.sin(i * 0.1) * 15000), i);

    const textoSample = '✨ ─── MENU DIKY ─── ✨\nHola 😀 usuario 👨‍👩‍👧‍👦 bandera 🇦🇷\n(╯°□°）╯︵ ┻━┻\nTecla 1️⃣ lista\n\n\n*Saldo:* 5000';

    const cpuStart = process.cpuUsage();
    const workloads = {};

    async function measure(name, iterations, fn) {
        const samples = new Float64Array(iterations);
        // Warmup 5%
        const warm = Math.min(50, Math.max(5, Math.floor(iterations * 0.05)));
        for (let i = 0; i < warm; i++) await fn(i);
        const tAll0 = performance.now();
        for (let i = 0; i < iterations; i++) {
            const t0 = performance.now();
            await fn(i);
            samples[i] = (performance.now() - t0) * 1000; // microseconds
        }
        const totalMs = performance.now() - tAll0;
        trackMem();
        samples.sort();
        const avgUs = (totalMs * 1000) / iterations;
        const p95Us = samples[Math.min(iterations - 1, Math.floor(iterations * 0.95))];
        workloads[name] = {
            iterations,
            totalMs: +totalMs.toFixed(2),
            avgUs: +avgUs.toFixed(2),
            p95Us: +p95Us.toFixed(2)
        };
    }

    await measure('stickerExif', 500, async () => {
        await agregarExifSticker(realWebp, 'pack-bench', 'autor-bench');
    });

    await measure('mediaInspectAndFirstFrame', 5000, () => {
        esWebpAnimado(animWebp);
        esBufferAnimado(animWebp);
        primerFrameWebp(animWebp);
    });

    await measure('textoSanitize', 10000, () => {
        quitarEmojis(textoSample);
    });

    const rl = new RateLimiter();
    await measure('rateLimiter', 50000, (i) => {
        const u = `user_${i % 5000}`;
        rl.check('user:default', u);
        if ((i & 7) === 0) rl.getStatus('user:default', u);
    });

    await measure('stickerAudioPcmOgg', 5000, () => {
        validarOggOpus(oggBuf);
        calcularWaveformDesdePcm(pcmBuf);
    });

    stickerCache.limpiarCacheMemoriaStickers();
    await measure('stickerCacheStore', 4000, async (i) => {
        const key = `v2:imageMessage:i:n:hash_${i % 600}:-`;
        if (i < 600) {
            await stickerCache.guardarStickerCache(key, {
                url: 'https://mmg.whatsapp.net/d/f/x?oe=ffffffff',
                mediaKey: Buffer.alloc(32, 1),
                fileSha256: Buffer.alloc(32, 2),
                fileEncSha256: Buffer.alloc(32, 3),
                fileLength: 2048
            }, null, { conAudio: false });
        } else {
            await stickerCache.obtenerStickerCache(key, null, { conAudio: false });
        }
    });

    const ab = crearPresupuestoCuenta({ now: () => 10_000_000, maxPorMin: 50000, maxPorHora: 500000 });
    await measure('antiBanRing', 20000, (i) => {
        ab.registrarEnvio();
        ab.puedeEnviarAvisoRapido();
        if ((i & 3) === 0) ab.suprimirDespedidas(`g_${i % 200}@g.us`, 5000);
        ab.despedidaSuprimida(`g_${i % 200}@g.us`);
    });

    const botState = {
        isConnected: true, startTime: Date.now() - 10000, instanceId: 'bench',
        juegos: {}, mangaSessions: new Map(), novelaSessions: new Map(),
        mangaMode: new Map(), modoAdmin: {}, antispam: {},
        afkCache: new Map(), silenciados: new Map(), bounties: new Map(), escudos: new Map(),
        cacheTrad: new Map(), mangaInfo: new Map(), groupCache: new Map(), adminCache: new Map(),
        privadoActivo: true, subastas: [], reacciones: false, flash: new Map(), sorteos: new Map()
    };
    const burstCmds = ['!ping', '!menu', '!perfil', '!ppt', '!dados', '!moneda'];
    await measure('commandBurstConcurrent', 3000, async (i) => {
        const c = burstCmds[i % burstCmds.length];
        const msg = { key: { id: `b_${i}`, remoteJid: '120363000000000000@g.us', participant: 'u1@s.whatsapp.net' }, pushName: 'Bench', message: { conversation: c } };
        await handler.handleCommand(c, fakeSock, '120363000000000000@g.us', msg, c === '!ppt' ? ['piedra'] : [], {
            start: c, cmd: c, txt: c, args: c === '!ppt' ? ['piedra'] : [],
            sender: 'u1@s.whatsapp.net', pushName: 'Bench', isGroup: true, isAdmin: true, isGlobalAdmin: true,
            botState, db: mockDb, delay: async () => {}, sockOriginal: fakeSock, msgType: 'conversation'
        });
    });

    // Estabilidad: buffers corruptos / inputs borde no deben crashear
    let stabilityErrors = 0;
    try {
        await agregarExifSticker(Buffer.from('corrupto'));
        primerFrameWebp(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]));
        validarOggOpus(Buffer.alloc(150, 0xff));
        calcularWaveformDesdePcm(Buffer.alloc(10));
        quitarEmojis('');
    } catch (_) {
        stabilityErrors++;
    }

    const cpuDiff = process.cpuUsage(cpuStart);
    trackMem();
    const endMem = process.memoryUsage();
    forceGc();
    const postGcMem = process.memoryUsage();

    console.log = origLog;
    console.warn = origWarn;

    const result = {
        label,
        idleMB: {
            rss: +(idleMem.rss / 1048576).toFixed(2),
            heapUsed: +(idleMem.heapUsed / 1048576).toFixed(2),
            external: +(idleMem.external / 1048576).toFixed(2)
        },
        peakMB: {
            rss: +(peakRss / 1048576).toFixed(2),
            heapUsed: +(peakHeap / 1048576).toFixed(2)
        },
        postGcMB: {
            rss: +(postGcMem.rss / 1048576).toFixed(2),
            heapUsed: +(postGcMem.heapUsed / 1048576).toFixed(2),
            endRss: +(endMem.rss / 1048576).toFixed(2)
        },
        cpuMs: {
            user: +(cpuDiff.user / 1000).toFixed(2),
            system: +(cpuDiff.system / 1000).toFixed(2),
            total: +((cpuDiff.user + cpuDiff.system) / 1000).toFixed(2)
        },
        stabilityErrors,
        workloads
    };
    process.stdout.write(JSON.stringify(result));
}

function runCoordinator() {
    const runOne = (label, target) => {
        const res = spawnSync(process.execPath, ['--expose-gc', __filename, '--worker', label, target], {
            encoding: 'utf8',
            maxBuffer: 10 * 1024 * 1024
        });
        if (res.status !== 0) {
            console.error(`Worker ${label} falló:`, res.stderr || res.stdout);
            process.exit(1);
        }
        return JSON.parse(res.stdout.trim());
    };

    if (!fs.existsSync(ROOT_V3)) {
        const v4 = runOne('v4', ROOT_V4);
        console.log('Modo standalone v4 (copia local v3 ya limpiada):', JSON.stringify({
            idleMB: v4.idleMB,
            peakMB: v4.peakMB,
            cpuMs: v4.cpuMs,
            stabilityErrors: v4.stabilityErrors,
            workloads: v4.workloads
        }, null, 2));
        return;
    }

    const v3 = runOne('v3', ROOT_V3);
    const v4 = runOne('v4', ROOT_V4);

    const pctDiff = (a, b) => a === 0 ? 0 : +(((a - b) / a) * 100).toFixed(1);

    const lines = [
        '# Benchmark Comparativo: v3 (JS Puro) vs v4 (Baileys + Rust N-API)',
        '',
        `**Fecha:** ${new Date().toISOString()}  `,
        `**Runtime:** Node.js ${process.version} (${process.platform} ${process.arch})`,
        '',
        '## 1. Consumo de Memoria (MB) y CPU Total',
        '',
        '| Métrica | v3 (JS) | v4 (Híbrido Rust) | Mejora v4 |',
        '|---|---:|---:|---:|',
        `| RAM RSS en reposo (MB) | ${v3.idleMB.rss} | ${v4.idleMB.rss} | ${pctDiff(v3.idleMB.rss, v4.idleMB.rss)}% |`,
        `| Heap V8 en reposo (MB) | ${v3.idleMB.heapUsed} | ${v4.idleMB.heapUsed} | ${pctDiff(v3.idleMB.heapUsed, v4.idleMB.heapUsed)}% |`,
        `| RAM RSS pico bajo ráfaga (MB) | ${v3.peakMB.rss} | ${v4.peakMB.rss} | ${pctDiff(v3.peakMB.rss, v4.peakMB.rss)}% |`,
        `| Heap V8 pico bajo ráfaga (MB) | ${v3.peakMB.heapUsed} | ${v4.peakMB.heapUsed} | ${pctDiff(v3.peakMB.heapUsed, v4.peakMB.heapUsed)}% |`,
        `| Heap V8 post-GC (MB) | ${v3.postGcMB.heapUsed} | ${v4.postGcMB.heapUsed} | ${pctDiff(v3.postGcMB.heapUsed, v4.postGcMB.heapUsed)}% |`,
        `| CPU Total User+Sys (ms) | ${v3.cpuMs.total} | ${v4.cpuMs.total} | ${pctDiff(v3.cpuMs.total, v4.cpuMs.total)}% |`,
        `| Errores de estabilidad / buffers corruptos | ${v3.stabilityErrors} | ${v4.stabilityErrors} | 0 errores |`,
        '',
        '## 2. Latencia por Carga Simulada (Promedio y p95)',
        '',
        '| Workload | Iteraciones | v3 Total (ms) | v4 Total (ms) | v3 Prom (µs) | v4 Prom (µs) | v3 p95 (µs) | v4 p95 (µs) | Speedup |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
    ];

    for (const k of Object.keys(v3.workloads)) {
        const w3 = v3.workloads[k];
        const w4 = v4.workloads[k];
        const speedup = w4.totalMs > 0 ? (w3.totalMs / w4.totalMs).toFixed(2) + 'x' : 'N/A';
        lines.push(`| ${k} | ${w3.iterations} | ${w3.totalMs} | ${w4.totalMs} | ${w3.avgUs} | ${w4.avgUs} | ${w3.p95Us} | ${w4.p95Us} | ${speedup} |`);
    }

    const md = lines.join('\n') + '\n';
    const outPath = path.join(ROOT_V4, 'docs', 'investigacion', 'benchmark-v3-vs-v4.md');
    fs.writeFileSync(outPath, md, 'utf8');
    fs.writeFileSync(path.join(ROOT_V4, 'docs', 'investigacion', 'benchmark-raw.json'), JSON.stringify({ v3, v4 }, null, 2));
    console.log(md);
}
