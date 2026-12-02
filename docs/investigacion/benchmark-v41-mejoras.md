# Benchmark de Mejoras v4.1 (Índice Fuzzy Off-Heap en Rust)

**Engine:** diky_core-4.1.0-rust  
**Fecha:** 2026-12-02T06:57:41.235Z  
**Catálogo simulado:** 220 títulos × 2000 búsquedas con typo

| Implementación | Tiempo Total (ms) | Promedio (µs/búsqueda) | Speedup vs JS |
|---|---:|---:|---:|
| JS puro (normalización + Levenshtein) | 1276.53 | 638.26 | 1.00x |
| Rust `buscarFuzzy` (sin índice persistente) | 760.6 | 380.30 | 1.68x |
| Rust `fuzzyIndexQuery` (índice off-heap) | 101.64 | 50.82 | **12.56x** |
