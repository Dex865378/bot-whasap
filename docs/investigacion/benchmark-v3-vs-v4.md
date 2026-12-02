# Benchmark Comparativo: v3 (JS Puro) vs v4 (Baileys + Rust N-API)

**Fecha:** 2026-12-02T03:37:13.224Z  
**Runtime:** Node.js v24.22.1 (win32 x64)

## 1. Consumo de Memoria (MB) y CPU Total

| Métrica | v3 (JS) | v4 (Híbrido Rust) | Mejora v4 |
|---|---:|---:|---:|
| RAM RSS en reposo (MB) | 81.95 | 81.54 | 0.5% |
| Heap V8 en reposo (MB) | 18 | 18 | 0% |
| RAM RSS pico bajo ráfaga (MB) | 122.43 | 106.31 | 13.2% |
| Heap V8 pico bajo ráfaga (MB) | 44.95 | 26.23 | 41.6% |
| Heap V8 post-GC (MB) | 21.92 | 19.23 | 12.3% |
| CPU Total User+Sys (ms) | 1032 | 859 | 16.8% |
| Errores de estabilidad / buffers corruptos | 0 | 0 | 0 errores |

## 2. Latencia por Carga Simulada (Promedio y p95)

| Workload | Iteraciones | v3 Total (ms) | v4 Total (ms) | v3 Prom (µs) | v4 Prom (µs) | v3 p95 (µs) | v4 p95 (µs) | Speedup |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| stickerExif | 500 | 41.51 | 15.65 | 83.02 | 31.3 | 146.9 | 45.3 | 2.65x |
| mediaInspectAndFirstFrame | 5000 | 45.18 | 21.99 | 9.04 | 4.4 | 17.2 | 6.4 | 2.05x |
| textoSanitize | 10000 | 72.5 | 25.23 | 7.25 | 2.52 | 10.6 | 3.3 | 2.87x |
| rateLimiter | 50000 | 285.72 | 151.28 | 5.71 | 3.03 | 6.1 | 4.7 | 1.89x |
| stickerAudioPcmOgg | 5000 | 60.99 | 22.5 | 12.2 | 4.5 | 20.9 | 7.3 | 2.71x |
| stickerCacheStore | 4000 | 249.63 | 256.2 | 62.41 | 64.05 | 103.4 | 115.5 | 0.97x |
| antiBanRing | 20000 | 251.03 | 272.37 | 12.55 | 13.62 | 19.2 | 21.1 | 0.92x |
| commandBurstConcurrent | 3000 | 16.14 | 19.58 | 5.38 | 6.53 | 12 | 14.9 | 0.82x |
