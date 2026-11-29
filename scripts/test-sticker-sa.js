/**
 * 🧪 Test del comando !sa (sticker con audio), separado de !s.
 * Uso: node scripts/test-sticker-sa.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { proto } = require('@whiskeysockets/baileys');
const { Reader } = require('protobufjs');
const { execute } = require('../commands/stickerAudio');
const { TAG_AUDIO } = require('../utils/stickerSonido');

const STICKER = path.join(__dirname, '..', 'sticker_bienvenida.webp');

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

function sockFalso({ fallaUpload = false, fallaPrimerRelay = false } = {}) {
    const estado = { relay: 0, intentosRelay: 0, capturado: null, enviados: [] };
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        logger: { info() { }, warn() { }, error() { }, debug() { } },
        waUploadToServer: async () => {
            if (fallaUpload) throw new Error('upload roto');
            return { mediaUrl: 'https://mmg.whatsapp.net/d/fake', directPath: '/v/t62.7118-24/fake' };
        },
        relayMessage: async (_jid, message) => {
            estado.intentosRelay++;
            if (fallaPrimerRelay && estado.intentosRelay === 1) throw new Error('relay caído');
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

function stickerMsg({ conAudio = true } = {}) {
    const sticker = {
        url: 'https://mmg.whatsapp.net/stk-sa',
        directPath: '/v/t62/stk-sa',
        mediaKey: Buffer.alloc(32, 1),
        fileSha256: Buffer.alloc(32, 2),
        fileEncSha256: Buffer.alloc(32, 3),
        fileLength: 2048,
        mimetype: 'image/webp'
    };
    if (conAudio) {
        sticker.audioMessage = {
            url: 'https://mmg.whatsapp.net/stk-sa-audio',
            directPath: '/v/t62/stk-sa-audio',
            mediaKey: Buffer.alloc(32, 4),
            fileSha256: Buffer.alloc(32, 5),
            fileEncSha256: Buffer.alloc(32, 6),
            fileLength: 4096,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            seconds: 4
        };
    }
    return {
        key: { remoteJid: '123@s.whatsapp.net', id: 'SA-' + (conAudio ? 'AUDIO' : 'MUDO'), fromMe: false },
        message: {
            extendedTextMessage: {
                text: '!sa',
                contextInfo: { stanzaId: 'QUOTED', participant: '123@s.whatsapp.net', quotedMessage: { stickerMessage: sticker } }
            }
        }
    };
}

(async () => {
    let fallos = 0;
    const probar = async (nombre, fn) => {
        try { await fn(); console.log(`✅ ${nombre}`); }
        catch (e) { fallos++; console.error(`❌ ${nombre}\n   ${e.message}`); }
    };

    await probar('!sa reenvía un sticker con audio por relay y conserva el campo 26', async () => {
        const { sock, estado } = sockFalso();
        let descargas = 0;
        await execute(sock, '123@s.whatsapp.net', stickerMsg(), [], {
            downloadMediaMessage: async () => { descargas++; return Buffer.from('NO'); },
            prepararAudioParaSticker: async () => { throw new Error('no debe preparar audio en relay directo'); },
            FFMPEG_PATH: 'ffmpeg'
        });
        assert.strictEqual(descargas, 0, 'el relay directo no descarga');
        assert.strictEqual(estado.relay, 1, 'debe reenviar una vez');
        assert.strictEqual(estado.enviados.length, 0, 'no debe mandar un sticker nuevo');
        const audio = leerAudioDelMensaje(estado.capturado);
        assert.ok(audio, 'el audio debe viajar en el sticker');
        assert.strictEqual(Number(audio.seconds), 4);
    });

    await probar('!sa con un sticker mudo explica y no descarga ni reenvía', async () => {
        const { sock, estado } = sockFalso();
        let descargas = 0;
        await execute(sock, '123@s.whatsapp.net', stickerMsg({ conAudio: false }), [], {
            downloadMediaMessage: async () => { descargas++; return Buffer.from('NO'); },
            prepararAudioParaSticker: async () => { throw new Error('no debe preparar'); },
            FFMPEG_PATH: 'ffmpeg'
        });
        assert.strictEqual(estado.relay, 0, 'no debe reenviar');
        assert.strictEqual(descargas, 0, 'no debe descargar');
        assert.strictEqual(estado.enviados.length, 1, 'debe responder ayuda');
        assert.ok(/no trae audio/i.test(String(estado.enviados[0].content.text)), 'debe decir que no trae audio');
    });

    await probar('!sa sin sticker citado explica el uso', async () => {
        const { sock, estado } = sockFalso();
        const msg = { key: { remoteJid: '123@s.whatsapp.net', id: 'SA-SIN', fromMe: false }, message: { conversation: '!sa' } };
        await execute(sock, '123@s.whatsapp.net', msg, [], { FFMPEG_PATH: 'ffmpeg' });
        assert.strictEqual(estado.relay, 0);
        assert.strictEqual(estado.enviados.length, 1);
        const texto = String(estado.enviados[0].content.text);
        assert.ok(texto.includes('!sa'), 'la ayuda debe mencionar !sa');
        assert.ok(!/!s\b(?!a)/.test(texto), 'la ayuda de !sa no debe mandar a usar !s');
    });

    await probar('si falla el relay directo, !sa reconstruye y conserva el audio', async () => {
        const { sock, estado } = sockFalso({ fallaPrimerRelay: true });
        let descargas = 0;
        const claves = [];
        await execute(sock, '123@s.whatsapp.net', stickerMsg(), [], {
            downloadMediaMessage: async (target) => {
                descargas++;
                claves.push(target.key);
                return target.message?.stickerMessage ? fs.readFileSync(STICKER) : Buffer.alloc(4096, 9);
            },
            prepararAudioParaSticker: async () => ({ buffer: Buffer.alloc(4096, 7), segundos: 4, waveform: Buffer.alloc(64, 8) }),
            FFMPEG_PATH: 'ffmpeg'
        });
        assert.strictEqual(descargas, 2, 'debe descargar sticker + audio');
        assert.ok(claves.every(k => k.id === 'QUOTED'), 'la descarga debe usar la key del sticker citado, no la del texto !sa');
        assert.strictEqual(estado.intentosRelay, 2, 'primer relay falla y el segundo sale');
        assert.strictEqual(estado.relay, 1, 'solo un envío exitoso');
        assert.ok(leerAudioDelMensaje(estado.capturado), 'el fallback debe conservar el audio');
    });

    await probar('el cargador de comandos registra !sa (sin esto el bot no responde)', () => {
        const { loadCommands, commands } = require('../commandHandler');
        loadCommands();
        assert.ok(commands.has('!sa'), '!sa debe quedar registrado en el Map de comandos');
    });

    await probar('index.js registra !sa en el gate de stickers y en comandos válidos', async () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
        assert.ok(/UNLIMITED_STICKER_CMDS\s*=\s*new Set\(\[\s*'!s'\s*,\s*'!sticker'\s*,\s*'!sa'\s*\]\)/.test(src), '!sa debe estar en UNLIMITED_STICKER_CMDS');
        const lista = src.match(/const comandosValidos = \[([\s\S]*?)\];/);
        assert.ok(lista && lista[1].includes("'!sa'"), '!sa debe estar en comandosValidos');
    });

    await probar('si la URL del sticker venció, !sa pide reupload con la key citada', async () => {
        const { sock, estado } = sockFalso({ fallaPrimerRelay: true });
        let refrescos = 0;
        let primeraDescarga = true;
        sock.updateMediaMessage = async (target) => { refrescos++; return target; };
        await execute(sock, '123@s.whatsapp.net', stickerMsg(), [], {
            downloadMediaMessage: async (target, _tipo, _opts, ctx) => {
                if (primeraDescarga) {
                    primeraDescarga = false;
                    await ctx.reuploadRequest(target);
                }
                return target.message?.stickerMessage ? fs.readFileSync(STICKER) : Buffer.alloc(4096, 9);
            },
            prepararAudioParaSticker: async () => ({ buffer: Buffer.alloc(4096, 7), segundos: 4, waveform: Buffer.alloc(64, 8) }),
            FFMPEG_PATH: 'ffmpeg'
        });
        assert.strictEqual(refrescos, 1, 'debe pedir un solo reupload');
        assert.strictEqual(estado.relay, 1, 'el reintento debe mandar el sticker');
        assert.ok(leerAudioDelMensaje(estado.capturado), 'el reupload no debe perder el audio');
    });

    await probar('si falla la subida del fallback, !sa manda el sticker mudo una sola vez', async () => {
        const { sock, estado } = sockFalso({ fallaPrimerRelay: true, fallaUpload: true });
        await execute(sock, '123@s.whatsapp.net', stickerMsg(), [], {
            downloadMediaMessage: async (target) => target.message?.stickerMessage ? fs.readFileSync(STICKER) : Buffer.alloc(4096, 9),
            prepararAudioParaSticker: async () => ({ buffer: Buffer.alloc(4096, 7), segundos: 4, waveform: Buffer.alloc(64, 8) }),
            FFMPEG_PATH: 'ffmpeg'
        });
        assert.strictEqual(estado.relay, 0, 'no debe contar un relay exitoso');
        assert.strictEqual(estado.enviados.length, 1, 'debe mandar exactamente el sticker mudo');
        assert.ok(estado.enviados[0].content.sticker, 'debe ser un sticker');
        assert.ok(!estado.enviados[0].content.text, 'no debe mandar ayuda si rescató el sticker');
    });

    if (fallos) {
        console.error(`\n❌ ${fallos} test(s) de !sa fallaron`);
        process.exit(1);
    }
    console.log('\n🎉 TEST STICKER !sa OK');
})();
