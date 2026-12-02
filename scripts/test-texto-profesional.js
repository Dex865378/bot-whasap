/**
 * 🧪 Test del sanitizador de texto profesional.
 * Uso: node scripts/test-texto-profesional.js
 */
'use strict';
const assert = require('assert');
let quitarEmojis, limpiarTextoDeComando;
try { ({ quitarEmojis, limpiarTextoDeComando } = require('../utils/texto')); } catch (e) { console.error('Falta utils/texto.js:', e.message); process.exit(1); }

let fallos = 0;
function probar(nombre, fn) {
    try { fn(); console.log(`✅ ${nombre}`); }
    catch (e) { fallos++; console.error(`❌ ${nombre}\n   ${e.message}`); }
}

probar('quita emojis decorativos y deja el texto limpio', () => {
    assert.strictEqual(quitarEmojis('Hola 😀 mundo ✅🎉'), 'Hola mundo');
    assert.strictEqual(quitarEmojis('Listo ⚠️'), 'Listo');
    assert.strictEqual(quitarEmojis('Error 🚫 no se pudo'), 'Error no se pudo');
});

probar('quita flags, ZWJ, tonos de piel y keycaps', () => {
    assert.strictEqual(quitarEmojis('Bandera 🇦🇷 lista'), 'Bandera lista');
    assert.strictEqual(quitarEmojis('Familia 👨‍👩‍👧‍👦'), 'Familia');
    assert.strictEqual(quitarEmojis('Piel 👍🏽'), 'Piel');
    assert.strictEqual(quitarEmojis('Tecla 1️⃣ y #️⃣'), 'Tecla y');
});

probar('quita kaomoji y adornos de banner', () => {
    assert.strictEqual(quitarEmojis('Hola (╯°□°）╯︵ ┻━┻'), 'Hola');
    assert.strictEqual(quitarEmojis('¯\\_(ツ)_/¯ Listo'), 'Listo');
    assert.strictEqual(quitarEmojis('✨ ─── MENU ─── ✨'), 'MENU');
});

probar('conserva comandos, acentos, negritas y saltos de línea', () => {
    assert.strictEqual(quitarEmojis('Espera 12s para volver a usar !s.'), 'Espera 12s para volver a usar !s.');
    assert.strictEqual(quitarEmojis('*Sticker* de imagen/video'), '*Sticker* de imagen/video');
    assert.strictEqual(quitarEmojis('¿Qué pasó? ¡Ok!'), '¿Qué pasó? ¡Ok!');
    assert.strictEqual(quitarEmojis('Linea 1\n\nLinea 2'), 'Linea 1\n\nLinea 2');
});

probar('no deja espacios dobles ni líneas vacías de más', () => {
    assert.strictEqual(quitarEmojis('Hola   😀   mundo'), 'Hola mundo');
    assert.strictEqual(quitarEmojis('😀\n\n\nTexto'), 'Texto');
});

probar('limpia comandos normales pero preserva juegos funcionales y !kick', () => {
    assert.strictEqual(limpiarTextoDeComando('!s', 'Listo ✅'), 'Listo');
    assert.strictEqual(limpiarTextoDeComando('!menu', 'Menú 😀'), 'Menú');
    assert.strictEqual(limpiarTextoDeComando('!kick', 'Expulsado ✅'), 'Expulsado ✅');
    assert.strictEqual(limpiarTextoDeComando('!ttt', '❌ | ⭕'), '❌ | ⭕');
    assert.strictEqual(limpiarTextoDeComando('!bandera', '🇦🇷 ¿Cuál es?'), '🇦🇷 ¿Cuál es?');
});

probar('preserva emojis en perfil, mascotas y animales', () => {
    assert.strictEqual(limpiarTextoDeComando('!perfil', '👤 *PERFIL* 🔥'), '👤 *PERFIL* 🔥');
    assert.strictEqual(limpiarTextoDeComando('!p', '🏅 Nivel 10 ✨'), '🏅 Nivel 10 ✨');
    assert.strictEqual(limpiarTextoDeComando('!mascotas', '🐾 Tus mascotas 🦖🐉'), '🐾 Tus mascotas 🦖🐉');
    assert.strictEqual(limpiarTextoDeComando('!parque', '🌳 Parque 🦕🦅'), '🌳 Parque 🦕🦅');
    assert.strictEqual(limpiarTextoDeComando('!dinosaurios', '🦕 T-Rex 🦖'), '🦕 T-Rex 🦖');
    assert.strictEqual(limpiarTextoDeComando('!cazar', '🏹 Cazaste un 🦌'), '🏹 Cazaste un 🦌');
    assert.strictEqual(limpiarTextoDeComando('!pescar', '🎣 Pescaste un 🦈'), '🎣 Pescaste un 🦈');
    assert.strictEqual(limpiarTextoDeComando('!pokemon', '⚡ Pikachu salvaje!'), '⚡ Pikachu salvaje!');
});

if (fallos) { console.error(`\n❌ ${fallos} test(s) de texto fallaron`); process.exit(1); }
console.log('\n🎉 TEST TEXTO PROFESIONAL OK');
