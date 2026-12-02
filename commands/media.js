const fs = require('fs');
const path = require('path');
const os = require('os');
const axios = require('axios');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { fetchWithRetry } = require('../utils/apiClient');
const { LRUCache } = require('../utils/lruCache');
const mangadex = require('../services/mangadex');
const anilist = require('../services/anilist');

const execFileAsync = promisify(execFile);

// ============================================================
//     CAHÉ DE APIs EXTERNAS (Jikan, Wikipedia, etc.)
// ============================================================
// Evita repetir llamadas a APIs externas si el mismo dato fue pedido recientemente.
// TTL de 30 minutos. Reduce latencia de 2-3s a 0.001s en hits.
const apiCache = new LRUCache(100, 30 * 60 * 1000); // 100 entradas, 30min TTL

function getApiCache(key) {
    return apiCache.get(key);
}

function setApiCache(key, data) {
    apiCache.set(key, data);
}

// Mapa para controlar cancelaciones de descargas masivas (!parar)
const cancelMap = new Map();

// Rastrea descargas masivas ("all") en curso para evitar que una segunda
// invocacion del mismo codigo en el mismo chat dispare una descarga duplicada
// en paralelo (ej: dos !leer <codigo> all casi simultaneos, o un mensaje
// casual mal interpretado por la sesion interactiva de manga).
const descargasMasivasActivas = new Set(); // claves: `${chatId}:${codigo}`

// Contador y mapa para códigos temporales de !recomanga
let recoCounter = 0;
const recoTitles = new Map(); // código R### → { titulo, id }

// Tracker de mangas ya recomendados por chat para no repetir
const recoSent = new Map(); // chatId -> Set(mangaId)

// Helper para detectar si un texto de sinopsis está en inglés
function esTextoIngles(text) {    if (!text || text.length < 10) return false;
    const lower = ' ' + text.toLowerCase() + ' ';
    // Umbral bajado a 1 coincidencia (antes 2): con 2, sinopsis cortas o con
    // muchos nombres propios se colaban sin traducir. Lista ampliada de
    // indicadores comunes en sinopsis de MangaDex/Jikan en ingles.
    const enIndicators = [
        ' the ', ' and ', ' of ', ' to ', ' in ', ' is ', ' was ', ' with ', ' for ',
        ' that ', ' this ', ' from ', ' has ', ' have ', ' who ', ' which ', ' his ',
        ' her ', ' their ', ' but ', ' not ', ' will ', ' can ', ' been ', ' were ',
        ' when ', ' after ', ' before ', ' story ', ' however ', ' becomes ', ' one day '
    ];
    for (const w of enIndicators) {
        if (lower.includes(w)) return true;
    }
    return false;
}

// Parte un texto en trozos de max N caracteres sin cortar palabras
// (para !decir: Google TTS solo acepta ~200 caracteres por pedido)
function partirTextoTTS(texto, max = 190) {
    const trozos = [];
    let resto = (texto || '').replace(/\s+/g, ' ').trim();
    while (resto.length > max) {
        let corte = resto.lastIndexOf(' ', max);
        if (corte < max * 0.4) corte = max; // palabra larguisima: cortar duro
        trozos.push(resto.slice(0, corte));
        resto = resto.slice(corte).trim();
    }
    if (resto) trozos.push(resto);
    return trozos.length ? trozos : ['...'];
}

let _fuzzyCacheKey = '';
let _fuzzyIndexId = 0;

function obtenerFuzzyIndex(catalogo) {
    const { native: rust } = require('../utils/rustBridge');
    if (!rust) return { rust: null, indexId: 0 };
    if (typeof rust.fuzzyIndexCreate === 'function' && typeof rust.fuzzyIndexQuery === 'function') {
        const key = `${catalogo.length}:${catalogo[0]?.codigo || ''}:${catalogo[catalogo.length - 1]?.codigo || ''}`;
        if (!_fuzzyIndexId || _fuzzyCacheKey !== key) {
            _fuzzyIndexId = rust.fuzzyIndexCreate(catalogo.map(x => x.titulo || ''));
            _fuzzyCacheKey = key;
        }
        return { rust, indexId: _fuzzyIndexId };
    }
    return { rust, indexId: 0 };
}

module.exports = {
    name: 'media',
    isMultiple: true,
    names: ['!waifu', '!anime', '!personaje', '!estudio', '!proximo', '!estrenos', '!temporada', '!recomendar', '!random', '!trace', '!news', '!wiki', '!decir', '!setdecir', '!letra', '!catalogo', '!manga', '!leer', '!buscar', '!ver', '!parar', '!setmanga', '!recomanga'],
    async execute(sock, chatId, msg, args, { start, cmd, txt, db, delay, downloadMediaMessage, traducirConCache, botState, sender, pushName }) {
        // !parar - Cancela descargas masivas en curso
        if (start === '!parar') {
            cancelMap.set(chatId, true);
            return sock.sendMessage(chatId, { text: `🛑 Se han cancelado las descargas masivas en curso para este chat.` }, { quoted: msg });
        }

        // !setmanga - Fuerza el ID de mangadex para un código específico
        if (start === '!setmanga') {
            if (args.length < 2) {
                return sock.sendMessage(chatId, { text: '❌ Uso incorrecto. Usa: *!setmanga <código> <id_de_mangadex>*\nEjemplo: !setmanga 022 55964893-...-...' }, { quoted: msg });
            }
            const cod = args[0];
            const m_id = args[1];
            mangadex.forzarMangaId(cod, m_id);
            return sock.sendMessage(chatId, { text: `✅ El manga con código *${cod}* ha sido vinculado manualmente al ID *${m_id}* en MangaDex.\nPrueba usar *!leer ${cod}* ahora.` }, { quoted: msg });
        }

        // !recomanga [género] - Recomienda un manga popular en español de MangaDex
        if (start === '!recomanga') {
            const genero = args.length > 0 ? args.join(' ').trim() : null;

            const generosDisponibles = mangadex.GENEROS_DISPLAY || Object.keys(mangadex.TAGS_MAP);
            const genListText = generosDisponibles.map(g => `• *${g}*`).join('\n');

            // Si pide la lista de géneros
            if (genero === 'generos' || genero === 'géneros' || genero === 'lista') {
                return sock.sendMessage(chatId, {
                    text: `🏷️ *Géneros de Manga disponibles:*\n\n${genListText}\n\n💡 *Uso:* !recomanga <género>\n*Ejemplo:* !recomanga terror`
                }, { quoted: msg });
            }

            await sock.sendMessage(chatId, { text: `🔍 Buscando manga${genero ? ` de *${genero}*` : ' popular'} en español...` }, { quoted: msg });

            try {
                if (!recoSent.has(chatId)) recoSent.set(chatId, new Set());
                const sentSet = recoSent.get(chatId);
                const excludeIds = Array.from(sentSet);

                const reco = await mangadex.recomendarManga(genero, excludeIds);

                if (reco?.error === 'genero_no_encontrado') {
                    return sock.sendMessage(chatId, {
                        text: `❌ El género "*${genero}*" no fue reconocido.\n\n🏷️ *Géneros válidos:*\n${genListText}\n\n💡 Ejemplo: *!recomanga terror*`
                    }, { quoted: msg });
                }

                if (!reco || !reco.manga) {
                    return sock.sendMessage(chatId, { text: `❌ No se encontraron más mangas${genero ? ` de "${genero}"` : ''} con capítulos en español.\n\n💡 Prueba *!recomanga generos* para ver la lista.` }, { quoted: msg });
                }

                const m = reco.manga;
                sentSet.add(m.id); // Guardar para no repetir en este chat

                // Generar código temporal R001, R002...
                recoCounter++;
                const tempCode = `R${String(recoCounter).padStart(3, '0')}`;
                // Guardar el ID de MangaDex vinculado a ese código
                mangadex.forzarMangaId(tempCode, m.id);
                recoTitles.set(tempCode, { titulo: m.titulo, id: m.id });

                const statusMap = { 'ongoing': '📡 En emisión', 'completed': '✅ Completado', 'hiatus': '⏸️ En pausa', 'cancelled': '❌ Cancelado' };
                const estadoTxt = statusMap[m.status] || m.status || '❓';
                const tagsText = m.tags.length > 0 ? m.tags.join(', ') : 'Sin género';

                // Traducir sinopsis al español si viene en inglés o contiene texto en inglés
                let descText = m.descripcion || 'Sin descripción disponible.';
                if (m.descripcion && (m.descLang === 'en' || esTextoIngles(m.descripcion))) {
                    try {
                        descText = await traducirConCache(m.descripcion, `reco_${m.id}`);
                    } catch (_) { /* si falla la traducción, usar el original */ }
                }

                // Registrar sesión interactiva para responder con números (1, 2, 3, etc.)
                if (botState.mangaSessions) {
                    const senderClean = (sender || '').split('@')[0].split(':')[0];
                    botState.mangaSessions.set(`${chatId}_${senderClean}`, {
                        tempCode,
                        titulo: m.titulo,
                        genero,
                        pushName,
                        step: 'MAIN_MENU',
                        ts: Date.now()
                    });
                }

                let caption = `📚 *Te recomiendo este manga:*\n\n`;
                caption += `📖 *${m.titulo}*\n`;
                caption += `🏷️ *Géneros:* ${tagsText}\n`;
                caption += `📅 *Año:* ${m.year || '?'}\n`;
                caption += `📊 *Estado:* ${estadoTxt}\n`;
                caption += `🌐 *Idioma:* 🇪🇸 Español\n\n`;
                caption += `📝 *Sinopsis:*\n${descText}\n\n`;
                caption += `━━━━━━━━━━━━━━━━━━━━━━\n`;
                caption += `🔢 *Responde con un número:*\n`;
                caption += `1️⃣ Ver lista de capítulos\n`;
                caption += `2️⃣ Descargar TODOS los capítulos (all)\n`;
                caption += `3️⃣ Recomendar otro manga\n`;
                caption += `❌ Escribe *0* o *cancelar* para salir`;

                if (reco.coverUrl) {
                    return sock.sendMessage(chatId, { image: { url: reco.coverUrl }, caption }, { quoted: msg });
                }
                return sock.sendMessage(chatId, { text: caption }, { quoted: msg });
            } catch (e) {
                console.error('❌ [recomanga] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al buscar recomendación. Intenta de nuevo.' }, { quoted: msg });
            }
        }

        // !ver @usuario - Descargar y enviar foto de perfil
        if (start === '!ver') {
            try {
                // Determinar el JID del usuario objetivo
                const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid;
                let targetJid = null;

                if (mentioned && mentioned.length > 0) {
                    targetJid = mentioned[0];
                } else if (args.length > 0) {
                    // Si puso un número sin @, intentar construir el JID
                    const num = args[0].replace(/[^0-9]/g, '');
                    if (num.length >= 7) {
                        targetJid = num + '@s.whatsapp.net';
                    }
                }

                // Si no mencionó a nadie, usar al remitente
                if (!targetJid) {
                    targetJid = sender;
                }

                const nombre = targetJid.split('@')[0];

                // Obtener URL de la foto de perfil (calidad completa)
                let ppUrl;
                try {
                    ppUrl = await sock.profilePictureUrl(targetJid, 'image');
                } catch (e) {
                    // El usuario tiene la foto de perfil privada o no tiene foto
                    return sock.sendMessage(chatId, {
                        text: `📸 No se pudo obtener la foto de perfil de @${nombre}.\n\n_Puede que tenga la foto en privado o no tenga una configurada._`,
                        mentions: [targetJid]
                    }, { quoted: msg });
                }

                // Descargar la imagen
                const imgRes = await axios.get(ppUrl, {
                    responseType: 'arraybuffer',
                    timeout: 10000
                });

                // Enviar la imagen al chat
                return sock.sendMessage(chatId, {
                    image: Buffer.from(imgRes.data),
                    caption: `📸 *Foto de perfil de* @${nombre}`,
                    mentions: [targetJid]
                }, { quoted: msg });

            } catch (e) {
                console.error('❌ [ver] Error:', e.message);
                return sock.sendMessage(chatId, {
                    text: '❌ Error al obtener la foto de perfil. Intenta de nuevo.'
                }, { quoted: msg });
            }
        }

        // !waifu (envía por URL directa, sin descargar buffer a RAM)
        // Usa 3 proveedores en DOMINIOS DISTINTOS: si api.waifu.pics falla por
        // DNS/red (ENOTFOUND, timeout) reintentar el mismo host no sirve de nada,
        // asi que los fallbacks reales son nekos.best y api.waifu.im (dominios
        // totalmente distintos), para tener margen incluso si dos de los tres
        // fallan a la vez (visto en produccion: DNS caido + 403 simultaneos).
        // ⛔ !waifu RETIRADO (13 ago 2026): los 3 proveedores probados
        // (waifu.pics, nekos.best, waifu.im) bloquean o limitan de forma
        // consistente el rango de IPs compartidas de Render free tier (no
        // es un bug de codigo - confirmado que un User-Agent de navegador
        // no resuelve el 403, y waifu.pics fallaba por DNS ENOTFOUND
        // directamente). Mismo tipo de problema estructural que YouTube con
        // musica: sin solucion de codigo dentro de este hosting gratuito.
        if (start === '!waifu') {
            return sock.sendMessage(chatId, { text: '📵 Este comando ya no está disponible.\n💡 Prueba *!waifus* en su lugar.' }, { quoted: msg });
        }

        // !decir
        if (start === '!decir') {
            let t = args.join(' ');
            const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

            // 1. Soporte para citados (si no hay texto, usa el del mensaje respondido)
            if (!t && quoted) {
                t = quoted.conversation || quoted.extendedTextMessage?.text || quoted.imageMessage?.caption || quoted.videoMessage?.caption || '';
            }

            // 2. Si sigue sin haber texto, saludo fijo (sin IA)
            if (!t) {
                t = '¡Hola a todos! 😺 ¡Diky Bot presente y listo para el desmadre! Escribe *!menu* para ver lo que puedo hacer.';
            }

            // 3. Soporte para Idiomas y Traducción (15 idiomas)
            const langMap = {
                'jp': 'ja', 'ja': 'ja', 'jap': 'ja',
                'en': 'en', 'ing': 'en',
                'fr': 'fr', 'fra': 'fr',
                'it': 'it', 'ita': 'it',
                'pt': 'pt', 'por': 'pt',
                'ru': 'ru', 'rus': 'ru',
                'de': 'de', 'ale': 'de',
                'ar': 'ar', 'ara': 'ar',
                'ko': 'ko', 'cor': 'ko', 'coreano': 'ko',
                'zh': 'zh-CN', 'chi': 'zh-CN', 'chino': 'zh-CN',
                'hi': 'hi', 'hin': 'hi', 'hindi': 'hi',
                'nl': 'nl', 'hol': 'nl', 'holandes': 'nl',
                'tr': 'tr', 'tur': 'tr', 'turco': 'tr',
                'id': 'id', 'ind': 'id', 'indonesio': 'id'
            };

            const firstWord = args[0]?.toLowerCase();
            let targetLang = 'es';
            let queryText = t;

            if (langMap[firstWord] && args.length > 1) {
                targetLang = langMap[firstWord];
                const textToTranslate = args.slice(1).join(' ') || (quoted ? t : '');

                if (textToTranslate) {
                    try {
                        const res = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(textToTranslate)}`, { timeout: 5000 });
                        queryText = res.data[0].map(x => x[0]).join('').trim();
                    } catch (e) {
                        queryText = textToTranslate;
                    }
                }
            }

            // TTS sin limite de texto: Google solo acepta ~200 caracteres por
            // pedido, asi que se parte en trozos, se descarga cada audio y
            // FFmpeg los une en una sola nota de voz (aunque sea larguisima).
            try {
            const MAX_TTS_CHUNKS = 100; // ~19.000 caracteres ≈ 15+ min de audio
            const todosTrozos = partirTextoTTS(queryText, 190);
            const recortado = todosTrozos.length > MAX_TTS_CHUNKS;
            const trozos = todosTrozos.slice(0, MAX_TTS_CHUNKS);
            if (trozos.length > 5) {
                await sock.sendMessage(chatId, { text: `🎙️ Generando audio largo (${trozos.length} partes)... dame unos segundos.` }, { quoted: msg });
            }
            const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const partesTmp = [];
            const tmpOut = path.join(os.tmpdir(), `decir_out_${uid}.ogg`);
            try {
                for (let i = 0; i < trozos.length; i++) {
                    const partUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(trozos[i])}&tl=${targetLang}&client=tw-ob`;
                    try {
                        const audioRes = await axios.get(partUrl, {
                            responseType: 'arraybuffer',
                            timeout: 10000,
                            maxContentLength: 5 * 1024 * 1024,
                            maxBodyLength: 5 * 1024 * 1024,
                            headers: {
                                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                                'Referer': 'https://translate.google.com/'
                            }
                        });
                        const mp3Buffer = Buffer.from(audioRes.data);
                        if (mp3Buffer.length < 500) continue; // parte vacia: saltar
                        const tmpPart = path.join(os.tmpdir(), `decir_part_${uid}_${i}.mp3`);
                        fs.writeFileSync(tmpPart, mp3Buffer);
                        partesTmp.push(tmpPart);
                    } catch (ePart) {
                        console.error(`❌ [decir] Trozo ${i + 1}/${trozos.length} fallo:`, ePart.message);
                    }
                    if (i < trozos.length - 1) await new Promise(r => setTimeout(r, 300)); // no saturar TTS
                }
                if (partesTmp.length === 0) throw new Error('TTS no devolvio audio');

                // Unir partes con FFmpeg (concat demuxer) y convertir a nota de voz
                const listFile = path.join(os.tmpdir(), `decir_list_${uid}.txt`);
                fs.writeFileSync(listFile, partesTmp.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
                partesTmp.push(listFile); // para limpiar tambien la lista
                await execFileAsync('ffmpeg', [
                    '-f', 'concat', '-safe', '0',
                    '-i', listFile,
                    '-vn',
                    // Voz grave e imponente: baja el tono sin cambiar la velocidad.
                    // (aresample primero: asetrate fija tasa ABSOLUTA, sin esto
                    // acelera el audio en vez de grabarlo)
                    '-af', 'aresample=48000,asetrate=48000*0.78,aresample=48000,atempo=1.32',
                    '-c:a', 'libopus',
                    '-b:a', '48k',
                    '-ar', '48000',
                    '-ac', '1',
                    '-f', 'ogg',
                    '-y',
                    tmpOut
                ], { timeout: 60000, windowsHide: true });

                const opusBuffer = fs.readFileSync(tmpOut);
                if (opusBuffer.length < 1024) throw new Error('FFmpeg genero audio vacio');
                if (recortado) {
                    await sock.sendMessage(chatId, { text: `⚠️ Texto muy largo: audio hasta el limite de ${MAX_TTS_CHUNKS} partes.` });
                }
                return sock.sendMessage(chatId, { audio: opusBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: msg });
            } finally {
                for (const f of partesTmp) { try { fs.unlinkSync(f); } catch (e) { } }
                try { fs.unlinkSync(tmpOut); } catch (e) { }
            }
            } catch (ttsErr) {
                console.error('❌ [decir] TTS Error:', ttsErr.message);
                // Fallback: enviar como texto si TTS falla
                return sock.sendMessage(chatId, { text: `🗣️ _"${queryText}"_` }, { quoted: msg });
            }
        }

        // !setdecir — cartelera de idiomas soportados por !decir
        if (start === '!setdecir') {
            return sock.sendMessage(chatId, { text:
`🎙️ *IDIOMAS DE !decir* 🎙️
El bot traduce tu texto y lo dice en voz alta.

• *Español* 🇪🇸 (por defecto)
└ *!decir hola a todos*
• *Japonés* 🇯🇵 — jp
└ *!decir jp hola a todos*
• *Inglés* 🇺🇸 — en
└ *!decir en hola a todos*
• *Francés* 🇫🇷 — fr
└ *!decir fr hola a todos*
• *Italiano* 🇮🇹 — it
└ *!decir it hola a todos*
• *Portugués* 🇧🇷 — pt
└ *!decir pt hola a todos*
• *Ruso* 🇷🇺 — ru
└ *!decir ru hola a todos*
• *Alemán* 🇩🇪 — de
└ *!decir de hola a todos*
• *Árabe* 🇸🇦 — ar
└ *!decir ar hola a todos*
• *Coreano* 🇰🇷 — ko
└ *!decir ko hola a todos*
• *Chino* 🇨🇳 — zh
└ *!decir zh hola a todos*
• *Hindi* 🇮🇳 — hi
└ *!decir hi hola a todos*
• *Holandés* 🇳🇱 — nl
└ *!decir nl hola a todos*
• *Turco* 🇹🇷 — tr
└ *!decir tr hola a todos*
• *Indonesio* 🇮🇩 — id
└ *!decir id hola a todos*` }, { quoted: msg });
        }

        // !letra <canción o artista> — letra vía lyrics.ovh (gratis, sin key).
        // Busca primero con /suggest y luego trae la letra del mejor match.
        if (start === '!letra') {
            const q = args.join(' ').trim();
            if (!q) return sock.sendMessage(chatId, { text: '🎵 Uso: *!letra <canción o artista>*\nEj: *!letra despacito*' }, { quoted: msg });
            try {
                const sug = await axios.get(`https://api.lyrics.ovh/suggest/${encodeURIComponent(q)}`, { timeout: 10000, maxContentLength: 2 * 1024 * 1024 });
                const hit = sug.data?.data?.[0];
                if (!hit) return sock.sendMessage(chatId, { text: `🎵 No encontré nada para *${q}*.` }, { quoted: msg });
                const lyr = await axios.get(`https://api.lyrics.ovh/v1/${encodeURIComponent(hit.artist.name)}/${encodeURIComponent(hit.title)}`, { timeout: 10000, maxContentLength: 2 * 1024 * 1024 });
                const letra = (lyr.data?.lyrics || '').trim();
                if (!letra) return sock.sendMessage(chatId, { text: `🎵 Encontré *${hit.title}* de *${hit.artist.name}* pero no tiene letra disponible.` }, { quoted: msg });
                const txt = `🎵 *${hit.title}* — ${hit.artist.name}\n\n${letra}`;
                return sock.sendMessage(chatId, { text: txt.slice(0, 4000) }, { quoted: msg });
            } catch (e) {
                return sock.sendMessage(chatId, { text: '🎵 No pude traer la letra ahorita. Intenta en un rato.' }, { quoted: msg });
            }
        }

        // Manga functions
        const cargarMangasLocal = () => {
            const pathM = path.join(__dirname, '..', 'mangas.json');
            if (fs.existsSync(pathM)) return JSON.parse(fs.readFileSync(pathM, 'utf-8'));
            return [];
        };

        // !catalogo
        if (start === '!catalogo') {
            const mangas = cargarMangasLocal();
            let lista = `📚 *CATÁLOGO* (${mangas.length})\n\n`;
            mangas.forEach(m => { lista += `[${m.codigo}] ${m.titulo}\n`; });
            lista += `\n💡 !manga <código> o !leer <código>.`;
            return sock.sendMessage(chatId, { text: lista });
        }

        // !manga [código o nombre] — si es on/off delegar a settings (!modomanga)
        if (start === '!manga') {
            const sub = (args[0] || '').toLowerCase();
            if (sub === 'on' || sub === 'off') {
                try {
                    const settingsModule = require('./settings');
                    return settingsModule.execute(sock, chatId, msg, args, extras);
                } catch (e) { /* fallback abajo */ }
            }
            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '📖 Uso: !manga <código o nombre>' });

            // 1. Buscar localmente
            const localM = cargarMangasLocal().find(x => x.codigo === q || x.titulo.toLowerCase() === q.toLowerCase());
            if (localM) {
                const p = path.join(__dirname, '..', 'mangas', localM.carpeta, 'portada.png');
                const info = `📖 **${localM.titulo.toUpperCase()}** (Local)\n━━━━━━━━━━━━━━\n📝 ${localM.resumen || 'Sin descripción disponible.'}\n━━━━━━━━━━━━━━\n💡 Usa *!leer ${localM.codigo}* para leerlo aquí.`;

                if (fs.existsSync(p)) {
                    return sock.sendMessage(chatId, { image: fs.readFileSync(p), caption: info }, { quoted: msg });
                }
                return sock.sendMessage(chatId, { text: info }, { quoted: msg });
            }

            // 2. Buscar Online (Jikan, con respaldo AniList)
            const mandarManga = async (titulo, score, capitulos, generos, autor, sinopsis, imgUrl) => {
                let info = `📖 **${String(titulo).toUpperCase()}** 📖\n`;
                info += `━━━━━━━━━━━━━━\n🌟 **Nota:** ${score || 'N/A'} | 📅 **Capítulos:** ${capitulos || '?'}\n`;
                info += `🎭 **Géneros:** ${generos || '?'}\n`;
                info += `👤 **Autor:** ${autor || '?'}\n`;
                info += `━━━━━━━━━━━━━━\n📖 **SINOPSIS:**\n_${sinopsis}_\n━━━━━━━━━━━━━━`;
                if (imgUrl) {
                    try {
                        return sock.sendMessage(chatId, { image: { url: imgUrl }, caption: info }, { quoted: msg });
                    } catch (_) { /* cae a texto */ }
                }
                return sock.sendMessage(chatId, { text: info }, { quoted: msg });
            };
            try {
                const res = await fetchWithRetry(`https://api.jikan.moe/v4/manga?q=${encodeURIComponent(q)}&limit=1`, { timeout: 8000 }, 3, 1000);
                if (res.data.data[0]) {
                    const m = res.data.data[0];
                    const sinopsis = await traducirConCache(m.synopsis, 'resumen');
                    return mandarManga(m.title, m.score, m.chapters, m.genres.map(g => g.name).join(', '), m.authors.map(a => a.name).join(', '), sinopsis, m.images.jpg.image_url);
                }
            } catch (_) { /* cae al respaldo AniList */ }
            try {
                const am = await anilist.buscarManga(q);
                if (!am) return sock.sendMessage(chatId, { text: '❌ No se encontró ese manga en Jikan ni en AniList.' });
                const sinop = am.sinopsis ? await traducirConCache(am.sinopsis, 'resumen') : 'Sin descripción disponible.';
                return mandarManga(am.titulo, am.score, am.capitulos, am.generos, null, sinop, am.portada);
            } catch (e) { return sock.sendMessage(chatId, { text: '❌ Error al buscar online. Intenta de nuevo.' }); }
        }

        // !buscar
        if (start === '!buscar') {
            const q = args.join(' ').trim();
            const qLower = q.toLowerCase();
            const catalogo = cargarMangasLocal();
            const res = catalogo.filter(x => x.titulo.toLowerCase().includes(qLower));
            if (res.length === 0 && q) {
                const { rust, indexId } = obtenerFuzzyIndex(catalogo);
                const hits = indexId
                    ? rust.fuzzyIndexQuery(indexId, q, 5)
                    : (rust && typeof rust.buscarFuzzy === 'function' ? rust.buscarFuzzy(q, catalogo.map(x => x.titulo), 5) : []);
                if (hits && hits.length > 0) {
                    let l = '📚 *Coincidencias aproximadas:*\n';
                    hits.forEach(h => {
                        const item = catalogo[h.index];
                        if (item) l += `• ${item.titulo} (${item.codigo})\n`;
                    });
                    return sock.sendMessage(chatId, { text: l });
                }
            }
            if (res.length === 0) return sock.sendMessage(chatId, { text: '❌ No encontrado.' });
            let l = '📚 *Resultados:*\n';
            res.forEach(x => { l += `• ${x.titulo} (${x.codigo})\n`; });
            return sock.sendMessage(chatId, { text: l });
        }

        // !leer <código>         → lista capítulos disponibles en MangaDex
        // !leer <código> <cap>   → descarga capítulo como PDF al vuelo (data-saver)
        if (start === '!leer') {
            const cod    = args[0];
            const numCap = args[1]; // puede ser undefined

            if (!cod) {
                return sock.sendMessage(chatId,
                    { text: '📖 *Uso:*\n• `!leer <código>` — ver capítulos disponibles\n• `!leer <código> <número>` — leer un capítulo\n\nEjemplo: `!leer 019 1`' },
                    { quoted: msg }
                );
            }

            const m = cargarMangasLocal().find(x => x.codigo === cod);
            // Si no está en mangas.json, verificar si es un código temporal de !recomanga (R###)
            const recoInfo = !m ? recoTitles.get(cod.toUpperCase()) : null;
            if (!m && !recoInfo) {
                return sock.sendMessage(chatId,
                    { text: `❌ Código *${cod}* no encontrado.\nUsa *!catalogo* para ver los códigos disponibles o *!recomanga* para descubrir nuevos mangas.` },
                    { quoted: msg }
                );
            }

            // Usar datos del catálogo o del código temporal
            const titulo = m ? m.titulo : recoInfo.titulo;
            const codigo = m ? m.codigo : cod.toUpperCase();

            // ── Caso A: solo código → listar capítulos ──────────────────────
            if (!numCap) {
                await sock.sendMessage(chatId,
                    { text: `🔍 Buscando capítulos de *${titulo}* en MangaDex...` },
                    { quoted: msg }
                );
                try {
                    const info = await mangadex.listarCapitulos(titulo, codigo);
                    if (!info || info.disponibles === 0) {
                        return sock.sendMessage(chatId,
                            { text: `❌ No se encontraron capítulos de *${titulo}* en MangaDex.\n\n💡 Puede que esté bajo otro título. Prueba *!setmanga ${codigo} <id>* para vincularlo manualmente.` },
                            { quoted: msg }
                        );
                    }
                    const sample = info.caps.slice(0, 30);
                    const langEmoji = info.idioma === 'es' ? '🇪🇸' : '🇺🇸';
                    const langText = info.idioma === 'es' ? 'en español' : 'en inglés';
                    let lista = `📚 *${titulo}*\n━━━━━━━━━━━━━━\n📖 *${info.disponibles} capítulos ${langText}*\n\n`;
                    lista += sample.map(c => `${langEmoji} Cap. *${c.num}*${c.titulo ? ` — ${c.titulo}` : ''}`).join('\n');
                    if (info.disponibles > 30) lista += `\n...y ${info.disponibles - 30} más.`;
                    if (info.idioma === 'en') lista += `\n\n⚠️ *Aviso: No se encontraron capítulos en español, mostrando en inglés.*`;
                    lista += `\n\n💡 *!leer ${codigo} <número>* para leer un capítulo`;
                    return sock.sendMessage(chatId, { text: lista }, { quoted: msg });
                } catch (e) {
                    console.error('[!leer] Error listando:', e.message);
                    return sock.sendMessage(chatId,
                        { text: `❌ Error buscando capítulos: ${e.message}` },
                        { quoted: msg }
                    );
                }
            }

            // ── Caso B: código + número → descargar y enviar ────────────────
            const isAll = numCap.toLowerCase() === 'all';

            // 🔒 Candado anti-duplicado: si ya hay una descarga masiva de este
            // mismo codigo corriendo en este chat, no arrancar otra en paralelo.
            const descargaKey = `${chatId}:${codigo}`;
            if (isAll && descargasMasivasActivas.has(descargaKey)) {
                return sock.sendMessage(chatId,
                    { text: `⚠️ Ya hay una descarga masiva de *${titulo}* en curso en este chat.\n💡 Usa *!parar* si quieres cancelarla antes de pedir otra.` },
                    { quoted: msg }
                );
            }
            if (isAll) descargasMasivasActivas.add(descargaKey);

            // Ejecutar en background para no bloquear al bot
            (async () => {
                try {
                    let capsToDownload = [];
                    if (isAll) {
                        await sock.sendMessage(chatId, { text: `⏳ Preparando descarga masiva de *${titulo}*...\n📡 Obteniendo lista de capítulos...` }, { quoted: msg });
                        const info = await mangadex.listarCapitulos(titulo, codigo);
                        if (!info || info.disponibles === 0) {
                            return sock.sendMessage(chatId, { text: `❌ No hay capítulos disponibles para descargar.` });
                        }
                        // Tope anti-OOM en 512MB: una cola ilimitada (50 pedidos = horas
                        // de PDFs en RAM) tumba el proceso. 15 caps por tanda es seguro.
                        const MAX_CAPS_ALL = 15;
                        capsToDownload = info.caps.map(c => c.num).slice(0, MAX_CAPS_ALL);
                        await sock.sendMessage(chatId, { text: `🚀 Descargando *${capsToDownload.length}* capítulos de *${titulo}*${info.caps.length > MAX_CAPS_ALL ? ` (de ${info.caps.length} disponibles — pide otra tanda con *!leer ${codigo} all* al terminar)` : ''}.\n⚠️ Llegarán uno por uno con pausas para no saturar el servidor.` });
                    } else {
                        capsToDownload = [numCap];
                        await sock.sendMessage(chatId,
                            { text: `⏳ Descargando *${titulo}* — Cap. *${numCap}*...\n📡 Obteniendo páginas desde MangaDex (calidad optimizada)` },
                            { quoted: msg }
                        );
                    }

                    // Resetear bandera de cancelación al iniciar
                    if (isAll) cancelMap.set(chatId, false);

                    for (const num of capsToDownload) {
                        if (isAll && cancelMap.get(chatId)) {
                            await sock.sendMessage(chatId, { text: `🛑 Descarga masiva detenida por el usuario.` });
                            break;
                        }

                        try {
                            // Se resuelve primero (sin descargar) para elegir modo:
                            // PDF si cabe en RAM, streaming por lotes si es largo.
                            const res = await mangadex.resolverCapitulo(titulo, codigo, num);
                            const langFlag = res.idioma === 'es' ? '🇪🇸' : '🇺🇸';

                            if (res.urls.length <= mangadex.MAX_PAGES_PDF) {
                                // ✅ Modo principal: 1 PDF por capítulo
                                const buffers = await mangadex.descargarPaginasABuffers(res.urls);
                                if (buffers.length === 0) throw new Error('No se pudieron descargar las páginas');
                                const nPags = buffers.length;
                                let pdf = await mangadex.ensamblarPDF(buffers, titulo, num);
                                buffers.length = 0;
                                await sock.sendMessage(chatId, {
                                    document: pdf,
                                    mimetype: 'application/pdf',
                                    fileName: `${res.nombreBase}.pdf`,
                                    caption: `📖 *${titulo}*\nCap. *${num}* — ${nPags} páginas ${langFlag}`
                                }, isAll ? {} : { quoted: msg });
                                pdf = null;
                            } else {
                                // ⚠️ Capítulo muy largo: streaming por lotes de 10
                                // (descargar → enviar → liberar; nunca todo en RAM).
                                await sock.sendMessage(chatId, {
                                    text: `⚠️ El capítulo ${num} tiene *${res.urls.length} páginas*. Enviando por lotes de imágenes...`
                                });
                                const lote = 10;
                                let enviadas = 0;
                                for (let i = 0; i < res.urls.length; i += lote) {
                                    if (isAll && cancelMap.get(chatId)) break;
                                    const batch = await mangadex.descargarPaginasABuffers(res.urls.slice(i, i + lote));
                                    for (let j = 0; j < batch.length; j++) {
                                        await sock.sendMessage(chatId, {
                                            image: batch[j],
                                            caption: `📄 Pág. ${enviadas + j + 1}/${res.urls.length}`
                                        });
                                        await new Promise(r => setTimeout(r, 800));
                                    }
                                    enviadas += batch.length;
                                    batch.length = 0;
                                }
                            }

                            if (isAll) {
                                // Pausa generosa entre capítulos para no agotar la RAM ni sufrir ban de WhatsApp/MangaDex
                                await new Promise(r => setTimeout(r, 4000));
                            }
                        } catch (err) {
                            console.error(`[!leer] Error obteniendo cap ${num}:`, err.message);
                            await sock.sendMessage(chatId, { text: `❌ Falló el capítulo ${num}: ${err.message}` });
                        }
                    }

                    if (isAll && !cancelMap.get(chatId)) {
                        await sock.sendMessage(chatId, { text: `✅ Descarga masiva de *${titulo}* completada.` });
                    }
                } catch (e) {
                    console.error(`[!leer] Error general:`, e.message);
                    await sock.sendMessage(chatId,
                        { text: `❌ Ocurrió un error: ${e.message}\n\n💡 Prueba *!leer ${codigo}* para ver los capítulos disponibles.` },
                        { quoted: msg }
                    );
                } finally {
                    // Liberar el candado SIEMPRE (exito, error o cancelacion) para que
                    // un futuro !leer <codigo> all de este manga pueda volver a correr.
                    if (isAll) descargasMasivasActivas.delete(descargaKey);
                }
            })();

            return;
        }

        // !anime
        if (start === '!anime') {
            const subCmd = (args[0] || '').toLowerCase();

            // ═══════════════════════════════════════
            // !anime reto / !anime retos - Juego de memorización (5 a 10 animes)
            // ═══════════════════════════════════════
            if (subCmd === 'reto' || subCmd === 'retos') {
                if (botState.juegos[chatId]) {
                    return sock.sendMessage(chatId, { text: '⚠️ Ya hay un juego activo en este grupo. Termínalo primero.' }, { quoted: msg });
                }

                const animeMaster = [
                    'Naruto Shippuden', 'Dragon Ball Z', 'One Piece', 'Attack on Titan', 'Death Note',
                    'Jujutsu Kaisen', 'Demon Slayer', 'Bleach', 'Hunter x Hunter', 'My Hero Academia',
                    'Fullmetal Alchemist: Brotherhood', 'Sword Art Online', 'Tokyo Ghoul', 'Black Clover',
                    'Chainsaw Man', 'Spy x Family', 'One Punch Man', 'Steins;Gate', 'Code Geass', 'Fairy Tail',
                    'JoJo\'s Bizarre Adventure', 'Cowboy Bebop', 'Neon Genesis Evangelion', 'Mob Psycho 100',
                    'Haikyuu!!', 'Kuroko no Basket', 'Blue Lock', 'Tokyo Revengers', 'Dr. Stone', 'Fire Force',
                    'Seven Deadly Sins', 'Overlord', 'Re:Zero', 'Konosuba', 'The Rising of the Shield Hero',
                    'Mushoku Tensei', 'Vinland Saga', 'Berserk', 'Hellsing Ultimate', 'Parasyte', 'Akame ga Kill',
                    'Kill la Kill', 'Gurren Lagann', 'Psycho-Pass', 'Fate/Zero', 'Fate/stay night', 'Your Lie in April',
                    'Anohana', 'Clannad', 'Angel Beats', 'Gintama', 'Slam Dunk', 'Yu Yu Hakusho', 'Saint Seiya',
                    'Rurouni Kenshin', 'InuYasha', 'Ranma 1/2', 'Sailor Moon', 'Cardcaptor Sakura', 'Digimon Adventure',
                    'Pokemon', 'Beyblade', 'Yu-Gi-Oh!', 'Captain Tsubasa', 'Initial D', 'Great Teacher Onizuka',
                    'Trigun', 'Black Lagoon', 'Baccano!', 'Durarara!!', 'Soul Eater', 'Blue Exorcist', 'Noragami',
                    'Magi: The Labyrinth of Magic', 'Seraph of the End', 'Bungou Stray Dogs', 'Golden Kamuy',
                    'Made in Abyss', 'The Promised Neverland', 'Dororo', 'Dorohedoro', 'Beastars', 'Odd Taxi',
                    'Ranking of Kings', 'Kaguya-sama: Love is War', 'Horimiya', 'Toradora!', 'Oregairu',
                    'Rascal Does Not Dream of Bunny Girl Senpai', 'Violet Evergarden', 'A Silent Voice', 'Your Name',
                    'Weathering With You', 'Suzume', '5 Centimeters per Second', 'Garden of Words', 'Summer Wars',
                    'Wolf Children', 'The Girl Who Leapt Through Time', 'Spirited Away', 'Princess Mononoke',
                    'My Neighbor Totoro', 'Howl\'s Moving Castle', 'Castle in the Sky', 'Grave of the Fireflies',
                    'Ponyo', 'Kiki\'s Delivery Service', 'Nausicaä of the Valley of the Wind', 'Whisper of the Heart',
                    'The Wind Rises', 'Porco Rosso', 'Akira', 'Ghost in the Shell', 'Perfect Blue', 'Paprika',
                    'Millennium Actress', 'Tokyo Godfathers', 'Redline', 'Sword of the Stranger', 'Promare',
                    'Cyberpunk: Edgerunners', 'Devilman Crybaby', 'Ergo Proxy', 'Texhnolyze', 'Serial Experiments Lain',
                    'Monster', 'Pluto', 'Legend of the Galactic Heroes', 'Ashita no Joe', 'Devilman', 'Mazinger Z',
                    'Mobile Suit Gundam', 'Gundam SEED', 'Gundam 00', 'Gundam Iron-Blooded Orphans',
                    'Code Geass: Akito the Exiled', 'Eureka Seven', 'Full Metal Panic!', 'Darling in the Franxx',
                    'Guilty Crown', 'Mirai Nikki', 'Elfen Lied', 'Highschool of the Dead', 'High School DxD',
                    'To Love Ru', 'Rosario + Vampire', 'Sora no Otoshimono', 'Date A Live', 'Plastic Memories'
                ];

                // Fuerzo cant = 10 para blind ranking
                const cant = 10;
                const chosen = [...animeMaster].sort(() => 0.5 - Math.random()).slice(0, cant);

                let followUp = `🏆 *DESAFÍO BLIND RANKING* 🏆\n`;
                followUp += `━━━━━━━━━━━━━━━━━━━━━━\n\n`;
                followUp += `Te daré 10 animes, uno por uno. Tienes que darles una posición del 1 al 10 sin saber cuáles siguen.\n\n`;
                followUp += `🎬 *1/10:* ${chosen[0]}\n\n`;
                followUp += `👉 ¿Qué posición le das?\n`;
                followUp += `🔢 Disponibles: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10`;

                const sentMsg = await sock.sendMessage(chatId, { text: followUp }, { quoted: msg });

                // Iniciar juego
                botState.juegos[chatId] = {
                    tipo: 'reto_anime',
                    responder: sender,
                    lista: chosen,
                    currentIndex: 0,
                    userRankings: {},
                    availableNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
                    msgId: sentMsg.key.id,
                    startTime: Date.now(),
                    timer: setTimeout(async () => {
                        if (botState.juegos[chatId] && botState.juegos[chatId].msgId === sentMsg.key.id) {
                            delete botState.juegos[chatId];
                            await sock.sendMessage(chatId, { text: `⏰ *TIEMPO AGOTADO* ⏰\n@${sender.split('@')[0]} tardó demasiado en elegir.`, mentions: [sender] });
                        }
                    }, 180000) // 3 minutos
                };
                return;
            }

            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '📺 Uso: !anime <nombre> o !anime reto' });

            // 1) Intentar Jikan (fuente principal)
            let a = getApiCache(`anime:${q.toLowerCase()}`);
            let jikanFallo = false;
            if (!a) {
                try {
                    const res = await fetchWithRetry(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=1`, { timeout: 8000 }, 3, 1000);
                    if (res.data.data && res.data.data[0]) {
                        a = res.data.data[0];
                        setApiCache(`anime:${q.toLowerCase()}`, a);
                    } else {
                        jikanFallo = true; // sin resultados: se prueba AniList antes de rendirse
                    }
                } catch (e) {
                    console.error('❌ [anime] Jikan fallo, probando AniList:', e.message);
                    jikanFallo = true;
                }
            }

            // 2) Respaldo AniList (cuando Jikan está caído, limitado o sin resultados)
            if (!a) {
                try {
                    const b = await anilist.buscarAnime(q);
                    if (b) {
                        const sinop = b.sinopsis ? await traducirConCache(b.sinopsis, 'resumen') : 'Sin descripción disponible.';
                        let infoB = `🎬 **${String(b.titulo).toUpperCase()}** 🎬\n`;
                        infoB += `━━━━━━━━━━━━━━\n🌟 **Calificación:** ${b.score || 'N/A'} / 10\n`;
                        infoB += `🎭 **Géneros:** ${b.generos || 'N/A'}\n🎥 **Estudio:** ${b.estudio}\n`;
                        infoB += `📅 **Estado:** ${b.estado}\n🎞️ **Episodios:** ${b.episodios}\n`;
                        if (b.url) infoB += `🔗 **Link:** ${b.url}\n`;
                        infoB += `━━━━━━━━━━━━━━\n📖 **SINOPSIS:**\n_${sinop}_`;
                        if (b.portada) {
                            try {
                                return sock.sendMessage(chatId, { image: { url: b.portada }, caption: infoB }, { quoted: msg });
                            } catch (_) { /* portada falló: mandar solo texto */ }
                        }
                        return sock.sendMessage(chatId, { text: infoB }, { quoted: msg });
                    }
                } catch (e2) {
                    console.error('❌ [anime] AniList tambien fallo:', e2.message);
                }
                // Ninguna fuente respondió
                if (jikanFallo) {
                    return sock.sendMessage(chatId, { text: `❌ No encontré *${q}* en Jikan ni en AniList. Revisa el nombre e intenta de nuevo.` }, { quoted: msg });
                }
                return sock.sendMessage(chatId, { text: '❌ Las APIs de anime no responden ahora. Intenta en unos minutos.' }, { quoted: msg });
            }

            try {
                const sinopsis = await traducirConCache(a.synopsis, 'resumen');
                const generos = a.genres.map(g => g.name).join(', ');
                const estudio = a.studios.map(s => s.name).join(', ') || 'Desconocido';

                let info = `🎬 **${a.title.toUpperCase()}** 🎬\n`;
                info += `━━━━━━━━━━━━━━\n🌟 **Calificación:** ${a.score || 'N/A'} / 10\n`;
                info += `🎭 **Géneros:** ${generos}\n🎥 **Estudio:** ${estudio}\n`;
                info += `📅 **Estado:** ${a.status}\n🎞️ **Episodios:** ${a.episodes || '?'}\n`;
                info += `🔗 **Link:** ${a.url}\n━━━━━━━━━━━━━━\n`;
                info += `📖 **SINOPSIS:**\n_${sinopsis}_\n━━━━━━━━━━━━━━\n✨ _Busca más detalles con !wiki ${a.title}_`;

                // Enviar imagen por URL directa (sin descargar buffer a RAM);
                // si la portada falla, mandar el texto igual en vez de error.
                if (a.images?.jpg?.image_url) {
                    try {
                        return sock.sendMessage(chatId, { image: { url: a.images.jpg.image_url }, caption: info }, { quoted: msg });
                    } catch (_) { /* portada falló: mandar solo texto */ }
                }
                return sock.sendMessage(chatId, { text: info }, { quoted: msg });
            } catch (e) {
                console.error('❌ [anime] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al buscar anime.' }, { quoted: msg });
            }
        }

        if (start === '!personaje') {
            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '👤 Uso: !personaje <nombre>' }, { quoted: msg });

            const mandarPersonaje = async (nombre, nativo, favs, bio, imgUrl) => {
                const bioCorta = bio.length > 400 ? bio.substring(0, 400) + '...' : bio;
                const caption = `👤 *${nombre}*\n🎌 *Nombre JP:* ${nativo || 'N/A'}\n⭐ *Favoritos:* ${favs || 0}\n\n📖 *Biografía:*\n${bioCorta}`;
                if (imgUrl) {
                    try {
                        return sock.sendMessage(chatId, { image: { url: imgUrl }, caption }, { quoted: msg });
                    } catch (_) { /* cae a texto */ }
                }
                return sock.sendMessage(chatId, { text: caption }, { quoted: msg });
            };

            try {
                const cacheKey = `char:${q.toLowerCase()}`;
                let characters = getApiCache(cacheKey);

                if (!characters) {
                    // Buscar hasta 5 resultados para encontrar el mejor match
                    try {
                        const res = await fetchWithRetry(`https://api.jikan.moe/v4/characters?q=${encodeURIComponent(q)}&limit=5`, { timeout: 8000 }, 3, 1000);
                        if (res.data.data && res.data.data.length > 0) {
                            characters = res.data.data;
                            setApiCache(cacheKey, characters);
                        }
                    } catch (_) { /* cae al respaldo AniList */ }
                }

                if (characters && characters.length > 0) {
                    // Buscar el mejor match por nombre exacto o coincidencia parcial
                    const qLower = q.toLowerCase();
                    const c = characters.find(ch =>
                        ch.name.toLowerCase() === qLower ||
                        (ch.name_kanji && ch.name_kanji.toLowerCase() === qLower)
                    ) || characters.find(ch =>
                        ch.name.toLowerCase().includes(qLower) ||
                        (ch.name_kanji && ch.name_kanji.toLowerCase().includes(qLower))
                    ) || characters[0]; // fallback al primero si no hay match exacto

                    // Asegurar que la bio sea traducida a español
                    const bioText = c.about || 'Sin descripción disponible.';
                    const bio = await traducirConCache(bioText, 'biografía');
                    return mandarPersonaje(c.name, c.name_kanji, c.favorites, bio, c.images?.jpg?.image_url);
                }

                // Respaldo AniList cuando Jikan no trae nada o está limitado
                const ac = await anilist.buscarPersonaje(q);
                if (!ac) return sock.sendMessage(chatId, { text: '❌ No se encontró ese personaje en Jikan ni en AniList.' }, { quoted: msg });
                const bioEs = await traducirConCache(ac.bio, 'biografía');
                return mandarPersonaje(ac.nombre, ac.nativo, ac.favoritos, bioEs, ac.portada);
            } catch (e) {
                console.error('❌ [personaje] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al buscar personaje. Intenta con otro nombre.' }, { quoted: msg });
            }
        }

        if (start === '!estudio') {
            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '🎬 Uso: !estudio <nombre>' }, { quoted: msg });
            try {
                const cacheKey = `studio:${q.toLowerCase()}`;
                let s = getApiCache(cacheKey);
                if (!s) {
                    try {
                        const res = await fetchWithRetry(`https://api.jikan.moe/v4/producers?q=${encodeURIComponent(q)}&limit=1`, { timeout: 8000 }, 3, 1000);
                        if (res.data.data[0]) { s = res.data.data[0]; setApiCache(cacheKey, s); }
                    } catch (_) { /* cae al respaldo AniList */ }
                }
                if (s) {
                    const caption = `🎬 *Estudio:* ${s.titles[0]?.title}\n📅 *Est:* ${s.established || '?'}\n🔗 *Web:* ${s.url}`;
                    if (s.images?.jpg?.image_url) {
                        try {
                            return sock.sendMessage(chatId, { image: { url: s.images.jpg.image_url }, caption }, { quoted: msg });
                        } catch (_) { /* cae a texto */ }
                    }
                    return sock.sendMessage(chatId, { text: caption }, { quoted: msg });
                }
                // Respaldo AniList (Jikan caído o sin resultado)
                const est = await anilist.buscarEstudio(q);
                if (!est) return sock.sendMessage(chatId, { text: '❌ No encontrado en Jikan ni en AniList.' }, { quoted: msg });
                let txtEst = `🎬 *Estudio:* ${est.nombre}${est.url ? `\n🔗 ${est.url}` : ''}`;
                if (est.top.length > 0) {
                    txtEst += `\n\n⭐ *Sus animes más populares:*`;
                    est.top.slice(0, 5).forEach((t, i) => { txtEst += `\n${i + 1}. ${t.titulo}${t.score ? ` (${t.score}⭐)` : ''}`; });
                }
                const portEst = (est.top.find(t => t.portada) || {}).portada;
                if (portEst) {
                    try {
                        return sock.sendMessage(chatId, { image: { url: portEst }, caption: txtEst }, { quoted: msg });
                    } catch (_) { /* cae a texto */ }
                }
                return sock.sendMessage(chatId, { text: txtEst }, { quoted: msg });
            } catch (e) {
                console.error('❌ [estudio] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al buscar estudio. Intenta de nuevo.' }, { quoted: msg });
            }
        }

        if (start === '!proximo') {
            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '📺 Uso: !proximo <nombre del anime>' }, { quoted: msg });
            try {
                try {
                    const res = await fetchWithRetry(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=1`, { timeout: 8000 }, 3, 1000);
                    if (res.data.data[0]) {
                        const a = res.data.data[0];
                        return sock.sendMessage(chatId, { text: `📺 *${a.title}*\n📡 *Emisión:* ${a.broadcast?.string || 'No disponible'}` });
                    }
                } catch (_) { /* cae al respaldo AniList */ }
                // Respaldo AniList (Jikan caído o sin resultado)
                const p = await anilist.buscarProximo(q);
                if (!p) return sock.sendMessage(chatId, { text: '❌ No encontrado en Jikan ni en AniList.' }, { quoted: msg });
                let txtProx = `📺 *${p.titulo}*\n📡 *Estado:* ${p.estado}`;
                if (p.proxEp && p.proxFecha) txtProx += `\n🗓️ *Ep. ${p.proxEp}:* ${p.proxFecha}`;
                else if (p.inicio) txtProx += `\n🗓️ *Inicio:* ${p.inicio}`;
                else txtProx += `\n🗓️ *Emisión:* fecha por confirmar`;
                if (p.url) txtProx += `\n🔗 ${p.url}`;
                return sock.sendMessage(chatId, { text: txtProx });
            } catch (e) {
                return sock.sendMessage(chatId, { text: '❌ Error al buscar información. Intenta de nuevo.' }, { quoted: msg });
            }
        }

        if (start === '!estrenos') {
            try {
                const res = await fetchWithRetry(`https://api.jikan.moe/v4/schedules`, { timeout: 8000 }, 3, 1000);
                const hoy = res.data.data.slice(0, 10);
                let m = '📅 *ANIME HOY*\n\n';
                hoy.forEach(a => { m += `• ${a.title} (${a.broadcast?.time || '?'})\n`; });
                return sock.sendMessage(chatId, { text: m });
            } catch (e) {
                return sock.sendMessage(chatId, { text: '❌ Error al obtener estrenos.' }, { quoted: msg });
            }
        }

        if (start === '!temporada') {
            try {
                const res = await fetchWithRetry(`https://api.jikan.moe/v4/seasons/now?limit=15`, { timeout: 8000 }, 3, 1000);
                let m = '🌟 *ANIME DE TEMPORADA*\n\n';
                res.data.data.forEach(a => { m += `• ${a.title} [★${a.score || '?'}]\n`; });
                return sock.sendMessage(chatId, { text: m });
            } catch (e) {
                return sock.sendMessage(chatId, { text: '❌ Error al obtener temporada actual.' }, { quoted: msg });
            }
        }

        if (start === '!recomendar') {
            try {
                const cacheKey = 'recomendaciones_anime';
                let animeList = getApiCache(cacheKey);
                
                if (!animeList) {
                    // Usar endpoint de temporada actual con buena puntuación
                    const res = await fetchWithRetry(`https://api.jikan.moe/v4/seasons/now?filter=tv&limit=25`, { timeout: 10000 }, 3, 1000);
                    // Filtrar solo animes con score >= 7 para recomendaciones de calidad
                    animeList = res.data.data.filter(a => a.score && a.score >= 7);
                    if (animeList.length === 0) animeList = res.data.data; // fallback si no hay con score alto
                    setApiCache(cacheKey, animeList);
                }
                
                const a = animeList[Math.floor(Math.random() * animeList.length)];
                
                // Asegurar sinopsis en español
                let synopsisText = a.synopsis || 'Sin sinopsis disponible.';
                const sinopsis = await traducirConCache(synopsisText, 'resumen');
                const sinopsisCorta = sinopsis.length > 300 ? sinopsis.substring(0, 300) + '...' : sinopsis;
                
                const generos = a.genres?.map(g => g.name).join(', ') || 'Desconocido';
                const caption = `💡 *Te recomiendo:* ${a.title}\n\n⭐ *Calificación:* ${a.score || 'N/A'}/10\n🎭 *Géneros:* ${generos}\n📺 *Episodios:* ${a.episodes || '?'}\n\n📖 *Sinopsis:*\n${sinopsisCorta}`;

                if (a.images?.jpg?.image_url) {
                    return sock.sendMessage(chatId, { image: { url: a.images.jpg.image_url }, caption }, { quoted: msg });
                }
                return sock.sendMessage(chatId, { text: caption }, { quoted: msg });
            } catch (e) { 
                console.error('❌ [recomendar] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al obtener recomendación. Intenta de nuevo.' }, { quoted: msg }); 
            }
        }

        if (start === '!random') {
            try {
                // Intentar hasta 3 veces si falla
                let a = null;
                let attempts = 0;
                const maxAttempts = 3;
                
                while (!a && attempts < maxAttempts) {
                    try {
                        const res = await fetchWithRetry(`https://api.jikan.moe/v4/random/anime`, { timeout: 10000 }, 2, 500);
                        a = res.data.data;
                        // Ignorar resultados sin título o sin imagen
                        if (!a || !a.title) {
                            a = null;
                            attempts++;
                            if (attempts < maxAttempts) await delay(500);
                        }
                    } catch (err) {
                        attempts++;
                        if (attempts < maxAttempts) await delay(500);
                    }
                }
                
                if (!a) {
                    return sock.sendMessage(chatId, { text: '❌ No se pudo obtener un anime aleatorio. Intenta de nuevo.' }, { quoted: msg });
                }
                
                // Asegurar sinopsis en español
                let synopsisText = a.synopsis || 'Sin sinopsis disponible.';
                const sinopsis = await traducirConCache(synopsisText, 'resumen');
                const sinopsisCorta = sinopsis.length > 300 ? sinopsis.substring(0, 300) + '...' : sinopsis;
                
                const generos = a.genres?.map(g => g.name).join(', ') || 'Desconocido';
                const caption = `🎲 *Anime al Azar:* ${a.title}\n\n⭐ *Calificación:* ${a.score || 'N/A'}/10\n🎭 *Géneros:* ${generos}\n📺 *Episodios:* ${a.episodes || '?'}\n📅 *Estado:* ${a.status || '?'}\n\n📖 *Sinopsis:*\n${sinopsisCorta}`;

                if (a.images?.jpg?.image_url) {
                    return sock.sendMessage(chatId, { image: { url: a.images.jpg.image_url }, caption }, { quoted: msg });
                }
                return sock.sendMessage(chatId, { text: caption }, { quoted: msg });
            } catch (e) { 
                console.error('❌ [random] Error:', e.message);
                return sock.sendMessage(chatId, { text: '❌ Error al obtener anime aleatorio.' }, { quoted: msg }); 
            }
        }

        if (start === '!trace') {
            const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
            const media = msg.message?.imageMessage || quoted?.imageMessage;
            if (!media) return sock.sendMessage(chatId, { text: '🖼️ Responde a una imagen con !trace' });
            await sock.sendMessage(chatId, { text: '🔍 Buscando...' });
            try {
                const buffer = await downloadMediaMessage(quoted ? { message: quoted } : msg, 'buffer', {});
                const tres = await axios.post('https://api.trace.moe/search', buffer, { headers: { 'Content-Type': 'image/jpeg' } });
                const r = tres.data.result[0];
                return sock.sendMessage(chatId, { text: `🎞️ *ENCONTRADO!*\n📺 *Anime:* ${r.anilist?.title?.romaji || '?'}\n✅ *Similitud:* ${(r.similarity * 100).toFixed(2)}%` });
            } catch (e) { return sock.sendMessage(chatId, { text: '❌ Error.' }); }
        }

        if (start === '!news') {
            try {
                // Wikimedia y la mayoría de feeds bloquean peticiones sin UA;
                // además sin timeout el comando se colgaba para siempre.
                const UA = { 'User-Agent': 'DikybotWA/1.0 (WhatsApp Bot)' };
                let xml = null;
                const feeds = ['https://somoskudasai.com/feed/', 'https://www.animenewsnetwork.com/newsroom/rss.xml'];
                for (const feed of feeds) {
                    try {
                        const r = await axios.get(feed, { timeout: 10000, headers: UA, maxContentLength: 2 * 1024 * 1024 });
                        if (r.data) { xml = r.data; break; }
                    } catch (_) { /* probar siguiente feed */ }
                }
                if (!xml) return sock.sendMessage(chatId, { text: '❌ No pude traer las noticias ahora. Intenta en unos minutos.' }, { quoted: msg });
                const items = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<link>([^<]+)<\/link>/g)].slice(0, 5);
                if (items.length === 0) return sock.sendMessage(chatId, { text: '❌ No encontré noticias en el feed. Intenta más tarde.' }, { quoted: msg });
                let m = '📰 *NOTICIAS ANIME*\n━━━━━━━━━━━━━━\n';
                for (const it of items) {
                    m += `\n• *${it[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()}*\n🔗 ${it[2].trim()}\n`;
                }
                return sock.sendMessage(chatId, { text: m }, { quoted: msg });
            } catch (e) { return sock.sendMessage(chatId, { text: '❌ No pude traer las noticias ahora. Intenta en unos minutos.' }, { quoted: msg }); }
        }

        if (start === '!wiki') {
            const q = args.join(' ');
            if (!q) return sock.sendMessage(chatId, { text: '📖 Uso: !wiki <tema>' }, { quoted: msg });
            try {
                // Paso 1: Buscar el título correcto usando la API de búsqueda de Wikipedia
                // (Wikimedia devuelve 403 a peticiones sin User-Agent descriptivo)
                const UA = { 'User-Agent': 'DikybotWA/1.0 (WhatsApp Bot)' };
                const searchRes = await axios.get(`https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=1&format=json`, { timeout: 8000, headers: UA });
                const searchResults = searchRes.data?.query?.search;
                if (!searchResults || searchResults.length === 0) {
                    return sock.sendMessage(chatId, { text: `❌ No se encontró ningún artículo sobre *"${q}"* en Wikipedia.` }, { quoted: msg });
                }
                const pageTitle = searchResults[0].title;

                // Paso 2: Obtener el resumen con el título exacto (usando guiones bajos)
                const wikiTitle = pageTitle.replace(/ /g, '_');
                const res = await axios.get(`https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`, { timeout: 8000, headers: UA });
                const data = res.data;

                let wikiText = `📖 *WIKIPEDIA: ${data.title}*\n━━━━━━━━━━━━━━\n\n${data.extract}\n\n━━━━━━━━━━━━━━\n🔗 ${data.content_urls?.mobile?.page || ''}`;

                // Si hay imagen, enviar por URL directa (sin descargar buffer)
                if (data.thumbnail?.source) {
                    try {
                        return sock.sendMessage(chatId, { image: { url: data.thumbnail.source }, caption: wikiText }, { quoted: msg });
                    } catch (imgErr) {
                        return sock.sendMessage(chatId, { text: wikiText }, { quoted: msg });
                    }
                }
                return sock.sendMessage(chatId, { text: wikiText }, { quoted: msg });
            } catch (e) {
                console.error('❌ [wiki] Error:', e.message);
                return sock.sendMessage(chatId, { text: `❌ Error al buscar *"${q}"* en Wikipedia.` }, { quoted: msg });
            }
        }
    }
};

// ============================================================
//     REGISTRO DE VALIDACIONES (se hace DESPUÉS de cargar comandos)
// ============================================================

function registerMediaValidations(registerFn) {
    // Comandos que requieren término de búsqueda
    const searchCommands = ['!anime', '!personaje', '!estudio', '!manga', '!proximo', '!wiki'];
    searchCommands.forEach(cmd => {
        registerFn(cmd, {
            args: { min: 1 },
            query: { min: 2, max: 100, fieldName: 'Término de búsqueda' },
            usage: `${cmd} <nombre>`
        });
    });

    // Comandos que no requieren argumentos
    registerFn('!recomendar', { args: { min: 0, max: 0 } });
    registerFn('!random', { args: { min: 0, max: 0 } });
    registerFn('!estrenos', { args: { min: 0, max: 0 } });
    registerFn('!temporada', { args: { min: 0, max: 0 } });
    registerFn('!waifu', { args: { min: 0, max: 1 } });
}

module.exports.registerMediaValidations = registerMediaValidations;
