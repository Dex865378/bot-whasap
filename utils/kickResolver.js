'use strict';

// Resolución de objetivos de `!kick`, aislada de Baileys para poder testearla.
// El grupo puede estar en modo `pn` o `lid`: el teléfono real viene en
// `phoneNumber` y el id del participante puede ser `@lid` (rc14).
// Regla de oro: nunca se adivina; si hay más de un candidato, no resuelve.

const sinDispositivo = (jid) => String(jid || '').split(':')[0];

const soloDigitos = (valor) => String(valor || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');

const normalizarTexto = (texto) => String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

// Variantes de un número: tal cual, sin ceros a la izquierda y, para
// Argentina, con y sin el 9 después del 54 (WhatsApp usa las dos formas).
function variantes(digitos) {
    const set = new Set();
    const agregar = (v) => { if (v && v.length >= 8 && v.length <= 15) set.add(v); };
    agregar(String(digitos || ''));
    agregar(String(digitos || '').replace(/^0+/, ''));
    for (const v of [...set]) {
        if (!v.startsWith('54')) continue;
        if (v[2] === '9') agregar('54' + v.slice(3));
        else agregar('549' + v.slice(2));
    }
    return [...set];
}

// Índice de participantes: cada uno con todos sus ids y sus números posibles.
function indiceDe(participantes) {
    return (participantes || []).map((p) => {
        const ids = [p.id, p.lid, p.phoneNumber].filter(Boolean).map(sinDispositivo);
        const numeros = [...new Set(ids.map(soloDigitos).filter((n) => n.length >= 8))];
        return { jid: sinDispositivo(p.id || p.lid || p.phoneNumber), ids, numeros, p };
    }).filter((m) => m.jid);
}

// Igualdad o cola compartida (código de país de más, de menos, o el 9).
function coincide(a, b) {
    if (a === b) return true;
    if (a.length < 8 || b.length < 8) return false;
    return a.endsWith(b) || b.endsWith(a);
}

function resolverNumero(indice, digitos) {
    const buscados = variantes(digitos);
    const candidatos = indice.filter((m) => m.numeros.some((n) => buscados.some((v) => coincide(n, v))));
    if (candidatos.length === 1) return { miembro: candidatos[0] };
    if (candidatos.length > 1) return { ambiguo: true };
    return {};
}

function resolverNombre(indice, texto) {
    const buscado = normalizarTexto(texto);
    if (!buscado) return {};
    const coincidencias = indice.filter((m) =>
        normalizarTexto(m.p.notify) === buscado ||
        normalizarTexto(m.p.name) === buscado ||
        normalizarTexto(m.p.username) === buscado
    );
    if (coincidencias.length === 1) return { miembro: coincidencias[0] };
    if (coincidencias.length > 1) return { ambiguo: true };
    return {};
}

module.exports = {
    indiceDe,
    resolverNumero,
    resolverNombre,
    sinDispositivo,
    soloDigitos,
    normalizarTexto,
    variantes
};
