// Tests de `!kick` en lote: números sueltos, menciones y nombres, sin cortar
// el bucle cuando alguien ya no está en el grupo. Se corre con `npm run test-kick`.
const assert = require('assert');
const { execute } = require('../commands/social');

const GRUPO = '120363000000000001@g.us';
const BOT = '5491100000000@s.whatsapp.net';

const numero = (n) => `54911${String(n).padStart(8, '0')}`;
const jid = (n) => `${numero(n)}@s.whatsapp.net`;

const lidJid = (n) => `${1000000000000 + n}@lid`;

function participantes(total, extra = [], opciones = {}) {
    const lista = [];
    for (let i = 1; i <= total; i++) {
        // WhatsApp migró parte de los grupos a LID: el id del participante es
        // @lid y el teléfono real viene aparte en phoneNumber.
        if (opciones.lid) lista.push({ id: lidJid(i), phoneNumber: jid(i), notify: `Usuario ${i}`, admin: null });
        else lista.push({ id: jid(i), notify: `Usuario ${i}`, admin: null });
    }
    return lista.concat(extra);
}

function sockFalso(participants, opciones = {}) {
    const estado = { llamadas: [], enviados: [], metadatos: 0 };
    const fallidos = opciones.fallidos || new Set();
    const sock = {
        user: { id: BOT },
        signalRepository: opciones.lidMapping
            ? { lidMapping: { getLIDForPN: async (pn) => opciones.lidMapping[pn.split('@')[0]] || null } }
            : undefined,
        groupMetadata: async () => {
            estado.metadatos++;
            return { participants };
        },
        sendMessage: async (chat, payload) => { estado.enviados.push(payload); },
        groupParticipantsUpdate: async (chat, jids, accion) => {
            estado.llamadas.push({ jids: [...jids], accion });
            if (opciones.fallarLotes && estado.llamadas.length <= opciones.fallarLotes && jids.length > 1) {
                throw new Error('fallo del lote entero');
            }
            if (jids.some((j) => fallidos.has(j))) throw new Error('no se pudo expulsar');
            return jids.map((j) => ({ status: opciones.estados?.[j] || '200', jid: j }));
        }
    };
    return { sock, estado };
}

function msgCon(texto, mencionados = []) {
    return {
        key: { remoteJid: GRUPO, id: 'KICK' + Math.random().toString(36).slice(2), fromMe: false },
        message: { extendedTextMessage: { text: texto, contextInfo: { mentionedJid: mencionados } } }
    };
}

function extras(isAdmin = true) {
    return {
        start: '!kick', cmd: '!kick', txt: '!kick',
        sender: jid(99), isGroup: true, isAdmin, isGlobalAdmin: false,
        db: {}, botState: {}, delay: async () => {}, ADMIN_NUM: numero(99)
    };
}

const textoTodo = (estado) => estado.enviados.map((e) => e.text || '').join('\n');

let ok = 0;
let fallos = 0;
async function probar(nombre, fn) {
    try { await fn(); ok++; console.log('✅ ' + nombre); }
    catch (e) { fallos++; console.log('❌ ' + nombre + ': ' + e.message); }
}

(async () => {
    await probar('3 números sueltos se expulsan en un solo lote', async () => {
        const { sock, estado } = sockFalso(participantes(5));
        await execute(sock, GRUPO, msgCon(`!kick ${numero(1)} ${numero(2)} ${numero(3)}`), [numero(1), numero(2), numero(3)], extras());
        assert.strictEqual(estado.llamadas.length, 1, 'debe ser un solo groupParticipantsUpdate');
        assert.strictEqual(estado.llamadas[0].jids.length, 3, 'los tres jids van en el lote');
        assert.strictEqual(estado.llamadas[0].accion, 'remove');
        assert.strictEqual(estado.enviados.length, 1, 'un solo mensaje al final, no uno por persona');
        assert.ok(/Expulsados:\s*3/.test(textoTodo(estado)), 'el resumen cuenta 3 expulsados');
    });

    await probar('mezcla de mención y número, sin duplicar', async () => {
        const { sock, estado } = sockFalso(participantes(6));
        await execute(sock, GRUPO, msgCon('!kick', [jid(3)]), [`@${numero(3)}`, numero(4)], extras());
        assert.strictEqual(estado.llamadas.length, 1);
        assert.deepStrictEqual(estado.llamadas[0].jids.sort(), [jid(3), jid(4)].sort(), 'el 3 aparece una vez sola');
        assert.ok(/Expulsados:\s*2/.test(textoTodo(estado)));
    });

    await probar('el que ya no está se saltea y el resto sigue', async () => {
        const { sock, estado } = sockFalso(participantes(2));
        await execute(sock, GRUPO, msgCon('!kick'), [numero(1), numero(2), numero(7)], extras());
        const jids = estado.llamadas.flatMap((l) => l.jids);
        assert.ok(!jids.includes(jid(7)), 'al ausente no se le llama nunca');
        assert.deepStrictEqual(jids.sort(), [jid(1), jid(2)].sort());
        assert.ok(/No estaban:\s*1/.test(textoTodo(estado)));
        assert.ok(/Expulsados:\s*2/.test(textoTodo(estado)));
    });

    await probar('sin admin no toca a nadie', async () => {
        const { sock, estado } = sockFalso(participantes(3));
        await execute(sock, GRUPO, msgCon('!kick'), [numero(1)], extras(false));
        assert.strictEqual(estado.llamadas.length, 0, 'no debe intentar expulsar');
        assert.strictEqual(estado.enviados.length, 1);
    });

    await probar('si el lote falla entero reintenta de a uno y no corta', async () => {
        const { sock, estado } = sockFalso(participantes(15), { fallarLotes: 1, fallidos: new Set([jid(5)]) });
        const args = Array.from({ length: 12 }, (_, i) => numero(i + 1));
        await execute(sock, GRUPO, msgCon('!kick'), args, extras());
        assert.ok(estado.llamadas.some((l) => l.jids.length === 1 && l.jids[0] === jid(5)), 'reintentó al 5 solo');
        assert.ok(estado.llamadas.some((l) => l.jids.includes(jid(12))), 'llegó hasta el último');
        assert.ok(/Fallaron:\s*1/.test(textoTodo(estado)), 'el 5 cuenta como fallo');
        assert.ok(/Expulsados:\s*11/.test(textoTodo(estado)), 'los otros 11 salen');
    });

    await probar('lista pegada con saltos de línea y comas', async () => {
        const { sock, estado } = sockFalso(participantes(4));
        await execute(sock, GRUPO, msgCon('!kick'), [`${numero(1)}\n${numero(2)},${numero(3)}`], extras());
        assert.strictEqual(estado.llamadas.length, 1);
        assert.deepStrictEqual(estado.llamadas[0].jids.sort(), [jid(1), jid(2), jid(3)].sort());
    });

    await probar('un status 403 en el lote cuenta como fallo y no corta', async () => {
        const { sock, estado } = sockFalso(participantes(4), { estados: { [jid(2)]: '403' } });
        await execute(sock, GRUPO, msgCon('!kick'), [numero(1), numero(2), numero(3)], extras());
        assert.ok(/Expulsados:\s*2/.test(textoTodo(estado)), 'los otros dos sí salen');
        assert.ok(/Fallaron:\s*1/.test(textoTodo(estado)), 'el 403 se reporta como fallo');
    });

    await probar('tope anti-ban: recorta listas grandes a 15 en lotes de 4 con pausas y avisa pendientes', async () => {
        const { sock, estado } = sockFalso(participantes(80));
        const pausas = [];
        const args = Array.from({ length: 74 }, (_, i) => numero(i + 1));
        const ex = extras();
        ex.delay = async (ms) => { pausas.push(ms); };
        await execute(sock, GRUPO, msgCon('!kick'), args, ex);
        const jids = estado.llamadas.flatMap((l) => l.jids);
        assert.strictEqual(jids.length, 15, 'debe limitar a 15 por comando para evitar ban por kick masivo');
        assert.ok(estado.llamadas.every((l) => l.jids.length <= 4), 'cada lote debe ser de máximo 4 personas');
        assert.ok(pausas.length === estado.llamadas.length - 1, 'debe pausar entre cada lote');
        assert.ok(pausas.every((ms) => ms >= 3500), 'cada pausa entre lotes debe ser >= 3500ms');
        assert.ok(/Expulsados:\s*15/.test(textoTodo(estado)));
        assert.ok(/59/.test(textoTodo(estado)) && /pendiente/i.test(textoTodo(estado)), 'debe informar cuántos quedaron pendientes');
    });

    await probar('grupo migrado a @lid: el número matchea por phoneNumber', async () => {
        const { sock, estado } = sockFalso(participantes(4, [], { lid: true }));
        await execute(sock, GRUPO, msgCon('!kick'), [numero(1), numero(2)], extras());
        assert.strictEqual(estado.llamadas.length, 1, 'una sola llamada');
        assert.deepStrictEqual(estado.llamadas[0].jids.sort(), [lidJid(1), lidJid(2)].sort(),
            'se expulsa usando el id real del grupo (@lid)');
        assert.ok(/Expulsados:\s*2/.test(textoTodo(estado)));
    });

    await probar('grupo solo @lid sin phoneNumber: resuelve por el mapeo PN→LID', async () => {
        const soloLid = [1, 2, 3].map((n) => ({ id: lidJid(n), notify: `Usuario ${n}` }));
        const { sock, estado } = sockFalso(soloLid, { lidMapping: { [numero(2)]: lidJid(2) } });
        await execute(sock, GRUPO, msgCon('!kick'), [numero(1), numero(2)], extras());
        assert.deepStrictEqual(estado.llamadas[0].jids, [lidJid(2)], 'solo el que el mapeo pudo resolver');
        assert.ok(/Expulsados:\s*1/.test(textoTodo(estado)));
        assert.ok(/No estaban:\s*1/.test(textoTodo(estado)), 'el que no está en el mapeo no se adivina');
    });

    await probar('número local sin código de país matchea por la cola', async () => {
        const { sock, estado } = sockFalso(participantes(4));
        const local = numero(2).slice(3); // 1100000002
        await execute(sock, GRUPO, msgCon('!kick'), [local], extras());
        assert.deepStrictEqual(estado.llamadas[0].jids, [jid(2)], 'encuentra al 2 por los últimos 10 dígitos');
    });

    await probar('formato local con 0 adelante y sin código de país', async () => {
        const extra = [{ id: '111111111111111@lid', phoneNumber: '584241234567@s.whatsapp.net', notify: 'Venezolano' }];
        const { sock, estado } = sockFalso(participantes(0, extra));
        await execute(sock, GRUPO, msgCon('!kick'), ['04241234567', '4241234567', '+58 424-1234567'], extras());
        assert.deepStrictEqual(estado.llamadas[0].jids, ['111111111111111@lid'], 'las tres formas son la misma persona');
        assert.ok(/Expulsados:\s*1/.test(textoTodo(estado)), 'no duplica');
    });

    await probar('número con adornos o texto pegado alrededor', async () => {
        const extra = [{ id: '111111111111111@lid', phoneNumber: '584241234567@s.whatsapp.net', notify: 'Venezolano' }];
        const { sock, estado } = sockFalso(participantes(0, extra));
        await execute(sock, GRUPO, msgCon('!kick'), ['~+58 424-1234567', 'Juan:584241234567'], extras());
        assert.deepStrictEqual(estado.llamadas[0].jids, ['111111111111111@lid'], 'saca el número aunque tenga texto');
    });

    await probar('cola ambigua no expulsa a nadie', async () => {
        const extra = [
            { id: '5491100000001@s.whatsapp.net', notify: 'Uno A' },
            { id: '5492200000001@s.whatsapp.net', notify: 'Uno B' }
        ];
        const { sock, estado } = sockFalso(participantes(0, extra));
        await execute(sock, GRUPO, msgCon('!kick'), ['00000001'], extras());
        assert.strictEqual(estado.llamadas.length, 0, 'no adivina entre dos parecidos');
        assert.ok(/Ambiguos:\s*1/.test(textoTodo(estado)), 'lo informa como ambiguo');
    });

    await probar('nombre exacto sí, nombre repetido no', async () => {
        const extra = [
            { id: jid(80), notify: 'Ana' },
            { id: jid(81), notify: 'Repetido' },
            { id: jid(82), notify: 'Repetido' }
        ];
        const { sock, estado } = sockFalso(participantes(3, extra));
        await execute(sock, GRUPO, msgCon('!kick Ana Repetido'), ['Ana', 'Repetido'], extras());
        const jids = estado.llamadas.flatMap((l) => l.jids);
        assert.ok(jids.includes(jid(80)), 'Ana se resuelve por nombre');
        assert.ok(!jids.includes(jid(81)) && !jids.includes(jid(82)), 'nombre ambiguo no se expulsa');
    });

    console.log(fallos === 0 ? '🎉 TEST KICK LOTE OK' : `❌ ${fallos} caso(s) fallaron`);
    process.exit(fallos === 0 ? 0 : 1);
})();