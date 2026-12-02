/**
 * 🧪 Tests del escudo anti-ban rápido para PC (Soluciones 1 + 2 + 3 + 4).
 * Uso: node scripts/test-antiban-rapido.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

(async () => {
    let fallos = 0;
    const probar = async (nombre, fn) => {
        try { await fn(); console.log(`✅ ${nombre}`); }
        catch (e) { fallos++; console.error(`❌ ${nombre}\n   ${e.message}`); }
    };

    const {
        calcularPerfilWarmup,
        calcularTypingMs,
        crearPresupuestoCuenta,
        permitirMensajePrivado,
        escribirPausaAuth,
        leerPausaAuth,
        limpiarPausaAuth
    } = require('../utils/antiBanGuard');
    const { clasificarDesconexionAuth } = require('../turso-auth');
    const { enviarAvisoInmediato } = require('../utils/avisoSticker');
    const settingsCmd = require('../commands/settings');
    const socialCmd = require('../commands/social');

    // --- Solución 1: velocidad ágil pero humana ---
    await probar('calcularTypingMs mantiene respuestas ágiles (450-1950ms normal) y frena en chat lento', () => {
        const corto = calcularTypingMs('ok', { rnd: () => 0 });
        const medio = calcularTypingMs('x'.repeat(180), { rnd: () => 0 });
        const largoMax = calcularTypingMs('x'.repeat(1000), { rnd: () => 0.999 });
        assert.ok(corto >= 450 && corto <= 700, `corto fuera de rango: ${corto}`);
        assert.ok(medio >= 1000 && medio <= 1650, `medio fuera de rango: ${medio}`);
        assert.ok(largoMax <= 2000, `largo normal no debe superar 2s, fue ${largoMax}`);

        const lento = calcularTypingMs('x'.repeat(200), { rnd: () => 0.5, lento: true });
        assert.ok(lento > medio, `en chat lento (${lento}) debe ser más pausado que normal (${medio})`);
    });

    await probar('index.js usa perfil PC ágil (QUEUE_MIN_DELAY_MS=1000, browser acorde al OS, auto-PC stickers)', () => {
        const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
        const m = src.match(/QUEUE_MIN_DELAY_MS\s*=\s*envInt\s*\(\s*['"]PERF_QUEUE_MIN_MS['"]\s*,\s*(\d+)/);
        assert.ok(m && Number(m[1]) >= 900 && Number(m[1]) <= 1200, `QUEUE_MIN_DELAY_MS default debe estar en 900-1200ms, fue ${m && m[1]}`);
        assert.ok(src.includes('calcularTypingMs('), 'procesarColaSalida debe usar calcularTypingMs');
        assert.ok(src.includes("Browsers.windows('Chrome')"), 'en Windows debe presentarse como Chrome en Windows');
        assert.ok(src.includes('ES_ENTORNO_PC'), 'debe detectar entorno PC para usar hilos/paralelismo locales');
    });

    // --- Solución 2: cerrar fugas fuera de cola, DMs fríos, !privado, !kick/!promover/!tag ---
    await probar('permitirMensajePrivado ignora TODO al privado por defecto; solo el número vinculado puede usar !privado', () => {
        assert.strictEqual(permitirMensajePrivado({ isGroup: true, privadoActivo: false }), true);
        assert.strictEqual(permitirMensajePrivado({ isGroup: false, esNumeroVinculado: false, esComandoPrivado: false, privadoActivo: false }), false);
        assert.strictEqual(permitirMensajePrivado({ isGroup: false, esNumeroVinculado: true, esComandoPrivado: false, privadoActivo: false }), false, 'por defecto ignora incluso otros comandos en privado hasta activar !privado on');
        assert.strictEqual(permitirMensajePrivado({ isGroup: false, esNumeroVinculado: false, esComandoPrivado: true, privadoActivo: false }), false, 'ajeno no puede usar !privado');
        assert.strictEqual(permitirMensajePrivado({ isGroup: false, esNumeroVinculado: true, esComandoPrivado: true, privadoActivo: false }), true, 'solo el número vinculado puede ejecutar !privado');
        assert.strictEqual(permitirMensajePrivado({ isGroup: false, esNumeroVinculado: false, esComandoPrivado: false, privadoActivo: true }), true, 'con !privado on activo sí responde al privado');
    });

    await probar('!privado solo responde al número vinculado y alterna botState.privadoActivo', async () => {
        const enviados = [];
        const sock = { sendMessage: async (_jid, c) => { enviados.push(c); } };
        const botState = { privadoActivo: false };
        // Un tercero intenta activarlo: silencio total, estado intacto
        await settingsCmd.execute(sock, 'otro@s.whatsapp.net', { key: { id: 'D1', fromMe: false } }, ['on'], {
            start: '!privado', isGroup: false, isAdmin: false, isGlobalAdmin: true, esNumeroVinculado: false, db: {}, botState
        });
        assert.strictEqual(botState.privadoActivo, false, 'tercero no puede activar privado');
        assert.strictEqual(enviados.length, 0, 'no debe responder nada a un tercero');

        // El número vinculado activa y desactiva
        await settingsCmd.execute(sock, 'bot@s.whatsapp.net', { key: { id: 'D2', fromMe: true } }, ['on'], {
            start: '!privado', isGroup: false, isAdmin: true, isGlobalAdmin: true, esNumeroVinculado: true, db: {}, botState
        });
        assert.strictEqual(botState.privadoActivo, true, 'número vinculado activa privado');
        assert.strictEqual(enviados.length, 1);

        await settingsCmd.execute(sock, 'bot@s.whatsapp.net', { key: { id: 'D3', fromMe: true } }, ['off'], {
            start: '!privado', isGroup: false, isAdmin: true, isGlobalAdmin: true, esNumeroVinculado: true, db: {}, botState
        });
        assert.strictEqual(botState.privadoActivo, false, 'número vinculado desactiva privado');
        assert.strictEqual(enviados.length, 2);
    });

    await probar('index.js enruta bienvenidas, despedidas, subastas, recordatorios y AFK por colaSalida y aplica DM guard', () => {
        const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
        assert.ok(src.includes('ALLOW_PUBLIC_DM'), 'debe soportar ALLOW_PUBLIC_DM');
        assert.ok(src.includes('permitirMensajePrivado('), 'procesarMensaje debe filtrar DMs fríos');
        assert.ok(!src.includes('Promise.allSettled(jids.map(p => enviarBienvenida'), 'bienvenidas no deben dispararse en paralelo fuera de cola');
        assert.ok(!src.includes('Promise.allSettled(jids.map(p => enviarDespedida'), 'despedidas no deben dispararse en paralelo fuera de cola');
        assert.ok(src.includes('despedidaSuprimida('), 'despedirSalidas debe omitirse durante !kick reciente');
        const mAviso = src.match(/AVISO_STICKER_COOLDOWN_MS\s*=\s*envInt\s*\(\s*['"]AVISO_STICKER_COOLDOWN_MS['"]\s*,\s*(\d+)/);
        assert.ok(mAviso && Number(mAviso[1]) >= 10000, `AVISO_STICKER_COOLDOWN_MS debe ser >= 10000ms, fue ${mAviso && mAviso[1]}`);
    });

    await probar('!tag aplica cooldown por grupo para evitar spam de menciones masivas', async () => {
        const enviados = [];
        const sock = {
            groupMetadata: async () => ({ participants: [{ id: '1@s.whatsapp.net' }, { id: '2@s.whatsapp.net' }] }),
            sendMessage: async (_jid, c) => { enviados.push(c); }
        };
        const botState = {};
        const extras = { start: '!tag', isGroup: true, isAdmin: true, isGlobalAdmin: false, db: {}, botState };
        await settingsCmd.execute(sock, 'grp-tag@g.us', { key: { id: 'T1' } }, ['Hola'], extras);
        await settingsCmd.execute(sock, 'grp-tag@g.us', { key: { id: 'T2' } }, ['Otra vez'], extras);
        assert.strictEqual(enviados.length, 2);
        assert.ok(enviados[0].text.includes('*AVISO:* Hola'), 'primer !tag sale normal');
        assert.ok(/Espera|cooldown/i.test(enviados[1].text), 'segundo !tag inmediato debe avisar cooldown');
        assert.strictEqual(enviados[1].mentions, undefined, 'el aviso de cooldown no debe mencionar a todo el grupo');
    });

    await probar('!promover limita a 5 por comando y pausa entre usuarios', async () => {
        const updates = [];
        const pausas = [];
        const sock = {
            groupParticipantsUpdate: async (_c, jids, act) => { updates.push({ jids, act }); },
            sendMessage: async () => {}
        };
        const m = {
            key: { id: 'P1' },
            message: {
                extendedTextMessage: {
                    text: '!promover',
                    contextInfo: { mentionedJid: ['1@s.whatsapp.net', '2@s.whatsapp.net', '3@s.whatsapp.net', '4@s.whatsapp.net', '5@s.whatsapp.net', '6@s.whatsapp.net', '7@s.whatsapp.net'] }
                }
            }
        };
        await socialCmd.execute(sock, 'grp@g.us', m, [], {
            start: '!promover', isGroup: true, isAdmin: true, isGlobalAdmin: false,
            db: {}, botState: {}, delay: async (ms) => { pausas.push(ms); }
        });
        assert.strictEqual(updates.length, 5, 'debe cortar a máximo 5 promociones por comando');
        assert.strictEqual(pausas.length, 4, 'debe pausar entre cada cambio de rol');
        assert.ok(pausas.every(ms => ms >= 1500), 'cada pausa debe ser >= 1500ms');
    });

    // --- Solución 3: presupuesto global + warm-up ---
    await probar('calcularPerfilWarmup escala progresivamente días 1-3, 4-7 y 8+', () => {
        const base = Date.UTC(2026, 11, 1, 12, 0, 0);
        const d1 = calcularPerfilWarmup({ warmupStartDate: '2026-12-01', now: base });
        const d5 = calcularPerfilWarmup({ warmupStartDate: '2026-12-01', now: base + 4 * 86400000 });
        const d10 = calcularPerfilWarmup({ warmupStartDate: '2026-12-01', now: base + 9 * 86400000 });
        assert.strictEqual(d1.fase, 'warmup_inicio');
        assert.strictEqual(d5.fase, 'warmup_medio');
        assert.strictEqual(d10.fase, 'normal');
        assert.ok(d1.maxPorMin < d5.maxPorMin && d5.maxPorMin < d10.maxPorMin, 'topes por minuto deben subir con los días');
        assert.ok(d1.maxKick < d5.maxKick && d5.maxKick < d10.maxKick, 'tope !kick debe subir con los días');
    });

    await probar('presupuesto de cuenta deja ir rápido en uso normal y frena al saturar ventana de 1 min', async () => {
        let t = 10000;
        const sleeps = [];
        const guard = crearPresupuestoCuenta({
            now: () => t,
            sleep: async (ms) => { sleeps.push(ms); t += ms; },
            maxPorMin: 5,
            maxPorHora: 100
        });
        // Primeros 3 envíos (<70% de 5): 0 freno
        for (let i = 0; i < 3; i++) {
            await guard.esperarTurno();
            guard.registrarEnvio();
        }
        assert.strictEqual(sleeps.length, 0, 'por debajo del 70% no debe agregar freno');
        // 4to y 5to (>=70%): micro-freno suave; 6to (>=100%): espera liberación de ventana
        await guard.esperarTurno(); guard.registrarEnvio();
        await guard.esperarTurno(); guard.registrarEnvio();
        assert.strictEqual(guard.puedeEnviarAvisoRapido(), false, 'al saturar cupo bloquea avisos rápidos extra');
        await guard.esperarTurno(); guard.registrarEnvio();
        const st = guard.getStats();
        assert.ok(st.frenosSuaves >= 1, 'debe registrar freno suave');
        assert.ok(st.frenosDuros >= 1, 'debe registrar freno duro al alcanzar el cupo');
        assert.ok(sleeps.some(ms => ms >= 10000), 'el freno duro debe esperar a que venza la ventana');
    });

    await probar('enviarAvisoInmediato se omite cuando antiBanGuard está saturado', async () => {
        let envios = 0;
        const sock = { sendMessage: async () => { envios++; } };
        const guardSaturado = { puedeEnviarAvisoRapido: () => false };
        const ok = await enviarAvisoInmediato(sock, '123@g.us', {}, 'Espera 10s.', { antiBanGuard: guardSaturado });
        assert.strictEqual(ok, false);
        assert.strictEqual(envios, 0);
    });

    // --- Solución 4: cortafuegos 405 + archivo .auth_paused + watchdog ---
    await probar('clasificarDesconexionAuth frena 405 con backoff y shouldStop sin borrar sesión', () => {
        let c = { errores401: 0, errores403: 0 };
        for (let i = 1; i <= 4; i++) {
            const r = clasificarDesconexionAuth(405, c, { loggedOut: 401, forbidden: 403 });
            assert.strictEqual(r.handled, true, `405 intento ${i} debe ser manejado`);
            assert.strictEqual(r.shouldReset, false, '405 nunca debe borrar sesión');
            assert.strictEqual(r.shouldStop, false, `405 intento ${i} aún no detiene`);
            assert.ok(r.waitMs >= 20000, `405 debe aplicar backoff >=20s, fue ${r.waitMs}`);
            c = { errores401: r.errores401, errores403: r.errores403 };
        }
        const r5 = clasificarDesconexionAuth(405, c, { loggedOut: 401, forbidden: 403 });
        assert.strictEqual(r5.shouldStop, true, '405 al 5to intento debe activar shouldStop');
        assert.strictEqual(r5.shouldReset, false);
    });

    await probar('archivo bandera .auth_paused se escribe, lee y limpia correctamente', () => {
        const tmp = path.join(os.tmpdir(), `diky_auth_paused_${Date.now()}.json`);
        try {
            assert.strictEqual(leerPausaAuth(tmp), null);
            escribirPausaAuth(tmp, { code: 403, reason: 'forbidden/403' });
            const leido = leerPausaAuth(tmp);
            assert.ok(leido && leido.code === 403 && leido.reason === 'forbidden/403');
            limpiarPausaAuth(tmp);
            assert.strictEqual(leerPausaAuth(tmp), null);
        } finally {
            try { fs.unlinkSync(tmp); } catch (_) { }
        }
    });

    await probar('supervisor.ps1 y watchdog.ps1 respetan .auth_paused y authPaused para no reiniciar en bucle', () => {
        const supPath = 'C:\\Users\\Dex\\.diky\\supervisor.ps1';
        const wdPath = 'C:\\Users\\Dex\\.diky\\watchdog.ps1';
        if (fs.existsSync(supPath)) {
            const sup = fs.readFileSync(supPath, 'utf8');
            assert.ok(sup.includes('.auth_paused'), 'supervisor.ps1 debe comprobar .auth_paused antes de relanzar');
        }
        if (fs.existsSync(wdPath)) {
            const wd = fs.readFileSync(wdPath, 'utf8');
            assert.ok(wd.includes('.auth_paused') && wd.includes('authPaused'), 'watchdog.ps1 debe respetar .auth_paused y /health.authPaused');
        }
    });

    await probar('index.js responde ACK a stanzas <status> (Baileys #2858), ignora associatedChildMessage y desenvuelve mensajes efímeros/deviceSent', () => {
        const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
        assert.ok(src.includes("sock.ws.on('CB:status'"), 'debe registrar handler CB:status para evitar bloqueo de cola');
        assert.ok(src.includes('construirAckStatus(') && src.includes('sock.sendNode('), 'debe enviar <ack class="status"> via sock.sendNode');
        assert.ok(src.includes('IGNORED_WRAPPER_TYPES') && src.includes("'associatedChildMessage'"), 'debe ignorar associatedChildMessage para no duplicar !s');
        assert.ok(src.includes('ephemeralMessage') && src.includes('deviceSentMessage'), 'debe desenvolver ephemeralMessage y deviceSentMessage');
    });

    await probar('!s ignora duplicados en vuelo del mismo video/imagen y evita doble envío mudo tras timeout', async () => {
        const mainCmd = require('../commands/main');
        const mainSrc = fs.readFileSync(path.join(ROOT, 'commands', 'main.js'), 'utf8');
        const sonidoSrc = fs.readFileSync(path.join(ROOT, 'utils', 'stickerSonido.js'), 'utf8');
        assert.ok(mainSrc.includes('stickersEnProceso') && mainSrc.includes('__envioIncierto'), 'main.js debe deduplicar en vuelo y respetar __envioIncierto');
        assert.ok(sonidoSrc.includes('__envioIncierto'), 'stickerSonido.js debe marcar timeouts como __envioIncierto');

        let descargas = 0;
        let enviados = 0;
        let liberarDescarga;
        const espera = new Promise((r) => { liberarDescarga = r; });
        const fakeSha = Buffer.from('dup-test-video-sha256-1234567890');
        const makeMsg = (id) => ({
            key: { id, remoteJid: 'grp-dup@g.us', fromMe: false },
            message: {
                imageMessage: {
                    caption: '!s',
                    fileSha256: fakeSha,
                    url: 'https://mmg.whatsapp.net/test',
                    mediaKey: Buffer.alloc(32, 1)
                }
            }
        });
        const sock = {
            sendMessage: async (_jid, content) => {
                if (content?.sticker) enviados++;
                return { message: { stickerMessage: { url: 'https://mmg.whatsapp.net/s?oe=ffffffff' } } };
            }
        };
        const extras = {
            start: '!s', cmd: '!s', txt: '!s', isGroup: true, sender: 'u@s.whatsapp.net', pushName: 'U',
            downloadMediaMessage: async () => { descargas++; await espera; return Buffer.from('img'); },
            convertirAWebp: async () => Buffer.from('RIFF....WEBP'),
            botState: { startTime: Date.now() },
            db: { getStickerCache: async () => null, saveStickerCache: async () => true, deleteStickerCache: async () => true }
        };
        const p1 = mainCmd.execute(sock, 'grp-dup@g.us', makeMsg('M1'), [], extras);
        await new Promise((r) => setTimeout(r, 20));
        // Llega una segunda copia del mismo archivo mientras p1 sigue descargando/convirtiendo
        await mainCmd.execute(sock, 'grp-dup@g.us', makeMsg('M2'), [], extras);
        liberarDescarga();
        await p1;
        assert.strictEqual(descargas, 1, `solo debía descargar 1 vez, descargó ${descargas}`);
        assert.strictEqual(enviados, 1, `solo debía enviar 1 sticker, envió ${enviados}`);
    });

    console.log(fallos === 0 ? '\n🎉 TEST ANTIBAN RAPIDO OK' : `\n💥 TEST ANTIBAN RAPIDO: ${fallos} fallo(s)`);
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
