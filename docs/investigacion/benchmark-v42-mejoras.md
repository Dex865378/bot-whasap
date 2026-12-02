# Benchmark de Mejoras v4.2 (SIMD WebP, resvg, lopdf+rayon, nucleo-matcher)

**Engine:** diky_core-4.2.0-rust  
**Fecha:** 2026-12-02T07:26:45.913Z

| Flujo | Carga | Antes (FFmpeg / pdfkit) | Después (Rust v4.2) | Speedup / Detalle |
|---|---|---:|---:|---|
| Sticker imagen estática (`!s` foto) | 5× PNG→WebP 512px + EXIF | 697.41 ms (139.5 ms/u) | **163.15 ms** (32.6 ms/u) | **4.27x más rápido**, 0 spawns FFmpeg |
| Sticker a imagen (`!toimg`) | 5× WebP→PNG | 918.73 ms (183.7 ms/u) | **399.86 ms** (80.0 ms/u) | **2.30x más rápido**, 0 temporales |
| PDF capítulo manga (`!leer`) | 3× PDF de 10 págs | 1818.56 ms (ΔHeap -3.3 MB, 5581 KB) | **153.16 ms** (ΔHeap -0.28 MB, 6080 KB) | **11.87x más rápido** |
| Tarjeta gráfica `!perfil` (`resvg`) | 20× SVG→PNG 800×420 | N/A (texto) | **2396.85 ms** (119.84 ms/tarjeta) | 84.4 KB PNG HD |
