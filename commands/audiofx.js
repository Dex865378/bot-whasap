/**
 * 🎙️ EFECTOS DE VOZ PARA NOTAS DE VOZ / AUDIOS (!ardilla, !grave, !robot, !eco, !reversa_audio)
 * Límite estricto de 10 MB y 60s para mantener el uso de RAM muy por debajo de 500 MB.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const MAX_AUDIO_IN_BYTES = 10 * 1024 * 1024;
const FILTROS_VOZ = {
    '!ardilla': 'asetrate=48000*1.45,aresample=48000,atempo=0.92',
    '!grave': 'asetrate=48000*0.72,aresample=48000,atempo=1.15',
    '!robot': 'flanger=delay=4:depth=3:regen=80:speed=4,tremolo=f=30:d=0.85,aresample=48000',
    '!eco': 'aecho=0.8:0.88:220|440:0.45|0.25,aresample=48000',
    '!reversa_audio': 'areverse,aresample=48000'
};

function desarmarAudioMsg(msg) {
    let q = msg?.message || msg;
    for (let i = 0; i < 4 && q; i++) {
        if (q.audioMessage || q.videoMessage) return q;
        q = q.viewOnceMessage?.message
            || q.viewOnceMessageV2?.message
            || q.viewOnceMessageV2Extension?.message
            || q.ephemeralMessage?.message
            || q.documentWithCaptionMessage?.message
            || null;
    }
    return q || {};
}

function extraerObjetivoAudio(msg) {
    const propio = desarmarAudioMsg(msg);
    if (propio?.audioMessage || propio?.videoMessage) {
        return msg;
    }
    const cInfo = propio?.extendedTextMessage?.contextInfo
        || propio?.imageMessage?.contextInfo
        || propio?.videoMessage?.contextInfo
        || msg.message?.extendedTextMessage?.contextInfo;
    const quoted = cInfo?.quotedMessage;
    if (!quoted) return null;
    const qu = desarmarAudioMsg({ message: quoted });
    if (qu?.audioMessage || qu?.videoMessage || (qu?.documentMessage && /^audio\//i.test(qu.documentMessage.mimetype || ''))) {
        return {
            key: {
                remoteJid: msg.key?.remoteJid,
                id: cInfo?.stanzaId || msg.key?.id,
                fromMe: false,
                participant: cInfo?.participant || msg.key?.participant
            },
            message: quoted
        };
    }
    return null;
}

module.exports = {
    name: 'audiofx',
    isMultiple: true,
    names: Object.keys(FILTROS_VOZ),
    async execute(sock, chatId, msg, args, { start, downloadMediaMessage, FFMPEG_PATH }) {
        const cmd = String(start || '').toLowerCase();
        const filtro = FILTROS_VOZ[cmd];
        if (!filtro) return;

        const target = extraerObjetivoAudio(msg);
        if (!target) {
            return sock.sendMessage(chatId, {
                text: `🎙️ Responde a una *nota de voz*, *audio* o *video corto* con *${cmd}*.\nEfectos: !ardilla, !grave, !robot, !eco, !reversa_audio`
            }, { quoted: msg });
        }

        let buf = null;
        try {
            buf = await downloadMediaMessage(target, 'buffer', {});
        } catch (_) {
            return sock.sendMessage(chatId, { text: 'No pude descargar ese audio.' }, { quoted: msg });
        }
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            return sock.sendMessage(chatId, { text: 'No pude descargar ese audio.' }, { quoted: msg });
        }
        if (buf.length > MAX_AUDIO_IN_BYTES) {
            return sock.sendMessage(chatId, { text: 'El audio supera el límite de 10 MB.' }, { quoted: msg });
        }

        const ff = FFMPEG_PATH || 'ffmpeg';
        const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const tmpIn = path.join(os.tmpdir(), `afx_in_${uid}.bin`);
        const tmpOut = path.join(os.tmpdir(), `afx_out_${uid}.ogg`);
        try {
            await fs.promises.writeFile(tmpIn, buf);
            await execFileAsync(ff, [
                '-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1',
                '-i', tmpIn,
                '-vn', '-sn', '-dn', '-map_metadata', '-1', '-t', '60',
                '-af', filtro,
                '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '48k', '-vbr', 'on',
                '-f', 'ogg', '-y', tmpOut
            ], { timeout: 25000, windowsHide: true });

            const outBuf = await fs.promises.readFile(tmpOut);
            if (!outBuf || outBuf.length < 120) {
                return sock.sendMessage(chatId, { text: 'No pude procesar el audio.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, {
                audio: outBuf,
                ptt: true,
                mimetype: 'audio/ogg; codecs=opus'
            }, { quoted: msg });
        } catch (e) {
            return sock.sendMessage(chatId, { text: 'No pude aplicar ese efecto al audio.' }, { quoted: msg });
        } finally {
            await Promise.all([
                fs.promises.unlink(tmpIn).catch(() => { }),
                fs.promises.unlink(tmpOut).catch(() => { })
            ]);
        }
    }
};
