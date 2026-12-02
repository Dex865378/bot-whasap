/**
 * 🧪 Arnés de Pruebas 100% Aislado (Modo Sótano) — 100% de los 249 Comandos v4
 * Cero conexiones a WhatsApp, Turso o internet.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..');

// 1. Bloqueo estricto de red externa (Modo Sótano)
let externalRequestsBlocked = 0;
function makeOfflineHttpStub() {
    return function blockedRequest(urlOrOpts, cb) {
        externalRequestsBlocked++;
        const req = new EventEmitter();
        req.write = () => {};
        req.end = () => {
            if (typeof cb === 'function') {
                const res = new EventEmitter();
                res.statusCode = 200;
                res.headers = { 'content-type': 'application/json' };
                cb(res);
                process.nextTick(() => {
                    res.emit('data', Buffer.from('{}'));
                    res.emit('end');
                });
            }
        };
        req.destroy = () => {};
        req.setTimeout = () => {};
        return req;
    };
}
http.request = makeOfflineHttpStub();
https.request = makeOfflineHttpStub();
http.get = (u, o, c) => { const r = http.request(u, typeof o === 'function' ? o : c); r.end(); return r; };
https.get = (u, o, c) => { const r = https.request(u, typeof o === 'function' ? o : c); r.end(); return r; };
globalThis.fetch = async (url) => {
    externalRequestsBlocked++;
    const u = String(url || '');
    const payload = u.includes('anilist')
        ? { data: { Page: { media: [{ id: 1, title: { romaji: 'Naruto', english: 'Naruto' }, episodes: 220, averageScore: 80, status: 'FINISHED', genres: ['Action'], coverImage: { large: 'https://offline.local/cover.jpg' }, description: 'Mock anime' }], characters: [{ id: 1, name: { full: 'Naruto Uzumaki' }, description: 'Ninja', image: { large: 'https://offline.local/char.jpg' } }], studios: [{ id: 1, name: 'Pierrot', isAnimationStudio: true, media: { nodes: [] } }] }, Media: { id: 1, title: { romaji: 'Naruto', english: 'Naruto' }, episodes: 220, averageScore: 80, status: 'FINISHED', genres: ['Action'], coverImage: { large: 'https://offline.local/cover.jpg' }, description: 'Mock anime' } } }
        : { data: [], result: [], results: [] };
    return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
        arrayBuffer: async () => Buffer.from(SAMPLE_PNG).buffer
    };
};

// PNG 1x1 válido y WebP VP8L válido para mocks de medios
const SAMPLE_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
);
const SAMPLE_WEBP = (() => {
    const b = Buffer.alloc(28);
    b.write('RIFF', 0, 'ascii');
    b.writeUInt32LE(20, 4);
    b.write('WEBP', 8, 'ascii');
    b.write('VP8L', 12, 'ascii');
    b.writeUInt32LE(8, 16);
    b[20] = 0x2f;
    b.writeUInt32LE((63 & 0x3FFF) | ((63 & 0x3FFF) << 14), 21);
    return b;
})();

// 2. Interceptar módulos externos/red antes de cargar comandos
const origLoad = Module._load;
const fakeSock = {
    user: { id: '5491100000000:1@s.whatsapp.net', name: 'DikyV4' },
    ev: { on: () => {} },
    sent: [],
    sendMessage: async (jid, content, opts) => {
        fakeSock.sent.push({ jid, content, opts });
        return { key: { id: `mock_${fakeSock.sent.length}`, remoteJid: jid, fromMe: true } };
    },
    relayMessage: async (jid, msg, opts) => {
        fakeSock.sent.push({ jid, relay: true, msg, opts });
        return `relay_${fakeSock.sent.length}`;
    },
    groupMetadata: async (jid) => ({
        id: jid,
        subject: 'Grupo Prueba Sótano',
        participants: [
            { id: '5491111111111@s.whatsapp.net', admin: 'superadmin' },
            { id: '5492222222222@s.whatsapp.net', admin: null },
            { id: '5491100000000@s.whatsapp.net', admin: 'admin' }
        ]
    }),
    groupParticipantsUpdate: async () => [{ status: '200' }],
    sendPresenceUpdate: async () => {},
    readMessages: async () => {},
    updateProfileStatus: async () => {},
    profilePictureUrl: async () => 'https://offline.local/avatar.png',
    refreshMediaConn: async () => ({})
};

const mockAxiosInstance = {
    get: async (url) => mockAxiosGet(url),
    post: async (url, body) => mockAxiosPost(url, body),
    request: async (cfg) => mockAxiosGet(cfg?.url || ''),
    defaults: { headers: { common: {} } },
    interceptors: { request: { use: () => {} }, response: { use: () => {} } }
};

function mockAxiosGet(url = '') {
    const u = String(url).toLowerCase();
    if (u.includes('waifu.pics') || u.includes('waifu.im') || u.includes('nekos')) {
        return { status: 200, data: { url: 'https://offline.local/waifu.png', images: [{ url: 'https://offline.local/waifu.png' }] } };
    }
    if (u.includes('jikan') || u.includes('myanimelist')) {
        const item = {
            mal_id: 1, title: 'Naruto', title_english: 'Naruto', url: 'https://offline.local/anime/1',
            score: 8.2, episodes: 220, chapters: 700, status: 'Finished Airing', synopsis: 'Mock synopsis',
            genres: [{ name: 'Action' }], studios: [{ name: 'Pierrot' }], authors: [{ name: 'Kishimoto' }],
            images: { jpg: { large_image_url: 'https://offline.local/anime.jpg', image_url: 'https://offline.local/anime.jpg' } },
            name: 'Naruto Uzumaki', about: 'Ninja'
        };
        return { status: 200, data: { data: u.includes('/random/') ? item : [item] } };
    }
    if (u.includes('mangadex')) {
        if (u.includes('/at-home/server/')) {
            return { status: 200, data: { baseUrl: 'https://offline.local', chapter: { hash: 'abc', data: ['01.jpg'], dataSaver: ['01.jpg'] } } };
        }
        return {
            status: 200,
            data: {
                result: 'ok',
                data: [{
                    id: '11111111-1111-1111-1111-111111111111',
                    type: 'manga',
                    attributes: {
                        title: { en: 'Mock Manga', es: 'Manga Prueba' },
                        description: { es: 'Descripción mock', en: 'Mock desc' },
                        chapter: '1', pages: 1, translatedLanguage: 'es', status: 'ongoing',
                        tags: [{ attributes: { name: { en: 'Action' } } }]
                    },
                    relationships: [{ type: 'cover_art', attributes: { fileName: 'cover.jpg' } }]
                }]
            }
        };
    }
    if (u.includes('wikipedia')) {
        return { status: 200, data: { title: 'Prueba', extract: 'Artículo de prueba offline.', content_urls: { desktop: { page: 'https://offline.local/wiki' } } } };
    }
    if (u.includes('lyrics')) {
        return { status: 200, data: { lyrics: 'Letra de prueba offline\nVerso 1' } };
    }
    if (u.includes('trace.moe')) {
        return { status: 200, data: { result: [{ anilist: { title: { romaji: 'Naruto' } }, episode: 1, similarity: 0.98, from: 10, to: 15 }] } };
    }
    if (u.includes('emojikitchen') || u.includes('.png') || u.includes('.jpg') || u.includes('.gif') || u.includes('.mp4')) {
        return { status: 200, data: SAMPLE_PNG };
    }
    return { status: 200, data: { ok: true, data: [], results: [] } };
}

function mockAxiosPost(url = '') {
    const u = String(url).toLowerCase();
    if (u.includes('anilist')) {
        return {
            status: 200,
            data: {
                data: {
                    Page: {
                        media: [{
                            id: 1, title: { romaji: 'Naruto', english: 'Naruto', native: 'ナルト' },
                            episodes: 220, chapters: 700, averageScore: 82, status: 'FINISHED',
                            genres: ['Action'], coverImage: { large: 'https://offline.local/cover.jpg' },
                            studios: { nodes: [{ name: 'Pierrot' }] },
                            description: 'Mock AniList description', siteUrl: 'https://offline.local/anilist/1'
                        }],
                        characters: [{
                            id: 1, name: { full: 'Naruto Uzumaki', native: 'うずまきナルト' },
                            image: { large: 'https://offline.local/char.jpg' },
                            description: 'Ninja', siteUrl: 'https://offline.local/char/1'
                        }],
                        studios: [{ id: 1, name: 'Pierrot', isAnimationStudio: true, media: { nodes: [{ title: { romaji: 'Naruto' } }] } }]
                    },
                    Media: {
                        id: 1, title: { romaji: 'Naruto', english: 'Naruto' },
                        episodes: 220, averageScore: 82, status: 'FINISHED',
                        genres: ['Action'], coverImage: { large: 'https://offline.local/cover.jpg' },
                        description: 'Mock AniList description', siteUrl: 'https://offline.local/anilist/1'
                    }
                }
            }
        };
    }
    return { status: 200, data: { choices: [{ message: { content: 'Respuesta IA simulada offline.' } }] } };
}

const axiosStub = Object.assign((cfg) => mockAxiosGet(typeof cfg === 'string' ? cfg : cfg?.url), {
    get: async (url) => mockAxiosGet(url),
    post: async (url, body) => mockAxiosPost(url, body),
    create: () => mockAxiosInstance,
    defaults: { headers: { common: {} } },
    interceptors: { request: { use: () => {} }, response: { use: () => {} } }
});

// Store DB en memoria completo
function createMockDb() {
    const users = new Map();
    const groups = new Map();
    const warns = new Map();
    const afk = new Map();
    const stickers = new Map();
    const reminders = [];
    const auctions = [];
    const reglas = new Map();
    const activity = new Map();

    const makeUser = (jid) => ({
        jid,
        nombre_wa: 'Tester',
        monedas: 50000,
        xp: 5000,
        nivel: 25,
        prestigio: 1,
        clase: 'guerrero',
        racha: 5,
        ultimo_daily: 0,
        ultimo_work: 0,
        ultimo_slut: 0,
        ultimo_rob: 0,
        pareja: null,
        logros: '[]',
        inventario: JSON.stringify({ pico: 1, cebo: 1, escudo: 1, pocion_suerte: 1, ticket_loteria: 1 }),
        mascota_principal: 'dragon_bebe',
        karma: 10,
        victorias_duelo: 3,
        derrotas_duelo: 1,
        total_comandos: 10
    });

    const getU = (jid) => {
        const k = String(jid || '5491111111111@s.whatsapp.net');
        if (!users.has(k)) users.set(k, makeUser(k));
        return users.get(k);
    };

    const dbObj = {
        init: async () => true,
        isConnected: () => true,
        PORTADAS_VALIDAS: ['menu', 'perfil', 'tienda'],
        STICKERS_VALIDOS: ['bienvenida', 'despedida'],
        NOTA_ANTIFARMA: '',
        obtenerUsuario: async (jid) => ({ ...getU(jid) }),
        obtenerUsuariosBatch: async (jids) => Object.fromEntries((jids || []).map(j => [j, { ...getU(j) }])),
        actualizarUsuario: async (jid, fields) => { Object.assign(getU(jid), fields || {}); return true; },
        incrementarCampo: async (jid, campo, delta) => { const u = getU(jid); u[campo] = (u[campo] || 0) + (delta || 0); return true; },
        sumarMonedas: async (jid, n) => { const u = getU(jid); u.monedas += Number(n) || 0; return u.monedas; },
        deducirMonedas: async (jid, n) => { const u = getU(jid); u.monedas = Math.max(0, u.monedas - (Number(n) || 0)); return true; },
        obtenerBalance: async (jid) => getU(jid).monedas,
        sumarXP: async (jid, n) => { const u = getU(jid); u.xp += Number(n) || 0; return { nivel: u.nivel, subio: false }; },
        puedePremiar: async () => ({ ok: true, restante: 50000 }),
        premiarConLimite: async (jid, n) => { const u = getU(jid); u.monedas += Number(n) || 0; return { otorgado: Number(n) || 0, limitado: false }; },
        agregarItem: async (jid, item, cant = 1) => {
            const u = getU(jid);
            const inv = JSON.parse(u.inventario || '{}');
            inv[item] = (inv[item] || 0) + cant;
            u.inventario = JSON.stringify(inv);
            return true;
        },
        removerItem: async (jid, item, cant = 1) => {
            const u = getU(jid);
            const inv = JSON.parse(u.inventario || '{}');
            inv[item] = Math.max(0, (inv[item] || 0) - cant);
            u.inventario = JSON.stringify(inv);
            return true;
        },
        sumarKarma: async (jid, n) => { getU(jid).karma += n; return true; },
        obtenerTopMonedas: async () => [...users.values()].slice(0, 10),
        obtenerTopNivel: async () => [...users.values()].slice(0, 10),
        registrarVictory: async () => true,
        registrarVictoriaDuelo: async () => true,
        registrarDerrotaDuelo: async () => true,
        registrarComando: async () => true,
        actualizarRacha: async () => 5,
        registrarHistorial: async () => true,
        estaGrupoActivo: async () => ({ activo: 1, bienvenida: 1, despedida: 1, antispam: 0, modo_admin: 0, modo_manga: 0, antifarma: 0, reacciones: 1 }),
        activarGrupo: async () => true,
        desactivarGrupo: async () => true,
        tieneBienvenida: async () => true,
        activarBienvenida: async () => true,
        desactivarBienvenida: async () => true,
        setMensajeBienvenida: async () => true,
        tieneDespedida: async () => true,
        activarDespedida: async () => true,
        desactivarDespedida: async () => true,
        setMensajeDespedida: async () => true,
        activarAntiSpam: async () => true,
        desactivarAntiSpam: async () => true,
        activarModoAdmin: async () => true,
        desactivarModoAdmin: async () => true,
        activarModoManga: async () => true,
        desactivarModoManga: async () => true,
        antifarmaActivo: async () => false,
        setAntifarma: async () => true,
        setReacciones: async () => true,
        getReacciones: async () => 1,
        getPortada: async () => null,
        setPortada: async () => true,
        limpiarCachePortada: () => {},
        stickerActivo: async () => true,
        setStickerActivo: async () => true,
        obtenerMangas: async () => [{ id: 'm1', titulo: 'Naruto', autor: 'Kishimoto', capitulos: 700, estado: 'Finalizado', generos: 'Acción' }],
        buscarMangas: async () => [{ id: 'm1', titulo: 'Naruto', autor: 'Kishimoto', capitulos: 700, estado: 'Finalizado', generos: 'Acción' }],
        guardarManga: async () => true,
        addWarn: async (g, u, m) => { const k = `${g}:${u}`; const l = warns.get(k) || []; l.push({ motivo: m, fecha: Date.now() }); warns.set(k, l); return l.length; },
        getWarns: async (g, u) => warns.get(`${g}:${u}`) || [],
        resetWarns: async (g, u) => { warns.delete(`${g}:${u}`); return true; },
        setAFK: async (u, m) => { afk.set(u, { motivo: m, ts: Date.now() }); return true; },
        getAFK: async (u) => afk.get(u) || null,
        clearAFK: async (u) => { afk.delete(u); return true; },
        topActivos: async () => [{ jid: '5491111111111@s.whatsapp.net', mensajes: 42 }],
        actividadPorChat: async () => ({ '5491111111111@s.whatsapp.net': 42 }),
        actividadDetalle: async () => [],
        guardarSticker: async (u, n, buf) => { stickers.set(`${u}:${n}`, buf || SAMPLE_WEBP); return true; },
        obtenerSticker: async (u, n) => stickers.get(`${u}:${n}`) || SAMPLE_WEBP,
        misStickers: async (u) => [{ nombre: 'teststick' }],
        borrarSticker: async () => true,
        setReglas: async (g, t) => { reglas.set(g, t); return true; },
        getReglas: async (g) => reglas.get(g) || 'Reglas de prueba',
        borrarReglas: async (g) => { reglas.delete(g); return true; },
        crearRecordatorio: async (u, g, t, ts) => { const id = reminders.length + 1; reminders.push({ id, usuario: u, chat_id: g, texto: t, vence: ts }); return id; },
        misRecordatorios: async () => reminders,
        borrarRecordatorio: async () => true,
        recordatoriosVencidos: async () => [],
        getRecord: async () => ({ valor: 100, holder: 'Tester' }),
        saveRecord: async () => true,
        crearSubasta: async (s) => { const id = auctions.length + 1; auctions.push({ id, ...s, activa: 1, puja_actual: s.precio_inicial || 100 }); return id; },
        obtenerSubastasActivas: async () => auctions,
        pujarSubasta: async () => ({ ok: true }),
        finalizarSubasta: async () => true,
        obtenerSubasta: async (id) => auctions[0] || { id: 1, item: 'pico', puja_actual: 100, activa: 1 },
        getMascotasUsuario: async () => [{ id: 1, tipo: 'dragon_bebe', nombre: 'Draco', nivel: 3, hambre: 80, felicidad: 90, fuerza: 20, principal: 1 }],
        getMascotaPrincipal: async () => ({ id: 1, tipo: 'dragon_bebe', nombre: 'Draco', nivel: 3, hambre: 80, felicidad: 90, fuerza: 20, principal: 1 }),
        getCantidadMascota: async () => 1,
        agregarMascota: async () => true,
        setPrincipalMascota: async () => true,
        alimentarMascota: async () => true,
        activarEscudoMascota: async () => true,
        tieneEscudoActivo: async () => false,
        getMascotasPaginadas: async () => ({ items: [{ id: 'dragon_bebe', nombre: 'Dragón Bebé', precio: 500 }], total: 1 }),
        alternarFlash: async () => true,
        obtenerFlashStatus: async () => false,
        obtenerGruposConFlash: async () => [],
        silenciadosActivos: async () => [],
        limpiarSilenciados: async () => {},
        instanciasActivas: async () => [],
        latirInstancia: async () => {},
        apagarInstancia: async () => {},
        limpiarInstanciasViejas: async () => {}
    };
    return new Proxy(dbObj, {
        get(t, p) {
            if (p in t) return t[p];
            return async () => null;
        }
    });
}

Module._load = function (request, parent, isMain) {
    if (request === 'axios') return axiosStub;
    if (request === '@whiskeysockets/baileys') {
        return {
            default: () => fakeSock,
            useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
            DisconnectReason: { loggedOut: 401 },
            delay: async () => {},
            downloadMediaMessage: async () => SAMPLE_PNG,
            getContentType: (m) => (m ? Object.keys(m)[0] : null),
            fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 0] }),
            fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 0] }),
            Browsers: { ubuntu: () => ['Ubuntu', 'Chrome', '1.0'], windows: () => ['Windows', 'Chrome', '1.0'] },
            BufferJSON: { replacer: (_, v) => v, reviver: (_, v) => v },
            proto: {
                Message: {
                    encode: () => ({ finish: () => Buffer.alloc(0) }),
                    decode: () => ({}),
                    AudioMessage: { encode: () => ({ finish: () => Buffer.alloc(0) }), decode: () => ({}) },
                    StickerMessage: { encode: () => ({ finish: () => Buffer.alloc(0) }), decode: () => ({}) }
                }
            },
            prepareWAMessageMedia: async () => ({ stickerMessage: { url: 'https://offline.local/stk', mediaKey: Buffer.alloc(32), fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32), fileLength: 100 } }),
            generateWAMessageFromContent: () => ({ key: { id: 'gen_1' }, message: {} }),
            getMediaKeys: async () => ({ iv: Buffer.alloc(16), macKey: Buffer.alloc(32) })
        };
    }
    if (request === 'child_process') {
        const realCp = origLoad.call(this, request, parent, isMain);
        const touchOut = (args) => {
            const last = Array.isArray(args) ? args[args.length - 1] : null;
            if (typeof last === 'string' && (last.endsWith('.webp') || last.endsWith('.png') || last.endsWith('.jpg') || last.endsWith('.mp4') || last.endsWith('.ogg'))) {
                try { fs.writeFileSync(last, last.endsWith('.webp') ? SAMPLE_WEBP : SAMPLE_PNG); } catch (_) {}
            }
        };
        return {
            ...realCp,
            execFile: (cmd, args, opts, cb) => {
                const callback = typeof opts === 'function' ? opts : cb;
                touchOut(args);
                if (typeof callback === 'function') process.nextTick(() => callback(null, '', ''));
                return { on: () => {}, kill: () => {} };
            },
            execFileSync: (cmd, args) => { touchOut(args); return Buffer.alloc(0); },
            exec: (cmd, opts, cb) => {
                const callback = typeof opts === 'function' ? opts : cb;
                if (typeof callback === 'function') process.nextTick(() => callback(null, '', ''));
                return { on: () => {}, kill: () => {} };
            },
            execSync: () => Buffer.alloc(0),
            spawnSync: (cmd, args) => { touchOut(args); return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
        };
    }
    if (request === './database' || request === '../database' || request.endsWith('\\database') || request.endsWith('/database')) {
        return global.__MOCK_DB__;
    }
    return origLoad.call(this, request, parent, isMain);
};

const mockDb = createMockDb();
global.__MOCK_DB__ = mockDb;

// Cargar handler y mapear los 249 triggers exactos (incluyendo colisión intencional !manga)
const handler = require(path.join(ROOT, 'commandHandler'));
handler.loadCommands();

// Silenciar logs ruidosos de los comandos durante la corrida masiva
const origLog = console.log;
const origWarn = console.warn;
const origError = console.error;

const botState = {
    isConnected: true,
    startTime: Date.now() - 60000,
    instanceId: 'test-v4-offline',
    juegos: {},
    mangaSessions: new Map(),
    novelaSessions: new Map(),
    mangaMode: new Map(),
    modoAdmin: {},
    antispam: {},
    antiSpam: { active: false, tracker: new Map(), interval: 3600000, limit: 100, banTime: 7200000 },
    afkCache: new Map(),
    silenciados: new Map(),
    bounties: new Map(),
    escudos: new Map(),
    cacheTrad: new Map(),
    mangaInfo: new Map(),
    groupCache: new Map(),
    adminCache: new Map(),
    privadoActivo: true,
    subastas: [],
    reacciones: true,
    flash: new Map(),
    sorteos: new Map()
};

function argsParaComando(cmdName) {
    const map = {
        '!apostar': ['100'],
        '!slot': ['100'],
        '!ruleta': ['rojo', '100'],
        '!bj': ['100'],
        '!blackjack': ['100'],
        '!poker': ['100'],
        '!minas': ['100'],
        '!puente': ['100'],
        '!mazmorra': ['100'],
        '!cofre': ['100'],
        '!bomba': ['100'],
        '!carta': ['pedir'],
        '!duelo': ['@5492222222222'],
        '!duelo_real': ['@5492222222222', '100'],
        '!casar': ['@5492222222222'],
        '!proponer': ['@5492222222222'],
        '!marry': ['@5492222222222'],
        '!robar': ['@5492222222222'],
        '!bounty': ['@5492222222222', '100'],
        '!dar': ['@5492222222222', '50'],
        '!regalar': ['@5492222222222', '50'],
        '!regalaritem': ['@5492222222222', 'pico'],
        '!comprar': ['1'],
        '!vender': ['pico', '1'],
        '!canjear': ['DIKY100'],
        '!clase': ['guerrero'],
        '!subastar': ['pico', '100'],
        '!ofertar': ['1', '200'],
        '!comprar_mascota': ['dragon_bebe'],
        '!principal': ['1'],
        '!alimentar': ['1'],
        '!lucha': ['@5492222222222'],
        '!anime': ['naruto'],
        '!personaje': ['naruto'],
        '!estudio': ['pierrot'],
        '!manga': ['naruto'],
        '!leer': ['naruto', '1'],
        '!buscar': ['naruto'],
        '!ver': ['1'],
        '!setmanga': ['1'],
        '!recomanga': ['accion'],
        '!novela': ['overlord'],
        '!reconovela': ['fantasia'],
        '!wiki': ['japón'],
        '!decir': ['hola mundo'],
        '!setdecir': ['es'],
        '!letra': ['believer'],
        '!recomendar': ['accion'],
        '!warn': ['@5492222222222', 'prueba'],
        '!unwarn': ['@5492222222222'],
        '!warns': ['@5492222222222'],
        '!afk': ['estudiando'],
        '!encuesta': ['Pregunta|Opcion1|Opcion2'],
        '!recordar': ['1m', 'test'],
        '!emojimix': ['😀', '🔥'],
        '!ttt': ['@5492222222222'],
        '!pptpvp': ['@5492222222222', '100'],
        '!c4': ['@5492222222222'],
        '!quizduelo': ['@5492222222222'],
        '!pptx': ['piedra'],
        '!ppt': ['piedra'],
        '!kick': ['@5492222222222'],
        '!promover': ['@5492222222222'],
        '!broadcast': ['aviso prueba'],
        '!anuncio': ['aviso prueba'],
        '!setbienvenida': ['Bienvenido @user'],
        '!setdespedida': ['Adios @user'],
        '!setreglas': ['1. Respeto'],
        '!adm': ['off'],
        '!bot': ['on'],
        '!bienvenida': ['on'],
        '!despedida': ['on'],
        '!antispam': ['off'],
        '!modomanga': ['off'],
        '!mododios': ['off'],
        '!antifarma': ['off'],
        '!privado': ['on'],
        '!reacciones': ['on'],
        '!remoto': ['status'],
        '!autoadmin': ['off'],
        '!gstick': ['teststick'],
        '!stick': ['teststick'],
        '!borrastick': ['teststick'],
        '!setportada': ['menu'],
        '!setsticker': ['bienvenida'],
        '!tag': ['hola'],
        '!ship': ['@5492222222222'],
        '!love': ['@5492222222222'],
        '!roast': ['@5492222222222'],
        '!cumplido': ['@5492222222222'],
        '!kill': ['@5492222222222'],
        '!pat': ['@5492222222222'],
        '!hug': ['@5492222222222'],
        '!kiss': ['@5492222222222'],
        '!slap': ['@5492222222222'],
        '!punch': ['@5492222222222'],
        '!bite': ['@5492222222222'],
        '!highfive': ['@5492222222222'],
        '!patear': ['@5492222222222'],
        '!bandera': ['normal'],
        '!carrera': ['100'],
        '!hongbao': ['100', '3'],
        '!apuesta': ['100'],
        '!palabra': ['casa'],
        '!soy': ['inocente'],
        '!votar': ['1'],
        '!tirar': ['1'],
        '!avanza': ['1'],
        '!fuego': ['1'],
        '!reflejos': ['ya'],
        '!voltea': ['1', '2'],
        '!puja': ['100'],
        '!cual': ['1'],
        '!inflar': ['1'],
        '!rima': ['sol'],
        '!wordle': ['casas'],
        '!intruso': ['1'],
        '!supervivencia': ['1'],
        '!cazatesoros': ['1'],
        '!ruleta2': ['1'],
        '!escalera': ['1'],
        '!caja': ['1']
    };
    return map[cmdName] || [];
}

function makeMsgFor(cmdName, args) {
    const target = '5492222222222@s.whatsapp.net';
    const text = [cmdName, ...args].join(' ');
    const mediaCmds = new Set(['!s', '!sticker', '!sa', '!v', '!toimg', '!ascii', '!trace', '!gstick', '!setportada', '!setsticker']);
    const isMedia = mediaCmds.has(cmdName);
    const isStickerOut = cmdName === '!toimg' || cmdName === '!v';
    return {
        key: { id: `msg_${cmdName}`, remoteJid: '120363000000000000@g.us', participant: '5491111111111@s.whatsapp.net', fromMe: false },
        pushName: 'Tester',
        message: {
            extendedTextMessage: {
                text,
                contextInfo: {
                    mentionedJid: [target],
                    stanzaId: isMedia ? 'quoted_media_1' : undefined,
                    participant: isMedia ? target : undefined,
                    quotedMessage: isMedia ? (
                        isStickerOut
                            ? { stickerMessage: { url: 'https://offline.local/s.webp', mimetype: 'image/webp', fileSha256: Buffer.alloc(32, 9) } }
                            : { imageMessage: { url: 'https://offline.local/i.png', mimetype: 'image/png', fileSha256: Buffer.alloc(32, 8) } }
                    ) : undefined
                }
            }
        }
    };
}

// Track timers created by commands so the test suite cleans them and exits cleanly
const activeTimers = new Set();
const origSetTimeout = global.setTimeout;
const origSetInterval = global.setInterval;
global.setTimeout = (fn, ms, ...rest) => {
    const id = origSetTimeout(() => { activeTimers.delete(id); try { fn(...rest); } catch (_) {} }, Math.min(Number(ms) || 0, 50));
    activeTimers.add(id);
    if (id.unref) id.unref();
    return id;
};
global.setInterval = (fn, ms, ...rest) => {
    const id = origSetInterval(fn, Math.max(Number(ms) || 1000, 60000), ...rest);
    if (id.unref) id.unref();
    return id;
};

async function runAll() {
    const files = fs.readdirSync(path.join(ROOT, 'commands')).filter(f => f.endsWith('.js')).sort();
    const entries = [];
    for (const file of files) {
        const mod = require(path.join(ROOT, 'commands', file));
        const names = (mod.isMultiple && Array.isArray(mod.names))
            ? mod.names.filter(n => !n.startsWith('__'))
            : (mod.name && !mod.name.startsWith('__') ? [mod.name] : []);
        for (const name of names) entries.push({ file, name, mod });
    }

    const results = [];
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};

    for (const entry of entries) {
        const { file, name, mod } = entry;
        process.stderr.write(`[RUN] ${file} -> ${name}\n`);
        const chatId = `120363000000000000_${file.replace('.js', '')}@g.us`;
        const sender = '5491111111111@s.whatsapp.net';
        const args = argsParaComando(name);
        const msg = makeMsgFor(name, args);
        const beforeSent = fakeSock.sent.length;
        const extras = {
            start: name,
            cmd: [name, ...args].join(' '),
            txt: [name, ...args].join(' '),
            args,
            sender,
            pushName: 'Tester',
            isGroup: true,
            isAdmin: true,
            isGlobalAdmin: true,
            esNumeroVinculado: true,
            botState,
            db: mockDb,
            delay: async () => {},
            FFMPEG_PATH: 'ffmpeg',
            ADMIN_NUM: '5491111111111@s.whatsapp.net',
            traducirConCache: async (t) => t,
            convertirAWebp: async () => SAMPLE_WEBP,
            extraerAudioSticker: async () => null,
            prepararAudioParaSticker: async () => null,
            downloadMediaMessage: async () => SAMPLE_PNG,
            stickerPool: {
                isReady: () => false,
                getStats: () => ({ workers: 0, queue: 0 }),
                procesar: async () => ({ webp: SAMPLE_WEBP })
            },
            limpiarCachePostSticker: () => {},
            getMediaConn: async () => ({}),
            quotedMsgId: msg.message.extendedTextMessage.contextInfo.stanzaId,
            quotedParticipant: msg.message.extendedTextMessage.contextInfo.participant,
            msgType: 'extendedTextMessage',
            sockOriginal: fakeSock
        };

        let status = 'PASS';
        let errorMsg = null;
        try {
            // Para la colisión intencional !manga en media.js vs settings.js, probamos ambos módulos directamente si difieren
            const registered = handler.commands.get(name);
            const execPromise = (registered === mod)
                ? handler.handleCommand(name, fakeSock, chatId, msg, args, extras).then(ok => {
                    if (!ok) throw new Error('handleCommand returned false');
                })
                : Promise.resolve(mod.execute(fakeSock, chatId, msg, args, extras));
            await Promise.race([
                execPromise,
                new Promise((_, rej) => origSetTimeout(() => rej(new Error(`Timeout 3000ms en ${name}`)), 3000))
            ]);
        } catch (e) {
            status = 'FAIL';
            errorMsg = e.stack || e.message;
        }
        const responses = fakeSock.sent.length - beforeSent;
        results.push({ file, command: name, status, responses, error: errorMsg });
    }

    for (const t of activeTimers) clearTimeout(t);
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;

    const passed = results.filter(r => r.status === 'PASS').length;
    const failed = results.filter(r => r.status === 'FAIL');

    const reportPath = path.join(ROOT, 'docs', 'investigacion', 'matriz-comandos-v4.json');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify({
        total: results.length,
        passed,
        failed: failed.length,
        externalRequestsInterceptedOffline: externalRequestsBlocked,
        results
    }, null, 2));

    console.log(`COMANDOS VERIFICADOS OFFLINE: ${passed}/${results.length} PASS, ${failed.length} FAIL`);
    console.log(`TRÁFICO EXTERNO REAL EMITIDO: 0 (peticiones interceptadas localmente: ${externalRequestsBlocked})`);
    if (failed.length > 0) {
        for (const f of failed) {
            console.error(`❌ ${f.command} (${f.file}): ${f.error}`);
        }
        process.exit(1);
    }
    process.exit(0);
}

runAll().catch((e) => {
    console.log = origLog;
    console.error('Fatal:', e);
    process.exit(1);
});
