'use strict';

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const { native: rust } = require('../utils/rustBridge');

function jsLevenshtein(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const prev = Array.from({ length: n + 1 }, (_, i) => i);
    const curr = new Array(n + 1);
    for (let i = 0; i < m; i++) {
        curr[0] = i + 1;
        for (let j = 0; j < n; j++) {
            const cost = a[i] === b[j] ? 0 : 1;
            curr[j + 1] = Math.min(prev[j + 1] + 1, curr[j] + 1, prev[j] + cost);
        }
        for (let j = 0; j <= n; j++) prev[j] = curr[j];
    }
    return prev[n];
}

function jsFuzzySearch(query, titles, maxResults) {
    const norm = (s) => s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = norm(query);
    const maxDist = q.length <= 4 ? 1 : q.length <= 8 ? 2 : Math.min(4, Math.floor(q.length / 3));
    const matches = [];
    for (let i = 0; i < titles.length; i++) {
        const c = norm(titles[i]);
        if (c === q) { matches.push({ index: i, score: 0 }); continue; }
        if (c.startsWith(q)) { matches.push({ index: i, score: 1 }); continue; }
        if (c.includes(q)) { matches.push({ index: i, score: 2 }); continue; }
        let best = Math.abs(c.length - q.length) <= maxDist ? jsLevenshtein(q, c) : 999;
        for (const w of c.split(/[^a-z0-9]+/)) {
            if (w && Math.abs(w.length - q.length) <= maxDist) {
                const d = jsLevenshtein(q, w);
                if (d < best) best = d;
            }
        }
        if (best <= maxDist) matches.push({ index: i, score: 10 + best });
    }
    matches.sort((a, b) => a.score - b.score || a.index - b.index);
    return matches.slice(0, maxResults);
}

function bench(iters, fn) {
    for (let i = 0; i < 50; i++) fn(i);
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn(i);
    return +(performance.now() - t0).toFixed(2);
}

function main() {
    const mangas = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mangas.json'), 'utf8'));
    const baseTitles = mangas.map(m => m.titulo || m.title || '');
    // Escalar a ~220 títulos para simular catálogo amplio sin perder realismo
    const titles = Array.from({ length: 10 }, (_, k) => baseTitles.map(t => k === 0 ? t : `${t} Vol ${k}`)).flat();
    const query = baseTitles[0].slice(0, -1) + 'z';

    const iters = 2000;
    const jsMs = bench(iters, () => jsFuzzySearch(query, titles, 5));
    const rustStatelessMs = bench(iters, () => rust.buscarFuzzy(query, titles, 5));
    const indexId = rust.fuzzyIndexCreate(titles);
    const rustIndexedMs = bench(iters, () => rust.fuzzyIndexQuery(indexId, query, 5));

    const report = [
        '# Benchmark de Mejoras v4.1 (Índice Fuzzy Off-Heap en Rust)',
        '',
        `**Engine:** ${rust.engineVersion}  `,
        `**Fecha:** ${new Date().toISOString()}  `,
        `**Catálogo simulado:** ${titles.length} títulos × ${iters} búsquedas con typo`,
        '',
        '| Implementación | Tiempo Total (ms) | Promedio (µs/búsqueda) | Speedup vs JS |',
        '|---|---:|---:|---:|',
        `| JS puro (normalización + Levenshtein) | ${jsMs} | ${((jsMs * 1000) / iters).toFixed(2)} | 1.00x |`,
        `| Rust \`buscarFuzzy\` (sin índice persistente) | ${rustStatelessMs} | ${((rustStatelessMs * 1000) / iters).toFixed(2)} | ${(jsMs / rustStatelessMs).toFixed(2)}x |`,
        `| Rust \`fuzzyIndexQuery\` (índice off-heap) | ${rustIndexedMs} | ${((rustIndexedMs * 1000) / iters).toFixed(2)} | **${(jsMs / rustIndexedMs).toFixed(2)}x** |`
    ].join('\n') + '\n';

    fs.writeFileSync(path.join(__dirname, '..', 'docs', 'investigacion', 'benchmark-v41-mejoras.md'), report, 'utf8');
    console.log(report);
}

main();
