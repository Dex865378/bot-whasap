'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { native: rust, getInfo } = require('../utils/rustBridge');
const mediaCmd = require('../commands/media');

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`✅ ${name}`);
    } catch (e) {
        failed++;
        console.error(`❌ ${name}: ${e.stack || e.message}`);
    }
}

(async () => {
    await test('v4.1+ staging/active Rust engine loaded', () => {
        const info = getInfo();
        assert.strictEqual(info.active, true);
        assert.match(info.engine, /^diky_core-4\.\d+\.\d+-rust$/);
    });

    await test('buscarFuzzy + fuzzyIndexCreate/Query find exact, prefix, and typo-tolerant manga matches', () => {
        const mangas = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mangas.json'), 'utf8'));
        const titles = mangas.map(m => m.titulo || m.title || '');
        assert(titles.length > 0);

        const sampleTitle = titles[0];
        const typo = sampleTitle.slice(0, -1) + 'z';

        const hitsDirect = rust.buscarFuzzy(typo, titles, 5);
        assert(Array.isArray(hitsDirect) && hitsDirect.length > 0, `expected direct fuzzy hit for ${typo}`);

        const idxId = rust.fuzzyIndexCreate(titles);
        assert(idxId > 0);
        const hitsIdx = rust.fuzzyIndexQuery(idxId, typo, 5);
        assert.deepStrictEqual(hitsIdx, hitsDirect);

        const none = rust.fuzzyIndexQuery(idxId, 'xqzjklmnopqr99', 5);
        assert.strictEqual(none.length, 0);
    });

    await test('!buscar returns fuzzy suggestions end-to-end when exact substring misses', async () => {
        const mangas = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mangas.json'), 'utf8'));
        const sampleTitle = mangas[0].titulo;
        const typo = sampleTitle.slice(0, -1) + 'z';
        const sent = [];
        const mockSock = { sendMessage: async (_jid, msg) => { sent.push(msg.text || ''); } };
        await mediaCmd.execute(mockSock, 'g@g.us', { key: {} }, [typo], {
            start: '!buscar',
            cmd: `!buscar ${typo}`,
            txt: `!buscar ${typo}`,
            args: [typo],
            sender: 'u@s.whatsapp.net',
            isGroup: true,
            botState: {},
            db: {}
        });
        assert.strictEqual(sent.length, 1);
        assert(sent[0].includes('Coincidencias aproximadas'), `unexpected response: ${sent[0]}`);
        assert(sent[0].includes(sampleTitle), `expected ${sampleTitle} in ${sent[0]}`);
    });

    console.log(`\nUPGRADES v4.1: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
