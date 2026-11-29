/**
 * 🎵 STICKER CON SONIDO (!sa)
 *
 * Comando separado de !s: !s sigue siendo el sticker maker normal de
 * imagen/video. !sa solo reenvía un sticker que YA trae audio, o explica
 * por qué no se puede pegar audio a un sticker mudo en el mismo mensaje.
 */
const { enviarStickerPreSubido, enviarStickerConSonido } = require('../utils/stickerSonido');
const { STICKER_MAX_SEGUNDOS } = require('../utils/stickerProcessor');

const MAX_STICKER_BYTES = 1.5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MAX_MS = 90000;

function desarmar(mensaje) {
    let actual = mensaje;
    for (let i = 0; i < 4 && actual; i++) {
        if (actual.ephemeralMessage?.message) actual = actual.ephemeralMessage.message;
        else if (actual.viewOnceMessage?.message) actual = actual.viewOnceMessage.message;
        else if (actual.viewOnceMessageV2?.message) actual = actual.viewOnceMessageV2.message;
        else if (actual.viewOnceMessageV2Extension?.message) actual = actual.viewOnceMessageV2Extension.message;
        else if (actual.documentWithCaptionMessage?.message) actual = actual.documentWithCaptionMessage.message;
        else break;
    }
    return actual;
}

function timeoutDescarga(media) {
    const bytes = Number(media?.fileLength) || 0;
    const porPeso = bytes > 0 ? Math.ceil(bytes / (400 * 1024)) * 1000 : 0;
    return Math.min(DOWNLOAD_TIMEOUT_MAX_MS, Math.max(DOWNLOAD_TIMEOUT_MS, 12000 + porPeso));
}

function descargarConTimeout(downloadMediaMessage, target, media, ctx) {
    let timer;
    return Promise.race([
        // El 4º argumento es el contexto de Baileys: si la URL venció (404/410),
        // updateMediaMessage pide el reupload usando la key del sticker citado.
        downloadMediaMessage(target, 'buffer', {}, ctx),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('download timeout')), timeoutDescarga(media));
        })
    ]).finally(() => clearTimeout(timer));
}

function ayuda(sock, chatId, msg, motivo) {
    return sock.sendMessage(chatId, {
        text: `*!sa*\n\n${motivo || 'Responde a un sticker con audio y lo reenvío tal cual.'}`
    }, { quoted: msg });
}

module.exports = {
    name: 'stickerAudio',
    isMultiple: true,
    names: ['!sa'],
    async execute(sock, chatId, msg, args, { downloadMediaMessage, prepararAudioParaSticker, FFMPEG_PATH, sockOriginal }) {
        const propio = desarmar(msg.message);
        const cInfo = propio?.extendedTextMessage?.contextInfo
            || propio?.imageMessage?.contextInfo
            || propio?.videoMessage?.contextInfo
            || propio?.documentMessage?.contextInfo
            || propio?.audioMessage?.contextInfo;
        const citada = desarmar(cInfo?.quotedMessage);
        const sticker = citada?.stickerMessage;
        // La key del TEXTO no es la del sticker citado. Para que
        // downloadMediaMessage pueda refrescar una URL vencida hay que usar
        // el id/participante del mensaje citado, no el de "!sa".
        const keySticker = {
            remoteJid: msg.key?.remoteJid,
            id: cInfo?.stanzaId || msg.key?.id,
            fromMe: false,
            participant: cInfo?.participant || msg.key?.participant
        };
        const sockReal = sockOriginal || sock;
        const ctxDescarga = typeof sockReal?.updateMediaMessage === 'function'
            ? { reuploadRequest: sockReal.updateMediaMessage, logger: sockReal.logger || console }
            : undefined;

        if (!sticker) {
            return ayuda(sock, chatId, msg, 'Responde al sticker que quieres reenviar.');
        }

        const audio = (sticker.audioMessage && (sticker.audioMessage.url || sticker.audioMessage.directPath))
            ? sticker.audioMessage
            : null;
        if (!audio) {
            return ayuda(sock, chatId, msg, 'Ese sticker no trae audio.');
        }

        // 1) Reenvío directo: el sticker ya está subido y su audio va embebido.
        try {
            const envio = await enviarStickerPreSubido(sock, chatId, sticker, msg);
            if (envio) {
                console.log('[SA] Sticker con audio reenviado por relay directo.');
                return;
            }
        } catch (eRelay) {
            console.warn('[SA] No se pudo reenviar el sticker con audio, se reconstruye:', eRelay.message);
        }

        // 2) Fallback: descargar WebP + audio y volver a subirlos juntos.
        let stickerBuf;
        try {
            stickerBuf = await descargarConTimeout(
                downloadMediaMessage,
                { key: keySticker, message: citada },
                sticker,
                ctxDescarga
            );
        } catch (eDesc) {
            console.error('[SA] Descarga del sticker falló:', eDesc.message);
            return ayuda(sock, chatId, msg, 'No pude descargar ese sticker. Mándalo de nuevo.');
        }
        if (!stickerBuf || !stickerBuf.length) {
            return ayuda(sock, chatId, msg, 'No pude descargar ese sticker. Mándalo de nuevo.');
        }
        if (stickerBuf.length > MAX_STICKER_BYTES) {
            return sock.sendMessage(chatId, {
                text: 'Sticker muy pesado (máx. 1.5 MB). Usa uno más liviano.'
            }, { quoted: msg });
        }

        let audioInfo = null;
        try {
            const audioBuf = await descargarConTimeout(
                downloadMediaMessage,
                { key: keySticker, message: { audioMessage: audio } },
                audio,
                ctxDescarga
            );
            if (audioBuf && audioBuf.length && audioBuf.length <= MAX_AUDIO_BYTES) {
                audioInfo = await prepararAudioParaSticker(audioBuf, FFMPEG_PATH, STICKER_MAX_SEGUNDOS);
            } else if (audioBuf && audioBuf.length > MAX_AUDIO_BYTES) {
                console.warn('[SA] Audio mayor a 15MB: se manda el sticker sin sonido.');
            }
        } catch (eAudio) {
            console.warn('[SA] No pude descargar/preparar el audio:', eAudio.message);
        }

        if (audioInfo?.buffer?.length && audioInfo.waveform?.length) {
            const enviado = await enviarStickerConSonido(sock, chatId, stickerBuf, audioInfo, msg, FFMPEG_PATH);
            if (enviado) {
                console.log(`[SA] Sticker reconstruido con sonido (${Math.round(audioInfo.buffer.length / 1024)} KB).`);
                return;
            }
        }

        // 3) Nunca se pierde el sticker: si el sonido falla, sale mudo.
        console.warn('[SA] Se manda el sticker sin sonido tras fallar la reconstrucción.');
        return sock.sendMessage(chatId, { sticker: stickerBuf }, { quoted: msg });
    }
};
