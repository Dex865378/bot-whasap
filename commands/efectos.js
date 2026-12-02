/**
 * 🎨 EFECTOS, STICKERS ANIMADOS, WANTED, MARCOS, COLLAGE, QUOTE Y PDF EN RUST
 *
 * Usa diky_core (fast_image_resize + image + resvg + lopdf + rayon + webp) con uso acotado de RAM.
 */
'use strict';

const axios = require('axios');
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

// Sesiones acotadas para !collage (2-4 fotos) y !topdf (1-10 fotos) — máx ~20 MB total
const SESIONES_MEDIA = new Map();
const MAX_SESIONES_MEDIA = 20;
const TTL_SESION_MEDIA_MS = 90 * 1000;
const MAX_IMG_BYTES = 5 * 1024 * 1024;

function limpiarSesionesViejas() {
    const ahora = Date.now();
    for (const [k, v] of SESIONES_MEDIA) {
        if (ahora - v.ts > TTL_SESION_MEDIA_MS) SESIONES_MEDIA.delete(k);
    }
    while (SESIONES_MEDIA.size > MAX_SESIONES_MEDIA) {
        SESIONES_MEDIA.delete(SESIONES_MEDIA.keys().next().value);
    }
}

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

function extraerTextoDeMensaje(m) {
    if (!m) return '';
    return (
        m.conversation
        || m.extendedTextMessage?.text
        || m.imageMessage?.caption
        || m.videoMessage?.caption
        || m.documentMessage?.caption
        || ''
    ).trim();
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
        '*EFECTOS Y STUDIO EN RUST (IMAGENES Y STICKERS)*',
        'Responde a una imagen o sticker (incluso animado) con:',
        '- `!invertir`, `!gris`, `!sepia`, `!pixel`, `!blur`',
        '- `!espejo`, `!rotar`, `!circulo`, `!deepfry`',
        '- `!meme <arriba> | <abajo>`',
        '- `!reversa`, `!rapido`, `!lento` (stickers animados)',
        '- `!stexto <texto>` (sticker animado de texto)',
        '- `!wanted [@user]` / `!marco [neon|polaroid|oro]`',
        '- `!quote` / `!cita` (sticker de mensaje citado)',
        '- `!collage` / `!topdf` (1 foto o varias seguidas y `crear`)',
        '- `!optimizar [kb]` (comprime stickers animados < 490 KB)'
    ].join('\n');
}

module.exports = {
    name: 'efectos',
    isMultiple: true,
    names: [
        '!efecto', '!efectos', '!invertir', '!pixel', '!blur', '!gris',
        '!sepia', '!espejo', '!rotar', '!circulo', '!deepfry', '!meme', '!optimizar',
        '!stexto', '!wanted', '!marco', '!collage', '!reversa', '!rapido', '!lento',
        '!topdf', '!quote', '!cita'
    ],
    async execute(sock, chatId, msg, args, { start, sender, pushName, db, downloadMediaMessage }) {
        const cmd = String(start || '').toLowerCase();

        if (cmd === '!efectos' || (cmd === '!efecto' && args.length === 0)) {
            return sock.sendMessage(chatId, { text: textoAyudaEfectos() }, { quoted: msg });
        }

        // #1 Sticker animado de texto en Rust
        if (cmd === '!stexto') {
            const txt = args.join(' ').trim();
            if (!txt) return sock.sendMessage(chatId, { text: '✨ Uso: *!stexto <texto>*' }, { quoted: msg });
            if (!rust || typeof rust.stickerTextoAnimadoAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const estilo = (args[0] || '').toLowerCase() === 'fijo' ? 'fijo' : 'neon';
            const textoFinal = estilo === 'fijo' ? args.slice(1).join(' ').trim() : txt;
            const out = await rust.stickerTextoAnimadoAsync(textoFinal || txt, estilo, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
            if (!Buffer.isBuffer(out) || out.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude generar el sticker animado.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, { sticker: out }, { quoted: msg });
        }

        // #24 Sticker estilo WhatsApp Quote (!quote / !cita)
        if (cmd === '!quote' || cmd === '!cita') {
            const cInfo = msg.message?.extendedTextMessage?.contextInfo
                || msg.message?.imageMessage?.contextInfo
                || msg.message?.videoMessage?.contextInfo;
            const quoted = cInfo?.quotedMessage;
            const textoCita = quoted ? extraerTextoDeMensaje(desarmarMedia({ message: quoted })) || extraerTextoDeMensaje(quoted) : args.join(' ').trim();
            if (!textoCita) {
                return sock.sendMessage(chatId, { text: '💬 Responde a un mensaje de texto con *!quote* o escribe *!quote <texto>*.' }, { quoted: msg });
            }
            const autorJid = cInfo?.participant || sender;
            let nombreAutor = '';
            if (!quoted || autorJid === sender) nombreAutor = pushName || '';
            if (!nombreAutor && db && typeof db.obtenerUsuario === 'function') {
                const u = await db.obtenerUsuario(autorJid).catch(() => null);
                nombreAutor = u?.nombre_wa || u?.nombre || '';
            }
            if (!nombreAutor) nombreAutor = String(autorJid || 'Usuario').split('@')[0];
            if (!rust || typeof rust.renderQuoteStickerAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const out = await rust.renderQuoteStickerAsync(nombreAutor, textoCita, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
            if (!Buffer.isBuffer(out) || out.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude crear el sticker de cita.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, { sticker: out }, { quoted: msg });
        }

        // #3 Cartel WANTED / SE BUSCA
        if (cmd === '!wanted') {
            if (!rust || typeof rust.renderWantedCardAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const ment = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
            const objMedia = extraerObjetivoMedia(msg);
            const targetId = ment[0] || (objMedia ? (msg.message?.extendedTextMessage?.contextInfo?.participant || sender) : sender);
            let photoBuf = null;
            if (objMedia) {
                try { photoBuf = await downloadMediaMessage(objMedia.target, 'buffer', {}); } catch (_) { }
            }
            if (!photoBuf && typeof sock.profilePictureUrl === 'function') {
                try {
                    const url = await sock.profilePictureUrl(targetId, 'image').catch(() => null);
                    if (url && /^https?:\/\//i.test(url)) {
                        const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 5000, maxContentLength: 2 * 1024 * 1024 });
                        if (res?.data) photoBuf = Buffer.from(res.data);
                    }
                } catch (_) { }
            }
            const u = db && typeof db.obtenerUsuario === 'function' ? await db.obtenerUsuario(targetId).catch(() => null) : null;
            const nombre = String(u?.nombre_wa || u?.nombre || (targetId === sender ? pushName : '') || String(targetId).split('@')[0]);
            const bountyNum = Number(u?.recompensa) > 0 ? Number(u.recompensa) : Math.max(5000, (Number(u?.nivel) || 1) * 1500);
            const png = await rust.renderWantedCardAsync(photoBuf || Buffer.alloc(0), nombre, bountyNum.toLocaleString('es-ES')).catch(() => null);
            if (!Buffer.isBuffer(png) || png.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude generar el cartel WANTED.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, {
                image: png,
                caption: `🤠 *SE BUSCA:* @${String(targetId).split('@')[0]} — Recompensa: *${bountyNum.toLocaleString('es-ES')}* diky`,
                mentions: [targetId]
            }, { quoted: msg });
        }

        // #4 Collage (2-4 fotos) y #23 PDF multi-foto (!topdf)
        if (cmd === '!collage' || cmd === '!topdf') {
            limpiarSesionesViejas();
            const key = `${cmd}:${chatId}:${sender}`;
            const sub = (args[0] || '').toLowerCase();

            if (sub === 'cancelar' || sub === 'limpiar') {
                SESIONES_MEDIA.delete(key);
                return sock.sendMessage(chatId, { text: `Sesión de *${cmd}* cancelada.` }, { quoted: msg });
            }

            const objMedia = extraerObjetivoMedia(msg);
            let ses = SESIONES_MEDIA.get(key) || { items: [], ts: Date.now() };
            ses.ts = Date.now();

            if (objMedia) {
                let buf = null;
                try { buf = await downloadMediaMessage(objMedia.target, 'buffer', {}); } catch (_) { }
                if (!Buffer.isBuffer(buf) || buf.length === 0) {
                    return sock.sendMessage(chatId, { text: 'No pude descargar esa imagen.' }, { quoted: msg });
                }
                if (buf.length > MAX_IMG_BYTES) {
                    return sock.sendMessage(chatId, { text: 'Imagen muy pesada (máx. 5 MB por foto).' }, { quoted: msg });
                }
                const limite = cmd === '!collage' ? 4 : 10;
                if (ses.items.length >= limite) ses.items.shift();
                ses.items.push(buf);
                SESIONES_MEDIA.set(key, ses);

                // En !topdf, si no dice "agregar", y es la primera foto sin subcomando 'mas'/'add', genera directo 1 página si viene con 'ya'/'crear' o espera? Mejor:
                // - Si pone !topdf crear -> genera con las acumuladas
                // - Si manda !topdf con 1 foto y NO había sesión previa y args pide 'ya'/'solo', o si es !topdf con foto y no hay más -> espera: para UX inmediata, si escribe `!topdf` sobre 1 foto (sin `agregar`/`mas`), genera el PDF de esa foto directo; si quiere varias usa `!topdf mas` y luego `!topdf crear`!
                if (cmd === '!topdf' && sub !== 'mas' && sub !== 'add' && sub !== 'agregar' && ses.items.length === 1) {
                    SESIONES_MEDIA.delete(key);
                    const pdfBuf = await rust.ensamblarPdfAsync(ses.items).catch(() => null);
                    if (!Buffer.isBuffer(pdfBuf) || pdfBuf.length === 0) {
                        return sock.sendMessage(chatId, { text: 'No pude generar el PDF.' }, { quoted: msg });
                    }
                    return sock.sendMessage(chatId, {
                        document: pdfBuf,
                        mimetype: 'application/pdf',
                        fileName: `diky_${Date.now()}.pdf`
                    }, { quoted: msg });
                }

                if (cmd === '!collage' && ses.items.length < 2) {
                    return sock.sendMessage(chatId, {
                        text: `🖼️ Foto *1/4* guardada para *!collage*. Envía/cita otra foto con *!collage* (de 2 a 4 fotos) y luego escribe *!collage crear* (o *!collage sticker*).`
                    }, { quoted: msg });
                }

                if (cmd === '!collage' && sub !== 'mas' && sub !== 'add' && ses.items.length >= 2) {
                    // Si ya juntó >=2 fotos y no dijo 'mas', crea al instante si puso crear/sticker o si llegó a 4
                    if (sub === 'crear' || sub === 'sticker' || ses.items.length === 4) {
                        SESIONES_MEDIA.delete(key);
                        const asSticker = sub === 'sticker' || args.includes('sticker');
                        const out = await rust.crearCollageAsync(ses.items, asSticker, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
                        if (!Buffer.isBuffer(out) || out.length === 0) {
                            return sock.sendMessage(chatId, { text: 'No pude armar el collage.' }, { quoted: msg });
                        }
                        return asSticker
                            ? sock.sendMessage(chatId, { sticker: out }, { quoted: msg })
                            : sock.sendMessage(chatId, { image: out, caption: `🖼️ Collage de ${ses.items.length} imágenes listo.` }, { quoted: msg });
                    }
                    return sock.sendMessage(chatId, {
                        text: `🖼️ Llevas *${ses.items.length}/4* fotos. Escribe *!collage crear* (o *!collage sticker*) para terminarlo, o agrega otra.`
                    }, { quoted: msg });
                }

                return sock.sendMessage(chatId, {
                    text: `📄 Página *${ses.items.length}/10* guardada. Agrega otra con *${cmd} mas* o escribe *${cmd} crear*.`
                }, { quoted: msg });
            }

            // Sin imagen adjunta ni citada: intentar cerrar sesión existente
            if (cmd === '!collage' && ses.items.length >= 2) {
                SESIONES_MEDIA.delete(key);
                const asSticker = sub === 'sticker' || args.includes('sticker');
                const out = await rust.crearCollageAsync(ses.items, asSticker, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
                if (!Buffer.isBuffer(out) || out.length === 0) {
                    return sock.sendMessage(chatId, { text: 'No pude armar el collage.' }, { quoted: msg });
                }
                return asSticker
                    ? sock.sendMessage(chatId, { sticker: out }, { quoted: msg })
                    : sock.sendMessage(chatId, { image: out, caption: `🖼️ Collage de ${ses.items.length} imágenes listo.` }, { quoted: msg });
            }
            if (cmd === '!topdf' && ses.items.length >= 1) {
                SESIONES_MEDIA.delete(key);
                const pdfBuf = await rust.ensamblarPdfAsync(ses.items).catch(() => null);
                if (!Buffer.isBuffer(pdfBuf) || pdfBuf.length === 0) {
                    return sock.sendMessage(chatId, { text: 'No pude generar el PDF.' }, { quoted: msg });
                }
                return sock.sendMessage(chatId, {
                    document: pdfBuf,
                    mimetype: 'application/pdf',
                    fileName: `diky_${Date.now()}.pdf`
                }, { quoted: msg });
            }

            return sock.sendMessage(chatId, {
                text: cmd === '!collage'
                    ? '🖼️ Responde a 2–4 fotos con *!collage* una por una y al final escribe *!collage crear*.'
                    : '📄 Responde a una imagen con *!topdf* (o varias con *!topdf mas* y luego *!topdf crear*).'
            }, { quoted: msg });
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

        // #3 Marco decorativo sobre foto/sticker
        if (cmd === '!marco') {
            if (!rust || typeof rust.renderMarcoCardAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const estRaw = (args[0] || 'neon').toLowerCase();
            const estilo = ['neon', 'polaroid', 'oro', 'gold'].includes(estRaw) ? estRaw : 'neon';
            const tituloArgs = ['neon', 'polaroid', 'oro', 'gold'].includes(estRaw) ? args.slice(1) : args;
            const titulo = tituloArgs.join(' ').trim() || pushName || 'DIKY STUDIO';
            const png = await rust.renderMarcoCardAsync(buf, estilo, titulo).catch(() => null);
            if (!Buffer.isBuffer(png) || png.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude aplicar el marco a esa imagen.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, { image: png, caption: `🖼️ Marco *${estilo}* aplicado.` }, { quoted: msg });
        }

        // #5 Reversa / velocidad sobre stickers animados
        if (['!reversa', '!rapido', '!lento'].includes(cmd)) {
            if (!esWebpAnimado(buf)) {
                return sock.sendMessage(chatId, { text: `🎞️ *${cmd}* funciona sobre un *sticker animado* (WebP con movimiento).` }, { quoted: msg });
            }
            if (!rust || typeof rust.transformarWebpAnimadoAsync !== 'function') {
                return sock.sendMessage(chatId, { text: 'Motor Rust no disponible.' }, { quoted: msg });
            }
            const modo = cmd.slice(1);
            const out = await rust.transformarWebpAnimadoAsync(buf, modo, NOMBRE_PACK, AUTOR_PACK).catch(() => null);
            if (!Buffer.isBuffer(out) || out.length === 0) {
                return sock.sendMessage(chatId, { text: 'No pude transformar ese sticker animado.' }, { quoted: msg });
            }
            return sock.sendMessage(chatId, { sticker: out }, { quoted: msg });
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
