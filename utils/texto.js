'use strict';

const { native: rust } = require('./rustBridge');

// Texto de salida del bot: sin pictogramas, flags, ZWJ, tonos, keycaps ni
// adornos tipográficos. No toca acentos, signos, *negritas* ni !comandos.
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3]/gu;
const KEYCAP = /[0-9#*]\uFE0F?\u20E3/gu;
const BANNER = /[\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2605\u2606\u2726\u2727]{2,}/gu;
const KAOMOJI = [
    /¯\\_\(ツ\)_\/¯/gu,
    /\(╯.*?╯︵\s*┻━┻/gu,
    /\(\s*\^[_\-.~]?\^\s*\)/gu,
    /\(づ｡◕‿‿◕｡\)づ/gu
];

function quitarEmojis(texto) {
    if (typeof texto !== 'string' || !texto) return '';
    if (rust && typeof rust.quitarEmojis === 'function') {
        return rust.quitarEmojis(texto);
    }
    let limpio = texto.replace(KEYCAP, ' ');
    for (const re of KAOMOJI) limpio = limpio.replace(re, ' ');
    limpio = limpio.replace(EMOJI, ' ');
    limpio = limpio.replace(BANNER, ' ');
    limpio = limpio.replace(/[ \t]{2,}/g, ' ');
    limpio = limpio.replace(/[ \t]+\n/g, '\n');
    limpio = limpio.replace(/\n{3,}/g, '\n\n');
    limpio = limpio.trim();
    return limpio;
}

// Emojis que son datos del juego (tableros, fichas, resultados), perfil,
// mascotas/animales o !kick. No se limpian.
const COMANDOS_EMOJIS_FUNCIONALES = new Set([
    '!kick', '!ttt', '!wordle', '!ahorcado', '!ahorcado2', '!c4',
    '!pares', '!voltea', '!dados', '!tirar', '!ppt', '!simon',
    '!intruso', '!bingo', '!emojimix', '!mentiroso', '!traidor',
    '!cazatesoros', '!ruleta2', '!botella', '!globo', '!maraton',
    '!fuego', '!reflejos', '!naval', '!pvp', '!esgrima', '!carrera2',
    '!bandera', '!trivia', '!quiz', '!quizanime', '!adivina', '!minas',
    '!slot', '!ruleta', '!apostar', '!bj', '!blackjack', '!poker',
    '!ruleta_rusa', '!bomba', '!quizduelo',
    '!perfil', '!p', '!profile', '!inventario',
    '!mascotas', '!dinosaurios', '!aves', '!dragones', '!acuaticos',
    '!salvajes', '!miticos', '!parque', '!principal', '!alimentar',
    '!escudo', '!lucha', '!aceptar_lucha', '!rechazar_lucha',
    '!comprar_mascota', '!rechazar',
    '!cazar', '!pescar', '!pokemon'
]);

function limpiarTextoDeComando(comando, texto) {
    if (typeof texto !== 'string') return '';
    if (COMANDOS_EMOJIS_FUNCIONALES.has(String(comando || '').toLowerCase())) return texto;
    return quitarEmojis(texto);
}

function esTextoProfesional(texto) {
    return typeof texto === 'string' && quitarEmojis(texto) === texto;
}

module.exports = { quitarEmojis, limpiarTextoDeComando, esTextoProfesional, COMANDOS_EMOJIS_FUNCIONALES };
