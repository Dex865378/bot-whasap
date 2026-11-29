/**
 * 🧪 Test del sticker con sonido (sin WhatsApp).
 * Uso: node scripts/test-sticker-audio.js
 *
 * Seams:
 *  - enviarStickerConSonido(): el mensaje que se manda por relayMessage lleva
 *    StickerMessage.audioMessage (campo 26) y el AudioMessage se puede decodificar.
 *  - enviarStickerConSonido(): si la subida falla, devuelve null y NO manda nada
 *    (el caller cae al sticker normal).
 *  - extraerAudioSticker(): video con audio -> OGG/Opus; video mudo -> null.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const { proto, getMediaKeys } = require('@whiskeysockets/baileys');
const pkg = require('protobufjs');
const { Reader, Writer } = pkg;
const {
    enviarStickerConSonido,
    prepararAudioParaSticker,
    validarOggOpus,
    calcularWaveformDesdePcm,
    calcularStreamingSidecar,
    dimensionesWebp,
    TAG_AUDIO
} = require('../utils/stickerSonido');
const { extraerAudioSticker } = require('../utils/media');
const { resolverFfmpeg, convertirAWebpBuffer, limpiarTemporalesStickers } = require('../utils/stickerProcessor');
const { StickerPool, signAuth, verifyAuth, encodeFrame, decodeFrame } = require('../utils/stickerPool');
const { execute } = require('../commands/main');

const RAIZ = path.join(__dirname, '..');
const STICKER = path.join(RAIZ, 'sticker_bienvenida.webp');
const FFMPEG = resolverFfmpeg(process.env.FFMPEG_PATH);
const TIENE_FFMPEG = spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status === 0;

function leerAudioDelMensaje(message) {
    const buf = proto.Message.encode(message).finish();
    const r = Reader.create(buf);
    while (r.pos < r.len) {
        const tag = r.uint32();
        if ((tag >>> 3) !== (TAG_AUDIO >>> 3)) { r.skipType(tag & 7); continue; }
        const len = r.uint32();
        const subBuf = r.buf.subarray(r.pos, r.pos + len);
        r.pos += len;
        const sub = Reader.create(subBuf);
        while (sub.pos < sub.len) {
            const t = sub.uint32();
            if ((t >>> 3) !== (TAG_AUDIO >>> 3)) { sub.skipType(t & 7); continue; }
            const l = sub.uint32();
            const audio = proto.Message.AudioMessage.decode(subBuf.subarray(sub.pos, sub.pos + l));
            sub.pos += l;
            return audio;
        }
    }
    return null;
}

function sockFalso({ fallaUpload = false } = {}) {
    const estado = { relay: 0, capturado: null, enviados: [] };
    const sock = {
        user: { id: '123@s.whatsapp.net' },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        waUploadToServer: async () => {
            if (fallaUpload) throw new Error('upload simulado falló');
            return { mediaUrl: 'https://mmg.whatsapp.net/d/fake', directPath: '/v/t62.7118-24/fake' };
        },
        relayMessage: async (jid, message) => {
            estado.relay++;
            estado.capturado = message;
            return 'MSGID';
        },
        sendMessage: async (jid, content, opts) => {
            estado.enviados.push({ jid, content, opts });
            return { key: { id: 'SENDID' } };
        }
    };
    return { sock, estado };
}

(async () => {
    let fallos = 0;
    const probar = async (nombre, fn) => {
        try { await fn(); console.log(`✅ ${nombre}`); }
        catch (e) { fallos++; console.error(`❌ ${nombre}\n   ${e.message}`); }
    };

    await probar('el sticker con audio se serializa con el campo 26', async () => {
        const { sock, estado } = sockFalso();
        const res = await enviarStickerConSonido(sock, '123@s.whatsapp.net', fs.readFileSync(STICKER), Buffer.alloc(4096, 1), null);
        assert.ok(res, 'debe devolver el mensaje generado');
        assert.strictEqual(estado.relay, 1, 'debe llamar relayMessage una vez');
        assert.ok(estado.capturado?.stickerMessage?.audioMessage, 'audioMessage debe seguir pegado antes de serializar');
        const audio = leerAudioDelMensaje(estado.capturado);
        assert.ok(audio, 'el campo 26 debe existir en los bytes');
        assert.strictEqual(audio.ptt, true, 'debe ir marcado como ptt');
        assert.ok(String(audio.mimetype).includes('opus'), 'mimetype debe ser opus');
        assert.ok(audio.url, 'el audio debe tener URL de subida');
    });

    await probar('un sticker entrante con campo 26 recupera el AudioMessage', async () => {
        // El proto estático de rc.9 no conoce el campo 26: al recibir un
        // sticker con sonido real, Message.decode lo descartaba. El wrapper de
        // decode debe reatacharlo sin correrse de offset.
        const entrante = proto.Message.create({
            stickerMessage: {
                url: 'https://mmg/sticker',
                mimetype: 'image/webp',
                audioMessage: {
                    url: 'https://mmg/audio',
                    directPath: '/v/t62/audio',
                    mimetype: 'audio/ogg; codecs=opus',
                    ptt: true,
                    seconds: 6,
                    waveform: Buffer.alloc(64, 9)
                }
            }
        });
        const bytes = proto.Message.encode(entrante).finish();
        const decodificado = proto.Message.decode(bytes);
        assert.ok(decodificado.stickerMessage?.audioMessage, 'audioMessage debe sobrevivir al decode');
        assert.strictEqual(decodificado.stickerMessage.audioMessage.seconds, 6);
        assert.strictEqual(decodificado.stickerMessage.audioMessage.waveform.length, 64);
    });

    await probar('si falla la subida no manda nada y devuelve null', async () => {
        const { sock, estado } = sockFalso({ fallaUpload: true });
        const res = await enviarStickerConSonido(sock, '123@s.whatsapp.net', fs.readFileSync(STICKER), Buffer.alloc(4096, 1), null);
        assert.strictEqual(res, null);
        assert.strictEqual(estado.relay, 0, 'no debe llamar relayMessage');
    });

    await probar('extraerAudioSticker saca Opus de un video con audio y null si es mudo', async () => {
        if (!TIENE_FFMPEG) {
            console.log('   (saltado: ffmpeg no está disponible)');
            return;
        }
        const ffmpeg = FFMPEG;
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-audio-test-'));
        const conAudio = path.join(dir, 'con-audio.mp4');
        const mudo = path.join(dir, 'mudo.mp4');
        try {
            execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', '-y', conAudio], { windowsHide: true });
            execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10', '-t', '1', '-c:v', 'mpeg4', '-y', mudo], { windowsHide: true });
            const audio = await extraerAudioSticker(fs.readFileSync(conAudio), ffmpeg, 10);
            assert.ok(audio && audio.length > 200, 'debe devolver un OGG con datos');
            assert.strictEqual(audio.subarray(0, 4).toString('latin1'), 'OggS', 'debe ser un contenedor OGG');
            const sinAudio = await extraerAudioSticker(fs.readFileSync(mudo), ffmpeg, 10);
            assert.strictEqual(sinAudio, null, 'un video mudo no debe devolver audio');
        } finally {
            for (const f of [conAudio, mudo]) { try { fs.unlinkSync(f); } catch (e) {} }
            try { fs.rmdirSync(dir); } catch (e) {}
        }
    });

    await probar('audio del sticker reintenta con pan cuando el layout es raro (LFE+LFE2)', async () => {
        if (!TIENE_FFMPEG) {
            console.log('   (saltado: ffmpeg no está disponible)');
            return;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-layout-test-'));
        const oggReal = path.join(dir, 'real.ogg');
        try {
            execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', '-y', oggReal], { windowsHide: true });
            const oggBytes = fs.readFileSync(oggReal);
            const pcm = Buffer.alloc(16000, 0); // 1 s a 8 kHz s16le
            const llamadas = [];
            const ejecutar = async (_bin, args) => {
                const texto = args.join(' ');
                llamadas.push(texto);
                if (!texto.includes('pan=mono')) {
                    // Lo que devuelve ffmpeg 9 con esos MP4 de WhatsApp.
                    const err = new Error('Command failed');
                    err.stderr = "[Parsed_aresample_0] [SWR] Input channel layout '2 channels (LFE+LFE2)' is not supported";
                    throw err;
                }
                const salidas = args.reduce((acc, a, i) => (a === '-y' ? acc.concat(args[i + 1]) : acc), []);
                fs.writeFileSync(salidas[0], oggBytes);
                fs.writeFileSync(salidas[1], pcm);
            };
            const audio = await prepararAudioParaSticker(Buffer.from('VIDEO'), FFMPEG, 0, { ejecutar });
            assert.ok(audio && audio.buffer.length === oggBytes.length, 'el reintento debe rescatar el audio');
            assert.strictEqual(audio.waveform.length, 64, 'debe calcular la waveform');
            assert.ok(Math.abs(audio.segundos - 1) < 0.01, 'la duración debe ser la del PCM (1s)');
            assert.strictEqual(llamadas.length, 2, 'un intento normal y un reintento');
            assert.ok(llamadas[0].includes('aresample=48000'), 'el primer intento usa el filtro normal');
            assert.ok(llamadas[1].includes('pan=mono|c0=0.5*c0+0.5*c1,asetpts=PTS-STARTPTS'), 'el reintento mezcla por canal');
            // Un fallo real (no de layout) no debe inventar audio.
            const falla = async () => { throw new Error('ffmpeg roto'); };
            const nulo = await prepararAudioParaSticker(Buffer.from('VIDEO'), FFMPEG, 0, { ejecutar: falla });
            assert.strictEqual(nulo, null, 'si no hay forma de sacar audio devuelve null');
        } finally {
            try { fs.unlinkSync(oggReal); } catch (e) { }
            try { fs.rmdirSync(dir); } catch (e) { }
        }
    });

    // REGRESIÓN del "no pude descargar el archivo, mándalo de nuevo": la media
    // de WhatsApp se bajaba UNA sola vez con 20s fijos. Un video pesado o una
    // URL vencida terminaban en ese aviso aunque un reintento lo rescatara.
    await probar('!s reintenta la descarga y usa reuploadRequest en el segundo intento', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'VIDEO3', fromMe: false },
            message: { videoMessage: { mimetype: 'video/mp4', seconds: 2, fileLength: 1000 } }
        };
        const llamadas = [];
        const sockOriginal = { updateMediaMessage: async () => 'reenviado' };
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg', sockOriginal,
            downloadMediaMessage: async (target, tipo, opciones) => {
                llamadas.push(opciones || {});
                if (llamadas.length === 1) throw new Error('download timeout');
                return Buffer.from('VIDEO');
            },
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => null
        });
        assert.strictEqual(llamadas.length, 2, 'debe reintentar la descarga una vez');
        assert.strictEqual(llamadas[0].reuploadRequest, undefined, 'el primer intento no pide reenvío');
        assert.strictEqual(llamadas[1].reuploadRequest, sockOriginal.updateMediaMessage, 'el reintento pide reenvío a WhatsApp');
        assert.strictEqual(estado.enviados.length, 1, 'el sticker sale igual tras el reintento');

        // Sin sockOriginal el reintento sigue existiendo (no todo caller lo tiene).
        const { sock: sock2, estado: estado2 } = sockFalso();
        let n = 0;
        await execute(sock2, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async () => {
                n++;
                if (n === 1) throw new Error('download timeout');
                return Buffer.from('VIDEO');
            },
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => null
        });
        assert.strictEqual(n, 2, 'reintenta aunque no haya reuploadRequest disponible');
        assert.strictEqual(estado2.enviados.length, 1, 'manda el sticker en el reintento');
    });

    // REGRESIÓN de la lentitud: con la tabla fija el bot arrancaba un perfil de
    // más y reencodeaba casi siempre (2-4s por sticker). El arranque aprende
    // del peso real y la segunda vez cae directo en el perfil que entra.
    await probar('el WebP aprende el peso real y la segunda conversión va en una pasada', async () => {
        const { convertirAWebpBuffer } = require('../utils/stickerProcessor');
        const kbpsReales = { 512: 300, 384: 150, 320: 90, 256: 55, 224: 35, 192: 20 };
        const ejecutarFalso = (llamadas) => async (_bin, args) => {
            if (args[0] === '-version') return { stdout: 'ffmpeg version 9.1', stderr: '' };
            const vf = args[args.indexOf('-vf') + 1] || '';
            const escala = Number((vf.match(/scale=(\d+):/) || [])[1] || 0);
            const salida = args[args.indexOf('-y') + 1];
            llamadas.push(escala);
            // 10s de video con el peso real de ese perfil (sin EXIF: un buffer
            // que no es RIFF se devuelve tal cual y conserva el tamaño).
            fs.writeFileSync(salida, Buffer.alloc(Math.round((kbpsReales[escala] || 20) * 1024 * 10)));
            return { stdout: '', stderr: '' };
        };
        const opciones = {
            ffmpegPath: 'ffmpeg-test-inyectado',
            segundos: 10,
            calidad: 'alta',
            videoThreads: 2,
            maxBytes: 920 * 1024
        };
        const primera = [];
        const r1 = await convertirAWebpBuffer(Buffer.from('VIDEO'), true, { ...opciones, ejecutar: ejecutarFalso(primera) });
        assert.ok(r1 && r1.length <= 920 * 1024, 'la primera conversión debe terminar dentro del tope');
        assert.ok(primera.length > 1, 'la primera vez reencodea porque no conoce el peso real');
        const segunda = [];
        const r2 = await convertirAWebpBuffer(Buffer.from('VIDEO'), true, { ...opciones, ejecutar: ejecutarFalso(segunda) });
        assert.ok(r2 && r2.length <= 920 * 1024, 'la segunda también entra en el tope');
        assert.deepStrictEqual(segunda, [320], 'la segunda arranca directo en 320px: una sola pasada');
    });

    await probar('!s en video adjunta el audio del propio video', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'VIDEO1', fromMe: false },
            message: { videoMessage: { mimetype: 'video/mp4', seconds: 3, fileLength: 1000 } }
        };
        let maxAudio = null;
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async () => Buffer.from('VIDEO'),
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async (buf, ff, max) => { maxAudio = max; return { buffer: Buffer.from('OggSaudio'), segundos: 3, waveform: Buffer.alloc(40, 9) }; }
        });
        assert.strictEqual(estado.relay, 1, 'debe mandar por relayMessage');
        assert.strictEqual(estado.enviados.length, 0, 'no debe mandar además el sticker normal');
        assert.strictEqual(maxAudio, 0, 'el audio acompaña al video completo (0 = sin tope de duración)');
        const audio = leerAudioDelMensaje(estado.capturado);
        assert.ok(audio, 'el mensaje debe llevar el campo 26');
    });

    await probar('!s en imagen con audio citado descarga imagen y audio por separado', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'IMG1', fromMe: false },
            message: {
                imageMessage: {
                    mimetype: 'image/jpeg', caption: '!s',
                    contextInfo: { quotedMessage: { audioMessage: { ptt: true, mimetype: 'audio/ogg; codecs=opus', seconds: 2 } } }
                }
            }
        };
        const descargas = [];
        let entradaSticker = null;
        let entradaAudio = null;
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async (m) => {
                if (m.message?.imageMessage) { descargas.push('imagen'); return Buffer.from('IMAGEN'); }
                if (m.message?.audioMessage) { descargas.push('audio'); return Buffer.from('AUDIO'); }
                throw new Error('descarga inesperada');
            },
            convertirAWebp: async (buf) => { entradaSticker = buf; return fs.readFileSync(STICKER); },
            prepararAudioParaSticker: async (buf) => { entradaAudio = buf; return { buffer: Buffer.from('OggSaudio'), segundos: 3, waveform: Buffer.alloc(40, 9) }; }
        });
        assert.deepStrictEqual(descargas, ['imagen', 'audio'], 'primero la imagen del mensaje, después el audio citado');
        assert.strictEqual(entradaSticker.toString(), 'IMAGEN');
        assert.strictEqual(entradaAudio.toString(), 'AUDIO');
        assert.strictEqual(estado.relay, 1, 'debe mandar el sticker con sonido');
        assert.ok(leerAudioDelMensaje(estado.capturado), 'el mensaje debe llevar el campo 26');
    });

    // Regresión: el camino de imagen no debe cambiar al agregar stickers.
    await probar('imagen + audio citado sigue funcionando (regresión)', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'IMGREGR', fromMe: false },
            message: {
                imageMessage: {
                    mimetype: 'image/jpeg', caption: '!s',
                    contextInfo: {
                        quotedMessage: {
                            audioMessage: { ptt: true, mimetype: 'audio/ogg; codecs=opus', seconds: 2 }
                        }
                    }
                }
            }
        };
        const descargas = [];
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async (m) => {
                if (m.message?.imageMessage) { descargas.push('imagen'); return Buffer.from('IMAGEN'); }
                if (m.message?.audioMessage) { descargas.push('audio'); return Buffer.from('AUDIO'); }
                throw new Error('descarga inesperada');
            },
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => ({ buffer: Buffer.from('OggSaudio'), segundos: 2, waveform: Buffer.alloc(64, 9) })
        });
        assert.deepStrictEqual(descargas, ['imagen', 'audio'], 'mantiene el orden imagen -> audio');
        assert.strictEqual(estado.relay, 1, 'sigue mandando la imagen con sonido');
        assert.strictEqual(estado.enviados.length, 0, 'no debe caer a la ayuda');
        assert.ok(leerAudioDelMensaje(estado.capturado), 'el mensaje debe llevar el campo 26');
    });

    await probar('!s sin audio cae al sticker normal', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'VIDEO2', fromMe: false },
            message: { videoMessage: { mimetype: 'video/mp4', seconds: 2, fileLength: 1000 } }
        };
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async () => Buffer.from('VIDEO'),
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => null
        });
        assert.strictEqual(estado.relay, 0, 'no debe mandar mensaje con audio');
        assert.strictEqual(estado.enviados.length, 1, 'debe mandar el sticker normal');
        assert.ok(estado.enviados[0].content.sticker, 'el fallback es un sticker');
    });

    await probar('!s en imagen no se bloquea por citar un video largo', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'IMG2', fromMe: false },
            message: {
                imageMessage: {
                    mimetype: 'image/jpeg', caption: '!s',
                    contextInfo: { quotedMessage: { videoMessage: { mimetype: 'video/mp4', seconds: 45, fileLength: 999999 } } }
                }
            }
        };
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async () => Buffer.from('IMAGEN'),
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => { throw new Error('no debe extraer audio de un video citado'); }
        });
        assert.strictEqual(estado.enviados.length, 1, 'debe mandar el sticker de la imagen');
        assert.ok(estado.enviados[0].content.sticker, 'no debe responder con el aviso de video largo');
    });

    // REGRESIÓN del "toco el sticker y sale error al reproducir": el
    // audioMessage embebido debe llevar seconds >= 1 y waveform (64 bytes),
    // igual que toda nota de voz de WhatsApp. Antes Baileys dejaba waveform
    // fuera (audio-decode no instalado) y el cliente no reproducía el sonido.
    await probar('audio embebido lleva seconds y waveform reales (regresión tap-error)', async () => {
        if (!TIENE_FFMPEG) {
            console.log('   (saltado: ffmpeg no está disponible)');
            return;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk_reg_'));
        const video = path.join(dir, 'v.mp4');
        execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=256x256:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', '-y', video], { stdio: 'pipe' });
        try {
            const info = await prepararAudioParaSticker(fs.readFileSync(video), FFMPEG, 6);
            assert.ok(info && info.buffer.length > 100, 'extrae OGG');
            assert.ok(info.segundos >= 1 && info.segundos <= 6.5, 'segundos reales, fue ' + info.segundos);
            assert.ok(info.waveform && info.waveform.length === 64, 'waveform 64 bytes (una muestra 0-100 por byte), fue ' + (info.waveform && info.waveform.length));
            assert.ok([...info.waveform].every(v => v >= 0 && v <= 100), 'cada muestra de waveform debe estar entre 0 y 100');
            // E2E: el mensaje final lleva esos campos dentro del campo 26.
            const { sock, estado } = sockFalso();
            await enviarStickerConSonido(sock, '123@s.whatsapp.net', fs.readFileSync(STICKER), info, null, FFMPEG);
            const audio = leerAudioDelMensaje(estado.capturado);
            assert.ok(audio, 'el mensaje lleva el campo 26');
            assert.ok(Number(audio.seconds) >= 1, 'seconds >= 1, fue ' + audio.seconds);
            assert.ok(audio.waveform && audio.waveform.length === 64, 'waveform embebido de 64 bytes');

            // Verificar que audios de hasta 15s (ej. 13s) no se truncan a 6s/10s
            execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '13', '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', '-y', video], { stdio: 'pipe' });
            const info13 = await prepararAudioParaSticker(fs.readFileSync(video), FFMPEG, 15);
            assert.ok(info13 && info13.segundos >= 12 && info13.segundos <= 15.5, 'audio 13s debe conservar >=12s (fue ' + (info13 && info13.segundos) + ')');
            const { sock: sock13, estado: est13 } = sockFalso();
            await enviarStickerConSonido(sock13, '123@s.whatsapp.net', fs.readFileSync(STICKER), info13, null, FFMPEG);
            const audio13 = leerAudioDelMensaje(est13.capturado);
            assert.ok(audio13 && Number(audio13.seconds) >= 12, 'subirYArmarSticker debe preservar seconds >= 12 (fue ' + (audio13 && audio13.seconds) + ')');
        } finally {
            try { fs.unlinkSync(video); } catch (e) {}
            try { fs.rmdirSync(dir); } catch (e) {}
        }
    });

    // REGRESION: video largo ya NO da error, se convierte con los primeros
    // segundos (el -t 6 del encode recorta; antes: 'El video es demasiado largo').
    await probar('!s en video de 45s no da error y lo convierte igual', async () => {
        const { sock, estado } = sockFalso();
        const msg = {
            key: { remoteJid: '123@s.whatsapp.net', id: 'VIDEOLARGO', fromMe: false },
            message: { videoMessage: { mimetype: 'video/mp4', seconds: 45, fileLength: 5000 } }
        };
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg',
            downloadMediaMessage: async () => Buffer.from('VIDEO'),
            convertirAWebp: async () => fs.readFileSync(STICKER),
            prepararAudioParaSticker: async () => ({ buffer: Buffer.from('OggSaudio'), segundos: 6, waveform: Buffer.alloc(64, 9) })
        });
        assert.strictEqual(estado.relay, 1, 'debe mandar el sticker con sonido');
        assert.ok(!estado.enviados.some(m => String(m.content?.text || '').includes('demasiado largo')), 'no debe avisar de video largo');
    });

    await probar('!s sin media no mezcla la ayuda con !sa', async () => {
        const { sock, estado } = sockFalso();
        const msg = { key: { remoteJid: '123@s.whatsapp.net', id: 'SHELP', fromMe: false }, message: { conversation: '!s' } };
        await execute(sock, '123@s.whatsapp.net', msg, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: false, sender: '123@s.whatsapp.net', pushName: 'Test',
            botState: {}, db: {}, FFMPEG_PATH: 'ffmpeg'
        });
        const texto = String(estado.enviados[0]?.content?.text || '');
        assert.ok(texto.includes('!s'), 'la ayuda debe explicar !s');
        assert.ok(!texto.includes('!sa'), 'la ayuda de !s no debe mencionar !sa');
    });

    // REGRESION del 'no se pudo reproducir el sonido': audio mudo mandaba
    // waveform null; ahora lleva una waveform minima plana SIEMPRE.
    await probar('audio mudo lleva waveform plana (no null)', async () => {
        if (!TIENE_FFMPEG) {
            console.log('   (saltado: ffmpeg no está disponible)');
            return;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk_mudo_'));
        const ogg = path.join(dir, 'mudo.ogg');
        execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '2', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', '-y', ogg], { stdio: 'pipe' });
        try {
            const info = await prepararAudioParaSticker(fs.readFileSync(ogg), FFMPEG, 6);
            assert.ok(info && info.buffer.length > 100, 'extrae OGG');
            assert.ok(info.waveform && info.waveform.length === 64, 'waveform de 64 bytes aun siendo mudo, fue ' + (info.waveform && info.waveform.length));
        } finally {
            try { fs.unlinkSync(ogg); } catch (e) {}
            try { fs.rmdirSync(dir); } catch (e) {}
        }
    });

    await probar('sticker anidado en quotedMessage/ephemeral recupera campo 26 al decodificar', async () => {
        const anidado = proto.Message.create({
            ephemeralMessage: {
                message: {
                    extendedTextMessage: {
                        text: 'x'.repeat(200),
                        contextInfo: {
                            quotedMessage: {
                                stickerMessage: {
                                    url: 'https://mmg/s',
                                    mimetype: 'image/webp',
                                    audioMessage: {
                                        url: 'https://mmg/a',
                                        directPath: '/v/t62/a',
                                        mimetype: 'audio/ogg; codecs=opus',
                                        ptt: true,
                                        seconds: 5,
                                        waveform: Buffer.alloc(64, 12)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
        const bytes = proto.Message.encode(anidado).finish();
        const dec = proto.Message.decode(bytes);
        const qStk = dec.ephemeralMessage?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.stickerMessage;
        assert.ok(qStk?.audioMessage, 'audioMessage debe recuperarse dentro de sticker anidado');
        assert.strictEqual(qStk.audioMessage.seconds, 5);
    });

    await probar('campo top-level 134 (audioStickerMessage) se desenvuelve a stickerMessage al decodificar', async () => {
        const innerMsg = proto.Message.encode(proto.Message.create({
            stickerMessage: {
                url: 'https://mmg/s134',
                mimetype: 'image/webp',
                audioMessage: {
                    url: 'https://mmg/a134',
                    directPath: '/v/t62/a134',
                    mimetype: 'audio/ogg; codecs=opus',
                    seconds: 4
                }
            }
        })).finish();
        const fpBytes = Writer.create().uint32((1 << 3) | 2).bytes(innerMsg).finish();
        const topBytes = Writer.create().uint32((134 << 3) | 2).bytes(fpBytes).finish();
        const dec = proto.Message.decode(topBytes);
        assert.ok(dec.stickerMessage, 'debe exponer stickerMessage desde campo 134');
        assert.ok(dec.stickerMessage.audioMessage, 'debe recuperar audioMessage dentro de campo 134');
        assert.strictEqual(dec.stickerMessage.audioMessage.seconds, 4);
    });

    await probar('subida nunca lee el archivo cifrado antes de que Baileys lo termine de escribir', async () => {
        const { sock, estado } = sockFalso();
        let verificaciones = 0;
        sock.waUploadToServer = async (filePath, { fileEncSha256B64 }) => {
            const bytes = fs.readFileSync(filePath);
            const hash = crypto.createHash('sha256').update(bytes).digest('base64');
            assert.strictEqual(hash, fileEncSha256B64, 'el archivo cifrado en disco debe estar completo antes de subirlo');
            verificaciones++;
            return { mediaUrl: 'https://mmg.whatsapp.net/d/ok', directPath: '/v/t62/ok' };
        };
        const stickerBuf = fs.readFileSync(STICKER);
        const audioBuf = Buffer.alloc(15000, 7);
        for (let i = 0; i < 8; i++) {
            const res = await enviarStickerConSonido(sock, '123@s.whatsapp.net', stickerBuf, {
                buffer: audioBuf,
                segundos: 4,
                waveform: Buffer.alloc(64, 25)
            }, null);
            assert.ok(res, 'envio #' + i + ' debe completar');
        }
        assert.strictEqual(verificaciones, 16, 'las 16 subidas deben recibir el archivo cifrado integro');
        assert.strictEqual(estado.relay, 8);
    });

    await probar('stickerMessage y audioMessage llevan metadatos y streamingSidecar validos', async () => {
        const { sock, estado } = sockFalso();
        let ultimoEncAudio = null;
        sock.waUploadToServer = async (filePath, { mediaType }) => {
            if (mediaType === 'audio') ultimoEncAudio = fs.readFileSync(filePath);
            return { mediaUrl: 'https://mmg.whatsapp.net/d/ok', directPath: '/v/t62/ok' };
        };
        const stickerBuf = fs.readFileSync(STICKER);
        const res = await enviarStickerConSonido(sock, '123@s.whatsapp.net', stickerBuf, {
            buffer: Buffer.alloc(4096, 3),
            segundos: 3,
            waveform: Buffer.alloc(64, 42)
        }, null);
        assert.ok(res, 'debe enviar el mensaje');
        const dimsEsperadas = dimensionesWebp(stickerBuf);
        const stk = estado.capturado.stickerMessage;
        assert.strictEqual(stk.width, dimsEsperadas.width, 'width debe coincidir con el WebP');
        assert.strictEqual(stk.height, dimsEsperadas.height, 'height debe coincidir con el WebP');
        assert.strictEqual(stk.isAnimated, false, 'sticker_bienvenida es estatico');
        assert.ok(Number(stk.stickerSentTs) > 0, 'stickerSentTs debe ir presente');
        const audio = leerAudioDelMensaje(estado.capturado);
        assert.ok(audio.streamingSidecar && audio.streamingSidecar.length === 10, 'streamingSidecar de 10 bytes para <64KB');
        const { iv, macKey } = await getMediaKeys(audio.mediaKey, 'audio');
        const esperadoSidecar = crypto.createHmac('sha256', macKey).update(iv).update(ultimoEncAudio).digest().subarray(0, 10);
        assert.deepStrictEqual(Buffer.from(audio.streamingSidecar), esperadoSidecar, 'streamingSidecar debe coincidir con HMAC(macKey, iv + enc)');
    });

    await probar('validarOggOpus rechaza OGG sin frames de audio y acepta OGG/Opus valido', () => {
        assert.strictEqual(typeof validarOggOpus, 'function', 'debe exportar validarOggOpus');
        const crearPaginaOgg = (payload) => {
            const hdr = Buffer.alloc(28, 0);
            hdr.write('OggS', 0, 'latin1');
            hdr[26] = 1;
            hdr[27] = payload.length;
            return Buffer.concat([hdr, payload]);
        };
        const soloCabeceras = Buffer.concat([
            crearPaginaOgg(Buffer.concat([Buffer.from('OpusHead'), Buffer.alloc(30, 0)])),
            crearPaginaOgg(Buffer.concat([Buffer.from('OpusTags'), Buffer.alloc(120, 0)]))
        ]);
        assert.strictEqual(validarOggOpus(soloCabeceras), false, 'OGG sin pagina de audio no es reproducible');
        const valido = Buffer.concat([soloCabeceras, crearPaginaOgg(Buffer.alloc(60, 1))]);
        assert.strictEqual(validarOggOpus(valido), true, 'OGG con 3+ paginas y OpusHead es valido');
        assert.strictEqual(validarOggOpus(valido.subarray(0, valido.length - 5)), false, 'OGG truncado debe rechazarse');
        assert.strictEqual(typeof calcularWaveformDesdePcm, 'function', 'debe exportar calcularWaveformDesdePcm');
        assert.strictEqual(calcularWaveformDesdePcm(Buffer.alloc(100)), null, 'menos de 160 muestras (<20ms) devuelve null');
        const wf = calcularWaveformDesdePcm(Buffer.alloc(3200, 1));
        assert.ok(wf && wf.length === 64, 'devuelve waveform de 64 bytes');
        assert.strictEqual(typeof calcularStreamingSidecar, 'function', 'debe exportar calcularStreamingSidecar');
        assert.strictEqual(typeof dimensionesWebp, 'function', 'debe exportar dimensionesWebp');
    });

    await probar('encodeFrame/decodeFrame sin Base64 y firma HMAC anti-replay', () => {
        const b1 = Buffer.from([1, 2, 3, 4, 5]);
        const b2 = Buffer.from([9, 8, 7]);
        const frame = encodeFrame({ type: 'job', id: 'j1', esVideo: true }, [b1, b2]);
        const dec = decodeFrame(frame);
        assert.strictEqual(dec.meta.id, 'j1');
        assert.deepStrictEqual(Buffer.from(dec.buffers[0]), b1);
        assert.deepStrictEqual(Buffer.from(dec.buffers[1]), b2);

        const now = 1700000000000;
        const secret = 'secreto-test';
        const sig = signAuth(secret, now);
        assert.strictEqual(verifyAuth(secret, now, sig, now + 5000), true);
        assert.strictEqual(verifyAuth(secret, now - 300000, signAuth(secret, now - 300000), now), false, 'firma expirada debe fallar');
        assert.strictEqual(verifyAuth(secret, now, 'deadbeef', now), false, 'firma manipulada debe fallar');
    });

    await probar('StickerPool envia todo a PC cuando esta conectada y hace fallback a Render si PC cae', async () => {
        const secret = 'test-secret-pool';
        let hechosEnLocal = 0;
        const pool = new StickerPool({
            maxLocal: 2,
            maxQueue: 50,
            workerJobTimeoutMs: 5000,
            getSecret: () => secret,
            localRunner: async ({ buffer }) => {
                await new Promise(r => setTimeout(r, 30));
                hechosEnLocal++;
                return { stiker: Buffer.concat([Buffer.from('LOCAL:'), buffer.subarray(0, 4)]), audio: null };
            }
        });
        const srv = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
        pool.attachServer(srv, { wsPath: '/ws/worker' });
        await new Promise(r => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;

        // 1. Conexión no autenticada debe ser rechazada
        await assert.rejects(
            () => new Promise((resolve, reject) => {
                const badWs = new WebSocket(`ws://127.0.0.1:${port}/ws/worker?ts=${Date.now()}&sig=bad`);
                badWs.on('open', () => { badWs.close(); resolve('opened'); });
                badWs.on('error', reject);
                badWs.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
            }),
            /HTTP 401/
        );

        // 2. Worker PC autenticado con concurrencia = 3
        const ts = Date.now();
        const pcWs = new WebSocket(`ws://127.0.0.1:${port}/ws/worker?ts=${ts}&sig=${signAuth(secret, ts)}&name=ryzen&concurrency=3`);
        await new Promise((resolve, reject) => {
            pcWs.on('open', resolve);
            pcWs.on('error', reject);
        });
        pcWs.on('message', async (data, isBinary) => {
            if (!isBinary) return;
            const { meta, buffers } = decodeFrame(data);
            await new Promise(r => setTimeout(r, 15));
            const out = Buffer.concat([Buffer.from('PC:'), buffers[0].subarray(0, 4)]);
            pcWs.send(encodeFrame({ type: 'result', id: meta.id, ok: true, audioSegundos: 0 }, [out, Buffer.alloc(0), Buffer.alloc(0)]), { binary: true });
        });
        await new Promise(r => setTimeout(r, 30));

        // 3. Ráfaga de 14 peticiones -> 100% procesadas en PC sin cargar a Render
        const resultados = await Promise.all(
            Array.from({ length: 14 }, (_, i) => pool.procesarSticker({
                descargarMedia: async () => Buffer.from(`img_${i}_payload`),
                esVideo: false,
                necesitaAudio: false,
                fallbackConvertir: async () => null
            }))
        );
        assert.strictEqual(resultados.filter(r => r.stiker && r.stiker.length > 0).length, 14, 'todos los 14 stickers deben completarse');
        const st = pool.getStats();
        assert.strictEqual(st.donePc, 14, 'con PC conectada todo debe resolverse en la PC');
        assert.strictEqual(st.doneLocal, 0, 'Render no debe procesar FFmpeg mientras PC esta viva');

        // 4. Fallback si PC se cae en mitad del trabajo
        pcWs.removeAllListeners('message');
        pcWs.on('message', () => { pcWs.terminate(); });
        const fallbackRes = await pool.procesarSticker({
            descargarMedia: async () => Buffer.from('cae_pc_123'),
            esVideo: false,
            necesitaAudio: false,
            fallbackConvertir: async () => null
        });
        assert.ok(fallbackRes.stiker && fallbackRes.stiker.toString().startsWith('LOCAL:'), 'si PC cae, Render completa el sticker');
        assert.strictEqual(pool.getStats().fallbacks, 1);

        pool.close();
        await new Promise(r => srv.close(r));
    });

    await probar('job_remote delega descarga y subida a PC y Render solo envia por relayMessage', async () => {
        const secret = 'test-secret-remote';
        const pool = new StickerPool({
            maxLocal: 1,
            maxQueue: 20,
            workerJobTimeoutMs: 5000,
            getSecret: () => secret
        });
        const srv = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
        pool.attachServer(srv, { wsPath: '/ws/worker' });
        await new Promise(r => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;

        const ts = Date.now();
        const pcWs = new WebSocket(`ws://127.0.0.1:${port}/ws/worker?ts=${ts}&sig=${signAuth(secret, ts)}&name=ryzen-full&concurrency=4`);
        await new Promise((resolve, reject) => {
            pcWs.on('open', resolve);
            pcWs.on('error', reject);
        });

        let ultimoTipoRecibido = null;
        pcWs.on('message', (data, isBinary) => {
            if (!isBinary) return;
            const { meta } = decodeFrame(data);
            ultimoTipoRecibido = meta.type;
            const preMsg = proto.Message.StickerMessage.encode(proto.Message.StickerMessage.create({
                url: 'https://mmg.whatsapp.net/pc-uploaded',
                directPath: '/v/t62/pc-uploaded',
                mediaKey: Buffer.alloc(32, 4),
                fileSha256: Buffer.alloc(32, 5),
                fileEncSha256: Buffer.alloc(32, 6),
                mimetype: 'image/webp',
                width: 512,
                height: 512,
                isAnimated: true,
                stickerSentTs: Date.now(),
                audioMessage: {
                    url: 'https://mmg.whatsapp.net/pc-audio',
                    directPath: '/v/t62/pc-audio',
                    mediaKey: Buffer.alloc(32, 7),
                    mimetype: 'audio/ogg; codecs=opus',
                    ptt: true,
                    seconds: 4,
                    waveform: Buffer.alloc(64, 33)
                }
            })).finish();
            pcWs.send(encodeFrame({ type: 'result', id: meta.id, ok: true, preuploaded: true }, [Buffer.from(preMsg)]), { binary: true });
        });
        await new Promise(r => setTimeout(r, 30));

        let descargasRender = 0;
        let conversionesRender = 0;
        let relayCapturado = null;
        const sockMock = {
            user: { id: '521999999@s.whatsapp.net' },
            sendMessage: async () => { throw new Error('no debe usar sendMessage si viene preuploaded'); },
            relayMessage: async (_jid, message) => { relayCapturado = message; return { status: 1 }; }
        };
        const msgMock = {
            key: { remoteJid: 'grp@g.us', id: 'REM1', fromMe: false },
            message: {
                videoMessage: {
                    url: 'https://mmg.whatsapp.net/src-vid',
                    directPath: '/v/t62/src-vid',
                    mediaKey: Buffer.alloc(32, 1),
                    mimetype: 'video/mp4',
                    seconds: 4
                }
            }
        };

        await execute(sockMock, 'grp@g.us', msgMock, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: true, sender: 'u1@s.whatsapp.net', pushName: 'U',
            downloadMediaMessage: async () => { descargasRender++; return Buffer.from('render'); },
            convertirAWebp: async (b) => { conversionesRender++; return b; },
            extraerAudioSticker: async () => null,
            prepararAudioParaSticker: async () => null,
            stickerPool: pool,
            getMediaConn: async () => ({ auth: 'tok', hosts: [{ hostname: 'mmg.whatsapp.net', maxContentLengthBytes: 50000000 }] }),
            sockOriginal: sockMock,
            FFMPEG_PATH: FFMPEG, botState: {}, db: {}
        });

        assert.strictEqual(ultimoTipoRecibido, 'job_remote', 'debe despachar job_remote sin bajar en Render');
        assert.strictEqual(descargasRender, 0, 'Render no debe descargar el video');
        assert.strictEqual(conversionesRender, 0, 'Render no debe convertir en FFmpeg');
        assert.ok(relayCapturado?.stickerMessage?.url === 'https://mmg.whatsapp.net/pc-uploaded', 'Render solo hace relayMessage del sticker pre-subido');
        assert.ok(relayCapturado?.stickerMessage?.audioMessage?.seconds === 4, 'audioMessage campo 26 sobrevive al relayMessage');
        assert.strictEqual(pool.getStats().donePcDirect, 1);

        pool.close();
        await new Promise(r => srv.close(r));
    });

    await probar('!s acepta rafaga simultanea de 15 peticiones de un mismo usuario sin rechazar por cola', async () => {
        const pool = new StickerPool({
            maxLocal: 3,
            maxQueue: 100,
            localRunner: async ({ buffer }) => ({ stiker: Buffer.from('WEBP_OK_' + buffer.toString()), audio: null })
        });
        let cleanupsLlamados = 0;
        const enviados = [];
        const sock = {
            sendMessage: async (_jid, payload) => { enviados.push(payload); return { key: { id: 'k' } }; }
        };
        const trabajos = Array.from({ length: 15 }, (_, i) => execute(sock, 'grp@g.us', {
            key: { id: 'm_' + i },
            message: { imageMessage: { mimetype: 'image/jpeg', caption: '!s' } }
        }, [], {
            start: '!s', cmd: '!s', txt: '!s', isGroup: true, sender: 'u1@s.whatsapp.net', pushName: 'U',
            downloadMediaMessage: async (m) => Buffer.from(m.key.id),
            convertirAWebp: async (b) => b,
            extraerAudioSticker: async () => null,
            prepararAudioParaSticker: async () => null,
            stickerPool: pool,
            limpiarCachePostSticker: async () => { cleanupsLlamados++; },
            FFMPEG_PATH: FFMPEG, botState: {}, db: {}
        }));
        await Promise.all(trabajos);
        const stickersOk = enviados.filter(e => Buffer.isBuffer(e.sticker));
        assert.strictEqual(stickersOk.length, 15, 'ninguno de los 15 !s concurrentes debe ser rechazado');
        assert.strictEqual(cleanupsLlamados, 15, 'debe limpiar cache al terminar cada sticker');
    });

    await probar('limpiarTemporalesStickers borra solo residuos viejos stk_*', async () => {
        const tmpOld = path.join(os.tmpdir(), `stk_test_old_${Date.now()}.bin`);
        const tmpFresh = path.join(os.tmpdir(), `stk_test_fresh_${Date.now()}.bin`);
        fs.writeFileSync(tmpOld, 'x');
        fs.writeFileSync(tmpFresh, 'y');
        const oldDate = new Date(Date.now() - 300000);
        fs.utimesSync(tmpOld, oldDate, oldDate);
        const borrados = await limpiarTemporalesStickers(120000);
        assert.ok(borrados >= 1, 'debe borrar el temporal viejo');
        assert.strictEqual(fs.existsSync(tmpOld), false, 'temporal viejo eliminado');
        assert.strictEqual(fs.existsSync(tmpFresh), true, 'temporal reciente conservado');
        try { fs.unlinkSync(tmpFresh); } catch (_) { }
    });

    await probar('index.js exime !s, !sticker y !sa de cooldowns, antiSpam y semaforo global', () => {
        const idxSrc = fs.readFileSync(path.join(RAIZ, 'index.js'), 'utf8');
        assert.ok(idxSrc.includes("UNLIMITED_STICKER_CMDS = new Set(['!s', '!sticker', '!sa'])"), 'debe definir UNLIMITED_STICKER_CMDS con !sa');
        const heavyMatch = idxSrc.match(/const heavyCmds = \[([^\]]+)\]/);
        assert.ok(heavyMatch && !heavyMatch[1].includes("'!s'") && !heavyMatch[1].includes("'!sticker'") && !heavyMatch[1].includes("'!sa'"), '!s, !sticker y !sa fuera de heavyCmds');
        assert.ok(idxSrc.includes('!esStickerIlimitado'), 'debe eximir !s/!sticker en antiSpam / dupCmd / cooldown global');
        assert.ok(idxSrc.includes('!esStickerCmd'), '!s debe usar carril independiente de adquirirSlotMensaje');
        assert.ok(/const esStickerCmd = \/\^!\(sa\|s\|sticker\)/.test(idxSrc), '!sa también debe usar el carril de stickers');
        assert.ok(idxSrc.includes('cachedGroupMetadata:'), 'makeWASocket debe usar cachedGroupMetadata para evitar query por mensaje');
        assert.ok(idxSrc.includes('tursoAuthFlush'), 'apagar() debe hacer flush de claves Signal en Turso');
    });

    await probar('avisa cuantos segundos faltan, solo del comando usado y sin mezclar !s con !sa', () => {
        const idxSrc = fs.readFileSync(path.join(RAIZ, 'index.js'), 'utf8');
        assert.ok(/STICKER_USER_COOLDOWN_MS\s*=\s*envInt\(\s*['"]STICKER_USER_COOLDOWN_MS['"]\s*,\s*45000/.test(idxSrc), 'cooldown por defecto debe ser 45000 ms (45 s)');
        assert.ok(!/if \(stickerWait > 0\) return;/.test(idxSrc), 'no debe salir en silencio al pegar el cooldown');
        assert.ok(idxSrc.includes('textoAvisoSticker({ comando: start, segundos: stickerWait })'), 'el aviso debe usar el comando real, no un texto fijo');
        assert.ok(idxSrc.includes('enviarAvisoInmediato'), 'el aviso debe salir directo, sin cola ni typing');
        assert.ok(idxSrc.includes('AVISO_STICKER_COOLDOWN_MS'), 'el aviso lleva su propio cooldown corto');
        assert.ok(!idxSrc.includes('comandos de stickers (!s / !sa)'), 'no debe mezclar !s y !sa en el aviso');
        const gate = idxSrc.slice(idxSrc.lastIndexOf('RATE LIMIT DE STICKERS'), idxSrc.indexOf('COOLDOWN GLOBAL (anti-spam'));
        assert.ok(gate.includes('enviarAvisoInmediato'), 'el aviso debe salir directo');
        assert.ok(!gate.includes('enviarConCola'), 'el aviso no debe pasar por la cola con typing');
        assert.ok(!gate.includes("'!s-wait-notice'"), 'el aviso ya no debe compartir la key vieja de 15 s');
    });

    await probar('turso-auth precarga claves Signal en RAM, coalesce escrituras y hace flush batch', async () => {
        const dbMod = require('../database');
        const orig = {
            isConnected: dbMod.isConnected,
            getAuthKey: dbMod.getAuthKey,
            getAuthKeys: dbMod.getAuthKeys,
            getAllAuthKeys: dbMod.getAllAuthKeys,
            saveAuthKey: dbMod.saveAuthKey,
            deleteAuthKey: dbMod.deleteAuthKey,
            saveAuthKeysBatch: dbMod.saveAuthKeysBatch
        };
        try {
            const store = new Map([
                ['creds', JSON.stringify({ me: { id: '1@s.whatsapp.net' } })],
                ['sender-key-memory-g1@g.us', JSON.stringify({ u1: true })]
            ]);
            let getCalls = 0, batchCalls = 0, batchOpsCount = 0;
            dbMod.isConnected = () => true;
            dbMod.getAuthKey = async (id) => store.get(id) || null;
            dbMod.getAllAuthKeys = async () => ({ 'sender-key-memory-g1@g.us': store.get('sender-key-memory-g1@g.us') });
            dbMod.getAuthKeys = async (ids) => { getCalls++; const out = {}; for (const id of ids) if (store.has(id)) out[id] = store.get(id); return out; };
            dbMod.saveAuthKey = async (id, val) => { store.set(id, val); return true; };
            dbMod.deleteAuthKey = async (id) => { store.delete(id); return true; };
            dbMod.saveAuthKeysBatch = async (entries) => {
                batchCalls++;
                batchOpsCount += entries.length;
                for (const e of entries) {
                    if (e.op === 'del') store.delete(e.key);
                    else store.set(e.key, e.val);
                }
                return true;
            };

            const { useTursoAuthState } = require('../turso-auth');
            const auth = await useTursoAuthState();

            // 1. Clave precargada no toca getAuthKeys
            const r1 = await auth.state.keys.get('sender-key-memory', ['g1@g.us']);
            assert.deepStrictEqual(r1['g1@g.us'], { u1: true });
            assert.strictEqual(getCalls, 0, 'clave precargada debe servirse desde RAM');

            // 2. Miss negativo cacheado no repite queries a Turso
            await auth.state.keys.get('session', ['inexistente_0']);
            await auth.state.keys.get('session', ['inexistente_0']);
            assert.strictEqual(getCalls, 1, 'miss repetido debe resolverse desde caché negativa');

            // 3. Multiples mutaciones sobre misma clave se colapsan en 1 op en batch
            for (let i = 0; i < 10; i++) {
                await auth.state.keys.set({ 'sender-key-memory': { 'g1@g.us': { u1: true, step: i } } });
            }
            const rAfter = await auth.state.keys.get('sender-key-memory', ['g1@g.us']);
            assert.strictEqual(rAfter['g1@g.us'].step, 9, 'lectura inmediata tras set devuelve último valor');
            await auth.flush();
            assert.strictEqual(batchCalls, 1, 'flush debe agrupar todas las escrituras en 1 batch HTTP');
            assert.strictEqual(batchOpsCount, 1, '10 cambios de misma clave deben colapsarse a 1 operación');
            assert.strictEqual(JSON.parse(store.get('sender-key-memory-g1@g.us')).step, 9);

            // 4. cancelPending evita que timers diferidos resuciten claves tras nukeSession
            await auth.state.keys.set({ 'sender-key-memory': { 'g1@g.us': { u1: true, step: 99 } } });
            auth.cancelPending();
            store.clear();
            await auth.flush();
            assert.strictEqual(store.size, 0, 'cancelPending debe descartar escrituras pendientes tras reset');
        } finally {
            Object.assign(dbMod, orig);
        }
    });

    await probar('clasificarDesconexionAuth maneja 403/419 con backoff y shouldStop al 5to rechazo', async () => {
        const { clasificarDesconexionAuth } = require('../turso-auth');
        const dr = { loggedOut: 401, forbidden: 403 };
        const d1 = clasificarDesconexionAuth(403, { errores401: 2, errores403: 0 }, dr);
        assert.strictEqual(d1.handled, true);
        assert.strictEqual(d1.shouldReset, false);
        assert.strictEqual(d1.errores403, 1);
        assert.strictEqual(d1.errores401, 0);
        assert.strictEqual(d1.waitMs, 20000);

        const d2 = clasificarDesconexionAuth(403, { errores401: 0, errores403: d1.errores403 }, dr);
        assert.strictEqual(d2.shouldReset, false);
        assert.strictEqual(d2.waitMs, 40000);

        const d3 = clasificarDesconexionAuth(403, { errores401: 0, errores403: d2.errores403 }, dr);
        assert.strictEqual(d3.shouldReset, false, '403 NUNCA debe resetear sesión');
        assert.ok(!d3.shouldStop, 'iteración 3 aún no detiene');
        assert.strictEqual(d3.errores403, 3);

        // Iterar hasta shouldStop
        const d5 = clasificarDesconexionAuth(403, { errores401: 0, errores403: 4 }, dr);
        assert.strictEqual(d5.shouldReset, false);
        assert.strictEqual(d5.shouldStop, true, 'iteración 5+ debe detenerse');

        const otro = clasificarDesconexionAuth(440, { errores401: 2, errores403: 2 }, dr);
        assert.strictEqual(otro.handled, false);
        assert.strictEqual(otro.errores401, 0);
        assert.strictEqual(otro.errores403, 0);
    });

    if (TIENE_FFMPEG) {
        await probar('convertirAWebpBuffer convierte imagen real de forma asincrona con exif', async () => {
            const img = fs.readFileSync(STICKER);
            const out = await convertirAWebpBuffer(img, false, { ffmpegPath: FFMPEG });
            assert.ok(out && out.length > 20, 'debe producir un webp valido');
        });

        await probar('convertirAWebpBuffer convierte video real de 14s a WebP animado (~15 fps, <= 920 KB)', async () => {
            const { esWebpAnimado } = require('../utils/media');
            const { STICKER_MAX_SEGUNDOS, STICKER_VIDEO_FPS, MAX_STICKER_WEBP_BYTES } = require('../utils/stickerProcessor');
            assert.strictEqual(STICKER_MAX_SEGUNDOS, 0, 'sin tope de duración por defecto (0 = video completo)');
            assert.ok(STICKER_VIDEO_FPS >= 15, 'FPS debe ser >= 15');
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-vid-test-'));
            const vidPath = path.join(dir, 'clip.mp4');
            try {
                execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=240x240:rate=30', '-t', '14', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', vidPath], { windowsHide: true });
                const out = await convertirAWebpBuffer(fs.readFileSync(vidPath), true, { ffmpegPath: FFMPEG, videoThreads: 2 });
                assert.ok(out && out.length > 100, 'debe producir WebP animado valido');
                assert.strictEqual(esWebpAnimado(out), true, 'el WebP de video debe conservar animacion');
                assert.ok(out.length <= MAX_STICKER_WEBP_BYTES, `WebP animado 14s no debe exceder tope WhatsApp (${out.length} > ${MAX_STICKER_WEBP_BYTES})`);
                // Verificar duración real (> 11s demuestra que ya no corta a 6s/10s) y frames > 10fps
                const { Image } = require('node-webpmux');
                const webpImg = new Image();
                await webpImg.load(out);
                const frames = webpImg.frames || [];
                const durMs = frames.reduce((s, f) => s + (Number(f.delay) || 0), 0);
                assert.ok(durMs >= 12000 && durMs <= 15500, `duración WebP debe cubrir >12s hasta 15s (fue ${durMs}ms)`);
                const fpsReal = frames.length / (durMs / 1000);
                assert.ok(fpsReal >= 12, `FPS real debe ser fluido (>=12, fue ${fpsReal.toFixed(1)})`);
                // Re-convertir ese mismo WebP animado no debe fallar como "formato raro"
                const reOut = await convertirAWebpBuffer(out, false, { ffmpegPath: FFMPEG });
                assert.ok(reOut && reOut.length > 100 && esWebpAnimado(reOut), 'WebP animado reenviado debe conservarse valido');
            } finally {
                try { fs.unlinkSync(vidPath); } catch (_) { }
                try { fs.rmdirSync(dir); } catch (_) { }
            }
        });
    }

    if (TIENE_FFMPEG) {
        await probar('video de 20s ya no se corta a 15s y sigue entrando en el tope de tamaño', async () => {
            const { convertirAWebpBuffer, MAX_STICKER_WEBP_BYTES } = require('../utils/stickerProcessor');
            const { esWebpAnimado } = require('../utils/media');
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-vid-20-'));
            const vidPath = path.join(dir, 'clip20.mp4');
            try {
                execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=240x240:rate=30', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', vidPath], { windowsHide: true });
                const out = await convertirAWebpBuffer(fs.readFileSync(vidPath), true, { ffmpegPath: FFMPEG, videoThreads: 2, segundos: 20 });
                assert.ok(out && esWebpAnimado(out), 'debe producir WebP animado valido');
                assert.ok(out.length <= MAX_STICKER_WEBP_BYTES, `20s debe caber en el tope de tamaño (${out.length} > ${MAX_STICKER_WEBP_BYTES})`);
                const { Image } = require('node-webpmux');
                const webpImg = new Image();
                await webpImg.load(out);
                const frames = webpImg.frames || [];
                const durMs = frames.reduce((s, f) => s + (Number(f.delay) || 0), 0);
                assert.ok(durMs >= 18000, `el sticker debe conservar los 20s completos (fue ${durMs}ms)`);
            } finally {
                try { fs.unlinkSync(vidPath); } catch (_) { }
                try { fs.rmdirSync(dir); } catch (_) { }
            }
        });
    }

    console.log(fallos === 0 ? '\n🎉 TEST STICKER SONIDO OK' : `\n💥 TEST STICKER SONIDO: ${fallos} fallo(s)`);
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });