/**
 * 🎞️ DETECCIÓN DE FORMATO DE MEDIA
 * Identifica el formato real de un buffer por su firma (magic bytes), sin
 * depender del mime que reporte WhatsApp ni de la extensión del archivo.
 * Se usa para elegir la ruta correcta de ffmpeg sin convertir dos veces.
 */
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { native: rust } = require('./rustBridge');

const execFileAsync = promisify(execFile);

function inspeccionarMedia(buffer, comoVideo = false) {
    if (rust && typeof rust.inspeccionarMedia === 'function' && Buffer.isBuffer(buffer)) {
        return rust.inspeccionarMedia(buffer, !!comoVideo);
    }
    const gif = esGif(buffer);
    const webp = esWebp(buffer);
    const webpAnim = esWebpAnimado(buffer);
    const mp4 = esMp4(buffer);
    return {
        esGif: gif,
        esWebp: webp,
        esWebpAnimado: webpAnim,
        esMp4: mp4,
        esAnimado: gif || webpAnim || mp4,
        width: 0,
        height: 0,
        ext: !comoVideo ? 'png' : (gif ? 'gif' : (webp ? 'webp' : 'mp4'))
    };
}

function esGif(buffer) {
    return !!buffer && buffer.length > 3 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46; // GIF8
}

function esWebp(buffer) {
    if (!buffer || buffer.length < 12) return false;
    return buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
        buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
}

// Un WebP animado lleva el chunk 'ANIM' en la cabecera (después de VP8X).
function esWebpAnimado(buffer) {
    if (!esWebp(buffer)) return false;
    return buffer.subarray(0, Math.min(buffer.length, 64)).includes('ANIM');
}

function esMp4(buffer) {
    return !!buffer && buffer.length > 12 &&
        buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70;
}

function esBufferAnimado(buffer) {
    return esGif(buffer) || esWebpAnimado(buffer) || esMp4(buffer);
}

// --- WebP animado → primer frame como WebP FIJO ---
// Ninguna versión de ffmpeg (5.1, 6.0, 7.0) sabe decodificar WebP animado, y
// dwebp tampoco. Pero cada frame de la animación es un WebP normal dentro del
// contenedor RIFF: se extrae el primero y se reempaqueta como archivo fijo,
// que sí se puede pasar por ffmpeg. Sin librerías ni binarios extra.
function chunksWebp(buffer, desde = 0) {
    const out = [];
    let off = desde;
    while (off + 8 <= buffer.length) {
        const id = buffer.toString('latin1', off, off + 4);
        const size = buffer.readUInt32LE(off + 4);
        const start = off + 8;
        if (size < 0 || start + size > buffer.length) break;
        out.push({ id, size, data: buffer.subarray(start, start + size) });
        off = start + size + (size % 2); // los chunks van alineados a 2 bytes
    }
    return out;
}

function primerFrameWebp(buffer) {
    if (rust && typeof rust.primerFrameWebp === 'function' && Buffer.isBuffer(buffer)) {
        return rust.primerFrameWebp(buffer);
    }
    if (!buffer || buffer.length < 20) return null;
    if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
    const anmf = chunksWebp(buffer, 12).find(c => c.id === 'ANMF');
    if (!anmf || anmf.data.length < 17) return null;
    const d = anmf.data;
    const ancho = d.readUIntLE(6, 3) + 1;
    const alto = d.readUIntLE(9, 3) + 1;
    const frame = d.subarray(16); // salta la cabecera de 16 bytes del ANMF
    const tieneAlpha = chunksWebp(frame, 0).some(c => c.id === 'ALPH');
    const partes = [];
    if (tieneAlpha) {
        // Sin VP8X, los decodificadores ignoran el canal alfa del frame.
        const vp8x = Buffer.alloc(18);
        vp8x.write('VP8X', 0, 'latin1');
        vp8x.writeUInt32LE(10, 4);
        vp8x[8] = 0x10; // flag de alpha
        vp8x.writeUIntLE(ancho - 1, 12, 3);
        vp8x.writeUIntLE(alto - 1, 15, 3);
        partes.push(vp8x);
    }
    partes.push(frame);
    const cuerpo = Buffer.concat(partes);
    const cabecera = Buffer.alloc(12);
    cabecera.write('RIFF', 0, 'latin1');
    cabecera.writeUInt32LE(cuerpo.length + 4, 4);
    cabecera.write('WEBP', 8, 'latin1');
    return Buffer.concat([cabecera, cuerpo]);
}

// Extensión con la que conviene guardar el temporal para que el demuxer de
// ffmpeg no tenga que adivinar. `comoVideo` = ruta animada.
function extParaBuffer(buffer, comoVideo) {
    if (!comoVideo) return 'png';
    if (esGif(buffer)) return 'gif';
    if (esWebp(buffer)) return 'webp';
    return 'mp4';
}

// --- Audio para sticker con sonido ---
// Extrae la primera pista de audio y la normaliza a OGG/Opus mono, que es lo
// que WhatsApp usa para las notas de voz y para el audio del sticker.
// `maxSegundos` 0 = sin tope (audio completo). Si el video no tiene audio,
// ffmpeg falla y se devuelve null: el caller manda el sticker normal.
//
// Reintento con `pan`: algunos MP4 de WhatsApp declaran el layout de audio
// "2 channels (LFE+LFE2)", que swresample rechaza; al pasar a mono aborta con
// "Input channel layout ... is not supported" y el sticker salía mudo.
async function extraerAudioSticker(buffer, ffmpegPath = 'ffmpeg', maxSegundos = 0, opciones = {}) {
    const ejecutar = typeof opciones.ejecutar === 'function' ? opciones.ejecutar : execFileAsync;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
    const pedido = Number(maxSegundos);
    const tope = Number.isFinite(pedido) && pedido > 0 ? Math.min(600, Math.floor(pedido)) : 0;
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpIn = path.join(os.tmpdir(), `stk_audio_in_${uid}.bin`);
    const tmpOut = path.join(os.tmpdir(), `stk_audio_out_${uid}.ogg`);
    fs.writeFileSync(tmpIn, buffer);
    try {
        // -map 0:a:0? no falla si no hay audio, pero el muxer sí se queja
        // porque no queda ningún stream; el catch lo convierte en null.
        const args = (af) => [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1',
            '-i', tmpIn,
            '-vn', '-map', '0:a:0?',
            ...(af ? ['-af', af, '-ac', '1', '-ar', '48000'] : ['-ac', '1', '-ar', '48000']),
            '-c:a', 'libopus', '-b:a', '32k', '-application', 'audio',
            ...(tope > 0 ? ['-t', String(tope)] : []),
            '-f', 'ogg', '-y', tmpOut
        ];
        const opcionesEjecucion = { timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024 };
        try {
            await ejecutar(ffmpegPath, args(null), opcionesEjecucion);
        } catch (e) {
            await ejecutar(ffmpegPath, args('pan=mono|c0=0.5*c0+0.5*c1,asetpts=PTS-STARTPTS'), opcionesEjecucion);
        }
        const salida = fs.readFileSync(tmpOut);
        return salida.length > 100 ? salida : null;
    } catch (e) {
        return null;
    } finally {
        try { fs.unlinkSync(tmpIn); } catch (e) { }
        try { fs.unlinkSync(tmpOut); } catch (e) { }
    }
}

module.exports = { esGif, esWebp, esWebpAnimado, esMp4, esBufferAnimado, extParaBuffer, primerFrameWebp, extraerAudioSticker, inspeccionarMedia };
