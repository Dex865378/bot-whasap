#![allow(dead_code)]

use std::io::Cursor;

use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{DynamicImage, ImageFormat, RgbaImage};

use crate::media::{agregar_exif_webp, inspeccionar_media, primer_frame_webp};

const STICKER_SIZE: u32 = 512;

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
    if sw == 0 || sh == 0 {
        return None;
    }

    let scale = (STICKER_SIZE as f64 / sw as f64).min(STICKER_SIZE as f64 / sh as f64);
    let nw = ((sw as f64 * scale).round() as u32).clamp(1, STICKER_SIZE);
    let nh = ((sh as f64 * scale).round() as u32).clamp(1, STICKER_SIZE);

    let resized_bytes: Vec<u8> = if nw == sw && nh == sh {
        rgba.into_raw()
    } else {
        let src_fir = FirImage::from_vec_u8(sw, sh, rgba.into_raw(), PixelType::U8x4).ok()?;
        let mut dst_fir = FirImage::new(nw, nh, PixelType::U8x4);
        let mut resizer = Resizer::new();
        let opts = ResizeOptions::new()
            .resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3));
        resizer.resize(&src_fir, &mut dst_fir, Some(&opts)).ok()?;
        dst_fir.into_vec()
    };

    let mut canvas = vec![0u8; (STICKER_SIZE * STICKER_SIZE * 4) as usize];
    let ox = ((STICKER_SIZE - nw) / 2) as usize;
    let oy = ((STICKER_SIZE - nh) / 2) as usize;
    let src_stride = (nw as usize) * 4;
    let dst_stride = (STICKER_SIZE as usize) * 4;
    for y in 0..(nh as usize) {
        let s_off = y * src_stride;
        let d_off = (oy + y) * dst_stride + ox * 4;
        canvas[d_off..d_off + src_stride].copy_from_slice(&resized_bytes[s_off..s_off + src_stride]);
    }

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
