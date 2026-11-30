/**
 * 🌸 Textos dinámicos de bienvenida y despedida.
 *
 * La idea es que cada saludo se sienta distinto: cambia el saludo según la
 * hora, la frase según el día y el nombre del grupo se escribe con letras
 * elegantes. Si el grupo personalizó su mensaje con !setbienvenida, se respeta
 * ese texto y solo se le agrega el encabezado y el pie con los comandos.
 *
 * Todo es puro (sin Baileys ni DB) para poder testearlo con timers falsos.
 */
'use strict';

// Negrita cursiva matemática: A-Z, a-z y dígitos. Lo que no exista (acentos,
// emojis, símbolos) se deja tal cual para no romper el nombre del grupo.
const LETRAS = (() => {
    const mapa = {};
    for (let i = 0; i < 26; i++) {
        mapa[String.fromCharCode(65 + i)] = String.fromCodePoint(0x1D468 + i);
        mapa[String.fromCharCode(97 + i)] = String.fromCodePoint(0x1D482 + i);
    }
    for (let i = 0; i <= 9; i++) mapa[String(i)] = String.fromCodePoint(0x1D7CE + i);
    return mapa;
})();

function letrasElegantes(texto) {
    return String(texto == null ? '' : texto)
        .normalize('NFC')
        .split('')
        .map((c) => LETRAS[c] || c)
        .join('');
}

function saludoPorHora(hora) {
    if (hora < 6) return 'Buena madrugada';
    if (hora < 12) return 'Buenos días';
    if (hora < 19) return 'Buenas tardes';
    return 'Buenas noches';
}

const FRASES_BIENVENIDA = [
    '¡Pásala genial y no olvides leer las reglas!',
    '¡Qué bueno tenerte por aquí!',
    '¡Llegaste al lugar correcto!',
    '¡Diviértete y haz nuevos amigos!',
    '¡Esperamos que te sientas como en casa!'
];

// Adorno de la primera línea: cambia sin que el mensaje pierda la forma.
const ADORNOS = ['❀', '✿', '⚘', '❁'];

const FRASES_DESPEDIDA = [
    '¡Esperamos que vuelvas pronto!',
    '¡Que te vaya increíble!',
    '¡Gracias por haber pasado por aquí!',
    '¡Las puertas quedan abiertas!',
    '¡Hasta la próxima aventura!'
];

function elegir(lista, rnd) {
    if (!Array.isArray(lista) || lista.length === 0) return '';
    const azar = typeof rnd === 'function' ? Number(rnd()) : Math.random();
    const i = Math.min(lista.length - 1, Math.max(0, Math.floor((azar || 0) * lista.length)));
    return lista[i];
}

function nombreGrupo(grupo) {
    if (!grupo) return '';
    return letrasElegantes(String(grupo).replace(/\s+/g, ' ').trim().slice(0, 40));
}

function usuarioMencion(nombre) {
    return `@${String(nombre == null ? '' : nombre).replace(/^@/, '').split('@')[0]}`;
}

function pieBienvenida(custom) {
    const lineas = [];
    if (!custom || !/!menu/i.test(custom)) lineas.push('> ✐ Escribe *!menu* para ver los comandos.');
    return lineas;
}

function construirBienvenida({ nombre, grupo, custom, ahora = Date.now(), rnd = Math.random } = {}) {
    const saludo = saludoPorHora(new Date(ahora).getHours());
    const grupoFancy = nombreGrupo(grupo);
    const adorno = elegir(ADORNOS, rnd);
    const titulo = grupoFancy
        ? `${adorno} ¡*${saludo}*! Llegó a ✩‧₊˚${grupoFancy} ‧͙ ๋࣭❤️࣪˖`
        : `${adorno} ¡*${saludo}*! Llegó alguien nuevo ✩‧₊˚ ‧͙ ๋࣭❤️࣪˖`;
    const cuerpo = custom && String(custom).trim() ? String(custom).trim() : elegir(FRASES_BIENVENIDA, rnd);
    const lineas = [titulo, `\t» ${usuarioMencion(nombre)}`, '', `•(=^●ω●^=)• ${cuerpo}`];
    const pie = pieBienvenida(custom);
    if (pie.length) lineas.push('', ...pie);
    return lineas.join('\n');
}

function construirDespedida({ nombre, grupo, custom, rnd = Math.random } = {}) {
    const grupoFancy = nombreGrupo(grupo);
    const adorno = elegir(ADORNOS, rnd);
    const titulo = grupoFancy
        ? `${adorno} ¡*Adiós*! Se va de ✩‧₊˚${grupoFancy} ‧͙ ๋࣭❤️࣪˖`
        : `${adorno} ¡*Adiós*! Se va alguien ✩‧₊˚ ‧͙ ๋࣭❤️࣪˖`;
    const cuerpo = custom && String(custom).trim() ? String(custom).trim() : elegir(FRASES_DESPEDIDA, rnd);
    const lineas = [titulo, `\t» ${usuarioMencion(nombre)}`, '', `•(=^●ω●^=)• ${cuerpo}`];
    lineas.push('', '> ✐ Si vuelves, aquí te esperamos.');
    return lineas.join('\n');
}

module.exports = {
    letrasElegantes,
    saludoPorHora,
    construirBienvenida,
    construirDespedida,
    FRASES_BIENVENIDA,
    FRASES_DESPEDIDA
};
