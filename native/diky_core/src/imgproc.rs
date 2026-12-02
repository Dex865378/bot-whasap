#![allow(dead_code)]

use std::io::Cursor;

use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::imageops::{blur, flip_horizontal, rotate90};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use rayon::prelude::*;
use webp::{AnimDecoder, AnimEncoder, AnimFrame, WebPConfig};

use crate::cards::render_meme_overlay_rgba;
use crate::media::{agregar_exif_webp, inspeccionar_media, primer_frame_webp};

const STICKER_SIZE: u32 = 512;

fn resize_rgba_simd(rgba: Vec<u8>, sw: u32, sh: u32, nw: u32, nh: u32, fast: bool) -> Option<Vec<u8>> {
    if sw == 0 || sh == 0 || nw == 0 || nh == 0 {
        return None;
    }
    if nw == sw && nh == sh {
        return Some(rgba);
    }
    let src_fir = FirImage::from_vec_u8(sw, sh, rgba, PixelType::U8x4).ok()?;
    let mut dst_fir = FirImage::new(nw, nh, PixelType::U8x4);
    let mut resizer = Resizer::new();
    let filter = if fast { FilterType::Bilinear } else { FilterType::Lanczos3 };
    let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter));
    resizer.resize(&src_fir, &mut dst_fir, Some(&opts)).ok()?;
    Some(dst_fir.into_vec())
}

fn fit_to_square_canvas(rgba: Vec<u8>, sw: u32, sh: u32, canvas_size: u32, fast: bool) -> Option<Vec<u8>> {
    let scale = (canvas_size as f64 / sw as f64).min(canvas_size as f64 / sh as f64);
    let nw = ((sw as f64 * scale).round() as u32).clamp(1, canvas_size);
    let nh = ((sh as f64 * scale).round() as u32).clamp(1, canvas_size);
    let resized = resize_rgba_simd(rgba, sw, sh, nw, nh, fast)?;

    if nw == canvas_size && nh == canvas_size {
        return Some(resized);
    }
    let mut canvas = vec![0u8; (canvas_size * canvas_size * 4) as usize];
    let ox = ((canvas_size - nw) / 2) as usize;
    let oy = ((canvas_size - nh) / 2) as usize;
    let src_stride = (nw as usize) * 4;
    let dst_stride = (canvas_size as usize) * 4;
    for y in 0..(nh as usize) {
        let s_off = y * src_stride;
        let d_off = (oy + y) * dst_stride + ox * 4;
        canvas[d_off..d_off + src_stride].copy_from_slice(&resized[s_off..s_off + src_stride]);
    }
    Some(canvas)
}

/// Decodifica PNG/JPEG/WebP/BMP, escala con SIMD (fast_image_resize Lanczos3)
/// preservando relación de aspecto dentro de 512x512 sobre lienzo transparente,
/// codifica a WebP con `quality` e inyecta el EXIF de WhatsApp en un paso.
pub fn imagen_a_sticker_webp(src: &[u8], quality: f32, pack: &str, autor: &str) -> Option<Vec<u8>> {
    if src.is_empty() {
        return None;
    }
    let decoded = image::load_from_memory(src).ok()?;
    let rgba = decoded.to_rgba8();
    let (sw, sh) = rgba.dimensions();
    let canvas = fit_to_square_canvas(rgba.into_raw(), sw, sh, STICKER_SIZE, false)?;

    let encoder = webp::Encoder::from_rgba(&canvas, STICKER_SIZE, STICKER_SIZE);
    let mem = encoder.encode(quality.clamp(10.0, 100.0));
    let raw_webp = mem.as_ref();
    agregar_exif_webp(raw_webp, pack, autor).or_else(|| Some(raw_webp.to_vec()))
}

/// Convierte un WebP (fijo o primer frame si es animado) a PNG en memoria (`!toimg`).
pub fn webp_a_png(src: &[u8]) -> Option<Vec<u8>> {
    if src.len() < 12 {
        return None;
    }
    let frame_buf;
    let input = if inspeccionar_media(src, false).es_webp_animado {
        frame_buf = primer_frame_webp(src)?;
        frame_buf.as_slice()
    } else {
        src
    };

    let img: DynamicImage = image::load_from_memory_with_format(input, ImageFormat::WebP)
        .or_else(|_| image::load_from_memory(input))
        .ok()?;
    let rgba: RgbaImage = img.to_rgba8();
    let mut out = Cursor::new(Vec::with_capacity(64 * 1024));
    DynamicImage::ImageRgba8(rgba).write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

struct DecodedAnim {
    width: u32,
    height: u32,
    loop_count: i32,
    frames: Vec<(Vec<u8>, i32)>,
}

fn decode_webp_frames(src: &[u8]) -> Option<DecodedAnim> {
    let decoded = AnimDecoder::new(src).decode().ok()?;
    if decoded.len() == 0 {
        return None;
    }
    let loop_count = decoded.loop_count as i32;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut frames = Vec::with_capacity(decoded.len());
    let mut prev_end = 0i32;
    let mut start_ms = 0i32;

    for f in decoded.into_iter() {
        width = f.width();
        height = f.height();
        let end_ms = f.get_time_ms();
        let delay = (end_ms - prev_end).max(20);
        frames.push((f.get_image().to_vec(), start_ms));
        start_ms = start_ms.saturating_add(delay);
        prev_end = end_ms;
    }
    if width == 0 || height == 0 || frames.is_empty() {
        return None;
    }
    Some(DecodedAnim {
        width,
        height,
        loop_count,
        frames,
    })
}

fn encode_webp_frames(
    frames: &[(Vec<u8>, i32)],
    width: u32,
    height: u32,
    loop_count: i32,
    quality: f32,
    method: i32,
) -> Option<Vec<u8>> {
    if frames.is_empty() || width == 0 || height == 0 {
        return None;
    }
    let mut config = WebPConfig::new().ok()?;
    config.lossless = 0;
    config.quality = quality.clamp(10.0, 95.0);
    config.method = method.clamp(0, 6);
    config.thread_level = 1;
    config.alpha_compression = 1;
    config.pass = 2;

    let mut enc = AnimEncoder::new(width, height, &config);
    enc.set_loop_count(loop_count);
    for (rgba, ts) in frames {
        enc.add_frame(AnimFrame::from_rgba(rgba, width, height, *ts));
    }
    let mem = enc.try_encode().ok()?;
    Some(mem.as_ref().to_vec())
}

/// Optimiza/comprime un sticker WebP animado para mantenerlo por debajo de `max_bytes`
/// priorizando fluidez (conserva todos los frames primero, reescalando en paralelo con rayon).
pub fn optimizar_webp_animado(src: &[u8], max_bytes: usize, pack: &str, autor: &str) -> Option<Vec<u8>> {
    if src.len() < 12 {
        return None;
    }
    if !inspeccionar_media(src, false).es_webp_animado {
        let target_q = if src.len() > max_bytes { 60.0 } else { 78.0 };
        return imagen_a_sticker_webp(src, target_q, pack, autor);
    }

    let anim = decode_webp_frames(src)?;
    let target_max = max_bytes.max(64 * 1024);
    let total_frames = anim.frames.len();
    let base_dim = anim.width.max(anim.height).min(STICKER_SIZE);

    let steps: &[(u32, f32, i32, usize)] = &[
        (base_dim.min(512), 68.0, 3, 1),
        (base_dim.min(448), 54.0, 4, 1),
        (base_dim.min(384), 48.0, 4, 1),
        (base_dim.min(320), 42.0, 4, 1),
        (base_dim.min(256), 34.0, 4, 1),
        (base_dim.min(224), 28.0, 4, 1),
        (base_dim.min(192), 24.0, 4, 1),
        (base_dim.min(192), 24.0, 4, if total_frames > 24 { 2 } else { 1 }),
    ];

    let mut best: Option<Vec<u8>> = None;
    for &(dim, quality, method, stride) in steps {
        let sampled: Vec<&(Vec<u8>, i32)> = anim
            .frames
            .iter()
            .enumerate()
            .filter(|(idx, _)| idx % stride == 0 || *idx == total_frames - 1)
            .map(|(_, f)| f)
            .collect();

        let (nw, nh) = if anim.width >= anim.height {
            let h = ((anim.height as f64 * dim as f64 / anim.width as f64).round() as u32).clamp(16, dim);
            (dim, h)
        } else {
            let w = ((anim.width as f64 * dim as f64 / anim.height as f64).round() as u32).clamp(16, dim);
            (w, dim)
        };

        let resized: Option<Vec<(Vec<u8>, i32)>> = sampled
            .par_iter()
            .map(|(rgba, ts)| {
                let out = resize_rgba_simd(rgba.clone(), anim.width, anim.height, nw, nh, true)?;
                Some((out, *ts))
            })
            .collect();
        let Some(frames_out) = resized else {
            continue;
        };

        if let Some(raw_webp) = encode_webp_frames(&frames_out, nw, nh, anim.loop_count, quality, method) {
            let with_exif = agregar_exif_webp(&raw_webp, pack, autor).unwrap_or(raw_webp);
            let is_better = best.as_ref().map(|b| with_exif.len() < b.len()).unwrap_or(true);
            if is_better {
                best = Some(with_exif.clone());
            }
            if with_exif.len() <= target_max {
                return Some(with_exif);
            }
        }
    }

    best
}

fn alpha_over_rgba(base: &mut RgbaImage, overlay: &[u8]) {
    let raw = base.as_mut();
    if raw.len() != overlay.len() {
        return;
    }
    for (dst, src) in raw.chunks_exact_mut(4).zip(overlay.chunks_exact(4)) {
        let sa = src[3] as u32;
        if sa == 0 {
            continue;
        }
        if sa == 255 {
            dst.copy_from_slice(src);
            continue;
        }
        let inv = 255 - sa;
        // resvg outputs premultiplied RGBA in tiny_skia::Pixmap
        dst[0] = (src[0] as u32 + (dst[0] as u32 * inv) / 255).min(255) as u8;
        dst[1] = (src[1] as u32 + (dst[1] as u32 * inv) / 255).min(255) as u8;
        dst[2] = (src[2] as u32 + (dst[2] as u32 * inv) / 255).min(255) as u8;
        dst[3] = (sa + (dst[3] as u32 * inv) / 255).min(255) as u8;
    }
}

fn aplicar_efecto_rgba(
    mut img: RgbaImage,
    efecto: &str,
    texto_arriba: &str,
    texto_abajo: &str,
    meme_overlay: Option<&[u8]>,
) -> RgbaImage {
    let eff = efecto.trim().to_ascii_lowercase();
    let (w, h) = img.dimensions();
    match eff.as_str() {
        "invertir" | "invert" | "negativo" => {
            for p in img.pixels_mut() {
                p.0[0] = 255 - p.0[0];
                p.0[1] = 255 - p.0[1];
                p.0[2] = 255 - p.0[2];
            }
            img
        }
        "gris" | "gray" | "bn" | "bw" => {
            for p in img.pixels_mut() {
                let y = ((77 * p.0[0] as u32 + 150 * p.0[1] as u32 + 29 * p.0[2] as u32) >> 8) as u8;
                p.0[0] = y;
                p.0[1] = y;
                p.0[2] = y;
            }
            img
        }
        "sepia" | "vintage" => {
            for p in img.pixels_mut() {
                let r = p.0[0] as f32;
                let g = p.0[1] as f32;
                let b = p.0[2] as f32;
                p.0[0] = (0.393 * r + 0.769 * g + 0.189 * b).min(255.0) as u8;
                p.0[1] = (0.349 * r + 0.686 * g + 0.168 * b).min(255.0) as u8;
                p.0[2] = (0.272 * r + 0.534 * g + 0.131 * b).min(255.0) as u8;
            }
            img
        }
        "pixel" | "pixelar" => {
            let block = ((w.min(h) / 14).max(12)).min(48);
            let small = image::imageops::resize(&img, block, ((h * block) / w.max(1)).max(8), image::imageops::FilterType::Triangle);
            image::imageops::resize(&small, w, h, image::imageops::FilterType::Nearest)
        }
        "blur" | "desenfocar" => {
            let sigma = (w.min(h) as f32 * 0.015).clamp(2.5, 9.0);
            blur(&img, sigma)
        }
        "espejo" | "mirror" | "flip" => flip_horizontal(&img),
        "rotar" | "rotate" => rotate90(&img),
        "deepfry" | "contraste" | "frito" => {
            for p in img.pixels_mut() {
                let boost = |v: u8, mult: f32| -> u8 {
                    let c = ((v as f32 - 128.0) * mult + 128.0).clamp(0.0, 255.0);
                    c as u8
                };
                p.0[0] = boost(p.0[0], 1.75).saturating_add(18);
                p.0[1] = boost(p.0[1], 1.65);
                p.0[2] = boost(p.0[2], 1.45);
            }
            img
        }
        "circulo" | "circular" | "circle" => {
            let cx = w as f32 / 2.0;
            let cy = h as f32 / 2.0;
            let r = (w.min(h) as f32 / 2.0) - 2.0;
            let r_sq_in = (r - 1.5).max(0.0).powi(2);
            let r_sq_out = (r + 1.5).powi(2);
            for (y, row) in img.enumerate_rows_mut() {
                let dy = y as f32 + 0.5 - cy;
                for (x, _, p) in row {
                    let dx = x as f32 + 0.5 - cx;
                    let d2 = dx * dx + dy * dy;
                    if d2 >= r_sq_out {
                        *p = Rgba([0, 0, 0, 0]);
                    } else if d2 > r_sq_in {
                        let t = 1.0 - ((d2.sqrt() - (r - 1.5)) / 3.0).clamp(0.0, 1.0);
                        p.0[3] = (p.0[3] as f32 * t) as u8;
                    }
                }
            }
            img
        }
        "meme" => {
            if let Some(ov) = meme_overlay {
                alpha_over_rgba(&mut img, ov);
            } else if let Some(ov) = render_meme_overlay_rgba(w, h, texto_arriba, texto_abajo) {
                alpha_over_rgba(&mut img, &ov);
            }
            img
        }
        _ => img,
    }
}

/// Aplica un efecto visual a una imagen o sticker (estático o animado).
/// Si `como_sticker` es true devuelve WebP (+EXIF) optimizado bajo 900KB; si no, PNG.
pub fn aplicar_efecto_imagen(
    src: &[u8],
    efecto: &str,
    texto_arriba: &str,
    texto_abajo: &str,
    como_sticker: bool,
    pack: &str,
    autor: &str,
) -> Option<Vec<u8>> {
    if src.len() < 12 {
        return None;
    }
    let info = inspeccionar_media(src, false);

    if como_sticker && info.es_webp_animado {
        let anim = decode_webp_frames(src)?;
        let (nw, nh) = if anim.width >= anim.height {
            let target = anim.width.min(STICKER_SIZE);
            let h = ((anim.height as f64 * target as f64 / anim.width as f64).round() as u32).clamp(16, target);
            (target, h)
        } else {
            let target = anim.height.min(STICKER_SIZE);
            let w = ((anim.width as f64 * target as f64 / anim.height as f64).round() as u32).clamp(16, target);
            (w, target)
        };
        let eff_lower = efecto.trim().to_ascii_lowercase();
        let (out_w, out_h) = if eff_lower == "rotar" || eff_lower == "rotate" {
            (nh, nw)
        } else {
            (nw, nh)
        };
        let meme_ov = if eff_lower == "meme" {
            render_meme_overlay_rgba(out_w, out_h, texto_arriba, texto_abajo)
        } else {
            None
        };

        let processed: Option<Vec<(Vec<u8>, i32)>> = anim
            .frames
            .par_iter()
            .map(|(rgba, ts)| {
                let scaled = resize_rgba_simd(rgba.clone(), anim.width, anim.height, nw, nh, true)?;
                let img = RgbaImage::from_raw(nw, nh, scaled)?;
                let fx = aplicar_efecto_rgba(img, efecto, texto_arriba, texto_abajo, meme_ov.as_deref());
                Some((fx.into_raw(), *ts))
            })
            .collect();
        let frames_fx = processed?;

        for &(q, method) in &[(66.0f32, 3i32), (50.0, 4), (36.0, 4)] {
            if let Some(raw_webp) = encode_webp_frames(&frames_fx, out_w, out_h, anim.loop_count, q, method) {
                let with_exif = agregar_exif_webp(&raw_webp, pack, autor).unwrap_or(raw_webp);
                if with_exif.len() <= 900 * 1024 || q <= 37.0 {
                    return Some(with_exif);
                }
            }
        }
        return None;
    }

    let decoded = if info.es_webp_animado {
        let f0 = primer_frame_webp(src)?;
        image::load_from_memory_with_format(&f0, ImageFormat::WebP)
            .or_else(|_| image::load_from_memory(&f0))
            .ok()?
    } else {
        image::load_from_memory(src).ok()?
    };

    let rgba = decoded.to_rgba8();
    let (sw, sh) = rgba.dimensions();
    let max_dim = if como_sticker { 512 } else { 1024 };
    let (tw, th) = if sw.max(sh) > max_dim {
        let s = max_dim as f64 / sw.max(sh) as f64;
        (((sw as f64 * s).round() as u32).max(16), ((sh as f64 * s).round() as u32).max(16))
    } else {
        (sw, sh)
    };
    let scaled_raw = resize_rgba_simd(rgba.into_raw(), sw, sh, tw, th, false)?;
    let img_in = RgbaImage::from_raw(tw, th, scaled_raw)?;
    let out_img = aplicar_efecto_rgba(img_in, efecto, texto_arriba, texto_abajo, None);
    let (ow, oh) = out_img.dimensions();

    if como_sticker {
        let canvas = fit_to_square_canvas(out_img.into_raw(), ow, oh, STICKER_SIZE, false)?;
        let encoder = webp::Encoder::from_rgba(&canvas, STICKER_SIZE, STICKER_SIZE);
        let mem = encoder.encode(85.0);
        let raw_webp = mem.as_ref();
        return agregar_exif_webp(raw_webp, pack, autor).or_else(|| Some(raw_webp.to_vec()));
    }

    let mut out = Cursor::new(Vec::with_capacity(96 * 1024));
    DynamicImage::ImageRgba8(out_img).write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// #1 Genera un sticker WebP animado (12 frames a 384x384) de texto con efecto neón/pulso.
pub fn sticker_texto_animado(texto: &str, estilo: &str, pack: &str, autor: &str) -> Option<Vec<u8>> {
    let clean = crate::cards::normalizar_texto_card(texto, 36, "DIKY");
    if clean.is_empty() {
        return None;
    }
    let words: Vec<&str> = clean.split_whitespace().collect();
    let (l1, l2) = if words.len() >= 2 && clean.chars().count() > 12 {
        let mid = words.len() / 2;
        (words[..mid].join(" "), words[mid..].join(" "))
    } else {
        (clean.clone(), String::new())
    };
    let len_max = l1.chars().count().max(l2.chars().count()).max(1);
    let base_fs = (300.0 / (len_max as f32 * 0.62)).clamp(28.0, 74.0);
    let palette = [
        ("#38bdf8", "#a855f7"),
        ("#a855f7", "#ec4899"),
        ("#ec4899", "#f43f5e"),
        ("#f43f5e", "#f59e0b"),
        ("#22c55e", "#38bdf8"),
        ("#06b6d4", "#6366f1"),
    ];
    let est = estilo.trim().to_ascii_lowercase();
    let is_rainbow = est != "fijo";
    let frames_raw: Vec<(Vec<u8>, i32)> = (0..12)
        .into_par_iter()
        .filter_map(|i| {
            let (c1, c2) = if is_rainbow { palette[i % palette.len()] } else { palette[0] };
            let phase = (i as f32 / 12.0) * std::f32::consts::TAU;
            let fs = base_fs * (1.0 + 0.08 * phase.sin());
            let dy = (6.0 * phase.cos()).round();
            let x1 = xml_escape_simple(&l1);
            let x2 = xml_escape_simple(&l2);
            let body = if x2.is_empty() {
                format!(
                    r##"<text x="192" y="{y}" text-anchor="middle" font-family="Segoe UI, Noto Sans, DejaVu Sans, Arial, sans-serif" font-size="{fs:.1}" font-weight="900" fill="url(#g)" stroke="#090d16" stroke-width="6" paint-order="stroke">{x1}</text>"##,
                    y = 204.0 + dy
                )
            } else {
                format!(
                    r##"<text x="192" y="{y1}" text-anchor="middle" font-family="Segoe UI, Noto Sans, DejaVu Sans, Arial, sans-serif" font-size="{fs:.1}" font-weight="900" fill="url(#g)" stroke="#090d16" stroke-width="6" paint-order="stroke">{x1}</text>
<text x="192" y="{y2}" text-anchor="middle" font-family="Segoe UI, Noto Sans, DejaVu Sans, Arial, sans-serif" font-size="{fs:.1}" font-weight="900" fill="url(#g)" stroke="#090d16" stroke-width="6" paint-order="stroke">{x2}</text>"##,
                    y1 = 166.0 + dy,
                    y2 = 238.0 + dy
                )
            };
            let svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 384 384">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="{c1}"/>
      <stop offset="100%" stop-color="{c2}"/>
    </linearGradient>
  </defs>
  <rect x="18" y="88" width="348" height="208" rx="34" fill="#0f172a" fill-opacity="0.88" stroke="url(#g)" stroke-width="4"/>
  {body}
</svg>"##
            );
            let rgba = crate::cards::render_svg_to_rgba(&svg, 384, 384)?;
            Some((rgba, (i as i32) * 80))
        })
        .collect();

    if frames_raw.len() < 4 {
        return None;
    }
    let raw_webp = encode_webp_frames(&frames_raw, 384, 384, 0, 72.0, 3)?;
    agregar_exif_webp(&raw_webp, pack, autor).or(Some(raw_webp))
}

fn xml_escape_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}

/// #4 Collage de 2 a 4 imágenes en paralelo con Rayon + SIMD.
pub fn crear_collage(imgs: &[Vec<u8>], como_sticker: bool, pack: &str, autor: &str) -> Option<Vec<u8>> {
    if imgs.len() < 2 || imgs.len() > 4 {
        return None;
    }
    let total = if como_sticker { 512u32 } else { 960u32 };
    let pad = if como_sticker { 8u32 } else { 16u32 };
    let cell = (total - pad * 3) / 2;

    let slots: Vec<(u32, u32, u32, u32)> = match imgs.len() {
        2 => vec![
            (pad, pad, cell, total - pad * 2),
            (pad * 2 + cell, pad, cell, total - pad * 2),
        ],
        3 => vec![
            (pad, pad, cell, cell),
            (pad * 2 + cell, pad, cell, cell),
            (pad, pad * 2 + cell, total - pad * 2, cell),
        ],
        _ => vec![
            (pad, pad, cell, cell),
            (pad * 2 + cell, pad, cell, cell),
            (pad, pad * 2 + cell, cell, cell),
            (pad * 2 + cell, pad * 2 + cell, cell, cell),
        ],
    };

    let decoded_cells: Option<Vec<(u32, u32, u32, u32, Vec<u8>)>> = imgs
        .par_iter()
        .zip(slots.par_iter())
        .map(|(buf, &(dx, dy, dw, dh))| {
            let img = image::load_from_memory(buf).ok()?.to_rgba8();
            let (sw, sh) = img.dimensions();
            let target_ar = dw as f64 / dh as f64;
            let src_ar = sw as f64 / sh as f64;
            let (cx, cy, cw, ch) = if src_ar > target_ar {
                let nw = ((sh as f64 * target_ar).round() as u32).clamp(1, sw);
                ((sw - nw) / 2, 0, nw, sh)
            } else {
                let nh = ((sw as f64 / target_ar).round() as u32).clamp(1, sh);
                (0, (sh - nh) / 2, sw, nh)
            };
            let cropped = image::imageops::crop_imm(&img, cx, cy, cw, ch).to_image();
            let scaled = resize_rgba_simd(cropped.into_raw(), cw, ch, dw, dh, false)?;
            Some((dx, dy, dw, dh, scaled))
        })
        .collect();
    let pieces = decoded_cells?;

    let mut canvas = vec![0u8; (total * total * 4) as usize];
    for px in canvas.chunks_exact_mut(4) {
        px[0] = 15;
        px[1] = 23;
        px[2] = 42;
        px[3] = 255;
    }
    let stride = (total as usize) * 4;
    for (dx, dy, dw, dh, buf) in pieces {
        let row_bytes = (dw as usize) * 4;
        for y in 0..dh {
            let soff = (y as usize) * row_bytes;
            let doff = ((dy + y) as usize) * stride + (dx as usize) * 4;
            canvas[doff..doff + row_bytes].copy_from_slice(&buf[soff..soff + row_bytes]);
        }
    }

    if como_sticker {
        let enc = webp::Encoder::from_rgba(&canvas, total, total);
        let mem = enc.encode(82.0);
        let raw = mem.as_ref();
        return agregar_exif_webp(raw, pack, autor).or_else(|| Some(raw.to_vec()));
    }

    let img_out = RgbaImage::from_raw(total, total, canvas)?;
    let mut out = Cursor::new(Vec::with_capacity(128 * 1024));
    DynamicImage::ImageRgba8(img_out).write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// #5 Transforma un sticker WebP animado: reversa, rapido o lento.
pub fn transformar_webp_animado(src: &[u8], modo: &str, pack: &str, autor: &str) -> Option<Vec<u8>> {
    if src.len() < 12 || !inspeccionar_media(src, false).es_webp_animado {
        return None;
    }
    let anim = decode_webp_frames(src)?;
    if anim.frames.len() < 2 {
        return None;
    }

    // Limitar a max 90 frames para mantener pico de RAM bajo (< 80 MB incluso en videos largos)
    let total = anim.frames.len();
    let step = if total > 90 { (total + 89) / 90 } else { 1 };
    let mut durations: Vec<i32> = Vec::with_capacity(total);
    for i in 0..total {
        let d = if i + 1 < total {
            (anim.frames[i + 1].1 - anim.frames[i].1).max(20)
        } else if i > 0 {
            (anim.frames[i].1 - anim.frames[i - 1].1).max(20)
        } else {
            80
        };
        durations.push(d);
    }

    let sampled: Vec<(Vec<u8>, i32)> = anim
        .frames
        .into_iter()
        .zip(durations.into_iter())
        .enumerate()
        .filter(|(idx, _)| idx % step == 0)
        .map(|(_, ((rgba, _ts), d))| (rgba, d))
        .collect();

    let m = modo.trim().to_ascii_lowercase();
    let mut ordered: Vec<(Vec<u8>, i32)> = match m.as_str() {
        "reversa" | "reverse" => sampled.into_iter().rev().collect(),
        _ => sampled,
    };

    let (nw, nh) = if anim.width > 384 || anim.height > 384 {
        let s = 384.0 / anim.width.max(anim.height) as f64;
        (((anim.width as f64 * s).round() as u32).clamp(16, 384), ((anim.height as f64 * s).round() as u32).clamp(16, 384))
    } else {
        (anim.width, anim.height)
    };

    let mut ts_acc = 0i32;
    let mut final_frames = Vec::with_capacity(ordered.len());
    for (rgba, orig_d) in ordered.drain(..) {
        let scaled = resize_rgba_simd(rgba, anim.width, anim.height, nw, nh, true)?;
        let d = match m.as_str() {
            "rapido" | "fast" | "2x" => (orig_d / 2).max(20),
            "lento" | "slow" | "0.5x" => (orig_d * 2).min(450),
            _ => orig_d.max(20),
        };
        final_frames.push((scaled, ts_acc));
        ts_acc = ts_acc.saturating_add(d);
    }

    for &(q, method) in &[(68.0f32, 3i32), (50.0, 4), (36.0, 4)] {
        if let Some(raw_webp) = encode_webp_frames(&final_frames, nw, nh, anim.loop_count, q, method) {
            let with_exif = agregar_exif_webp(&raw_webp, pack, autor).unwrap_or(raw_webp);
            if with_exif.len() <= 900 * 1024 || q <= 37.0 {
                return Some(with_exif);
            }
        }
    }
    None
}
