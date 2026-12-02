/**
 * 🎨 EFECTOS DE IMAGEN / STICKER Y COMPRESOR ANIMADO EN RUST
 *
 * Usa diky_core (fast_image_resize + image + resvg + rayon + webp) sin FFmpeg.
 */
'use strict';

const { NOMBRE_PACK, AUTOR_PACK } = require('../utils/stickerExif');
const { esWebpAnimado } = require('../utils/media');
const { native: rust } = require('../utils/rustBridge');

const EFECTOS_VALIDOS = new Set([
    'invertir', 'gris', 'sepia', 'pixel', 'blur', 'espejo', 'rotar', 'circulo', 'deepfry', 'meme'
]);

const ALIAS_EFECTO = {
    invert: 'invertir',
    negativo: 'invertir',
    gray: 'gris',
    bn: 'gris',
    bw: 'gris',
    vintage: 'sepia',
    pixelar: 'pixel',
    desenfocar: 'blur',
    mirror: 'espejo',
    flip: 'espejo',
    rotate: 'rotar',
    circular: 'circulo',
    circle: 'circulo',
    contraste: 'deepfry',
    frito: 'deepfry'
};

function desarmarMedia(msg) {
    let q = msg?.message || msg;
    for (let i = 0; i < 4 && q; i++) {
        if (q.imageMessage || q.stickerMessage) return q;
        q = q.viewOnceMessage?.message
            || q.viewOnceMessageV2?.message
            || q.viewOnceMessageV2Extension?.message
            || q.ephemeralMessage?.message
            || q.documentWithCaptionMessage?.message
            || null;
    }
    return q || {};
}

function extraerObjetivoMedia(msg) {
    const propio = desarmarMedia(msg);
    if (propio?.imageMessage) {
        return { target: msg, esSticker: false, label: 'imageMessage' };
    }
    if (propio?.stickerMessage) {
        return { target: msg, esSticker: true, label: 'stickerMessage' };
    }

    const cInfo = propio?.extendedTextMessage?.contextInfo
        || propio?.imageMessage?.contextInfo
        || propio?.videoMessage?.contextInfo
        || propio?.documentMessage?.contextInfo
        || msg.message?.extendedTextMessage?.contextInfo;
    const quoted = cInfo?.quotedMessage;
    if (!quoted) return null;

    const qUnwrapped = desarmarMedia({ message: quoted });
    const qTarget = {
        key: {
            remoteJid: msg.key?.remoteJid,
            id: cInfo?.stanzaId || msg.key?.id,
            fromMe: false,
            participant: cInfo?.participant || msg.key?.participant
        },
        message: quoted
    };

    if (qUnwrapped?.imageMessage) {
        return { target: qTarget, esSticker: false, label: 'imageMessage' };
    }
    if (qUnwrapped?.stickerMessage) {
        return { target: qTarget, esSticker: true, label: 'stickerMessage' };
    }
    if (qUnwrapped?.documentMessage && /^image\//i.test(qUnwrapped.documentMessage.mimetype || '')) {
        return { target: qTarget, esSticker: false, label: 'documentMessage' };
    }
    return null;
}

function normalizarEfecto(raw) {
    const k = String(raw || '').trim().toLowerCase();
    const mapped = ALIAS_EFECTO[k] || k;
    return EFECTOS_VALIDOS.has(mapped) ? mapped : null;
}

function textoAyudaEfectos() {
    return [
        '*EFECTOS EN RUST (IMAGENES Y STICKERS)*',
        'Responde a una imagen o sticker (incluso animado) con:',
        '- `!invertir`, `!gris`, `!sepia`, `!pixel`, `!blur`',
        '- `!espejo`, `!rotar`, `!circulo`, `!deepfry`',
        '- `!meme <arriba> | <abajo>`',
        '- `!efecto <nombre> [sticker]` (ej: `!efecto pixel sticker`)',
        '- `!optimizar` (comprime stickers animados por debajo de 490 KB)'
    ].join('\n');
}

module.exports = {
    name: 'efectos',
    isMultiple: true,
    names: [
        '!efecto', '!efectos', '!invertir', '!pixel', '!blur', '!gris',
        '!sepia', '!espejo', '!rotar', '!circulo', '!deepfry', '!meme', '!optimizar'
    ],
    async execute(sock, chatId, msg, args, { start, downloadMediaMessage }) {
        const cmd = String(start || '').toLowerCase();

        if (cmd === '!efectos' || (cmd === '!efecto' && args.length === 0)) {
            return sock.sendMessage(chatId, { text: textoAyudaEfectos() }, { quoted: msg });
        }

        const obj = extraerObjetivoMedia(msg);
        if (!obj) {
            return sock.sendMessage(chatId, {
                text: `Responde a una *imagen* o *sticker* para aplicar ${cmd}.\nEscribe *!efectos* para ver los disponibles.`
            }, { quoted: msg });
        }

        let buf = null;
        try {
            buf = await downloadMediaMessage(obj.target, 'buffer', {});
        } catch (e) {
            return sock.sendMessage(chatId, { text: 'No pude descargar la imagen o el sticker.' }, { quoted: msg });
        }
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            return sock.sendMessage(chatId, { text: 'No pude descargar la imagen o el sticker.' }, { quoted: msg });
        }

        if (cmd === '!optimizar') {
            if (!rust || typeof rust.optimizarWebpAnimadoAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const objetivoBytes = Math.min(900 * 1024, Math.max(120 * 1024, (parseInt(args[0], 10) || 490) * 1024));
            const opt = await rust.optimizarWebpAnimadoAsync(buf, objetivoBytes, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
            if (!Buffer.isBuffer(opt) || opt.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude optimizar ese archivo.' }, { quoted: msg });
            }
            const kbAntes = Math.max(1, Math.round(buf.length / 1024));
            const kbDespues = Math.max(1, Math.round(opt.length / 1024));
            if (obj.esSticker || esWebpAnimado(opt)) {
                await sock.sendMessage(chatId, { sticker: opt }, { quoted: msg });
                return sock.sendMessage(chatId, {
                    text: `Sticker optimizado en Rust: ${kbAntes} KB -> ${kbDespues} KB`
                }, { quoted: msg });
            }
            return sock.sendMessage(chatId, {
                image: opt,
                caption: `Optimizado: ${kbAntes} KB -> ${kbDespues} KB`
            }, { quoted: msg });
        }

        let efecto = null;
        let topText = '';
        let bottomText = '';
        let salirComoSticker = obj.esSticker;

        if (cmd === '!efecto') {
            efecto = normalizarEfecto(args[0]);
            if (!efecto) {
                return sock.sendMessage(chatId, { text: textoAyudaEfectos() }, { quoted: msg });
            }
            const resto = args.slice(1);
            if (resto.length && ['sticker', 's', 'stiker'].includes(resto[resto.length - 1].toLowerCase())) {
                salirComoSticker = true;
                resto.pop();
            } else if (resto.length && ['foto', 'img', 'imagen', 'png'].includes(resto[resto.length - 1].toLowerCase())) {
                salirComoSticker = false;
                resto.pop();
            }
            if (efecto === 'meme') {
                const rawMeme = resto.join(' ').trim();
                const partes = rawMeme.split('|');
                if (partes.length >= 2) {
                    topText = partes[0].trim();
                    bottomText = partes.slice(1).join(' ').trim();
                } else {
                    bottomText = rawMeme;
                }
            }
        } else {
            efecto = normalizarEfecto(cmd.slice(1));
            const argsCopia = [...args];
            if (efecto !== 'meme' && argsCopia.length) {
                const last = argsCopia[argsCopia.length - 1].toLowerCase();
                if (['sticker', 's', 'stiker'].includes(last)) salirComoSticker = true;
                else if (['foto', 'img', 'imagen', 'png'].includes(last)) salirComoSticker = false;
            }
            if (efecto === 'meme') {
                if (argsCopia.length && ['sticker', 's', 'stiker'].includes(argsCopia[argsCopia.length - 1].toLowerCase())) {
                    salirComoSticker = true;
                    argsCopia.pop();
                }
                const rawMeme = argsCopia.join(' ').trim();
                if (!rawMeme) {
                    return sock.sendMessage(chatId, {
                        text: 'Escribe el texto del meme. Ej: *!meme Arriba | Abajo* o *!meme Texto*'
                    }, { quoted: msg });
                }
                const partes = rawMeme.split('|');
                if (partes.length >= 2) {
                    topText = partes[0].trim();
                    bottomText = partes.slice(1).join(' ').trim();
                } else {
                    bottomText = rawMeme;
                }
            }
        }

        if (!efecto || !rust || typeof rust.aplicarEfectoImagenAsync !== 'function') {
            return sock.sendMessage(chatId, { text: 'No pude aplicar ese efecto.' }, { quoted: msg });
        }

        const out = await rust.aplicarEfectoImagenAsync(
            buf,
            efecto,
            topText,
            bottomText,
            salirComoSticker,
            NOMBRE_PACK,
            AUTOR_PACK
        ).catch(() => null);

        if (!Buffer.isBuffer(out) || out.length === 0) {
            return sock.sendMessage(chatId, { text: 'No pude procesar esa imagen o sticker.' }, { quoted: msg });
        }

        if (salirComoSticker) {
            return sock.sendMessage(chatId, { sticker: out }, { quoted: msg });
        }
        return sock.sendMessage(chatId, {
            image: out,
            caption: `Efecto *${efecto}* aplicado.`
        }, { quoted: msg });
    }
};
