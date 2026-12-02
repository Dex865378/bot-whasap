#![allow(dead_code)]

use std::io::Write;

use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::codecs::jpeg::JpegEncoder;
use image::GenericImageView;
use lopdf::{dictionary, Document, Object, Stream};
use rayon::prelude::*;

const PAGE_W: f32 = 620.0;
const HEAVY_PDF_THRESHOLD_BYTES: usize = 8 * 1024 * 1024;
const HEAVY_PAGE_THRESHOLD_BYTES: usize = 350 * 1024;

struct PreparedPage {
    width: u32,
    height: u32,
    is_jpeg: bool,
    data: Vec<u8>,
}

fn downscale_rgb_if_needed(rgb: Vec<u8>, w: u32, h: u32, max_w: u32) -> (u32, u32, Vec<u8>) {
    if w <= max_w || w == 0 || h == 0 {
        return (w, h, rgb);
    }
    let nw = max_w;
    let nh = ((h as f64 * nw as f64) / w as f64).round().max(1.0) as u32;
    let Ok(src_fir) = FirImage::from_vec_u8(w, h, rgb.clone(), PixelType::U8x3) else {
        return (w, h, rgb);
    };
    let mut dst_fir = FirImage::new(nw, nh, PixelType::U8x3);
    let mut resizer = Resizer::new();
    let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
    if resizer.resize(&src_fir, &mut dst_fir, Some(&opts)).is_ok() {
        (nw, nh, dst_fir.into_vec())
    } else {
        (w, h, rgb)
    }
}

fn prepare_page(buf: &[u8], compress_heavy: bool) -> Option<PreparedPage> {
    if buf.len() < 8 {
        return None;
    }
    let is_heavy_page = compress_heavy || buf.len() > HEAVY_PAGE_THRESHOLD_BYTES;
    // Fast path: JPEG liviano se incrusta directo sin re-codificar
    if !is_heavy_page && buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF {
        if let Ok((w, h)) = image::ImageReader::with_format(std::io::Cursor::new(buf), image::ImageFormat::Jpeg).into_dimensions() {
            if w > 0 && h > 0 {
                return Some(PreparedPage {
                    width: w,
                    height: h,
                    is_jpeg: true,
                    data: buf.to_vec(),
                });
            }
        }
    }

    let img = image::load_from_memory(buf).ok()?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let (tw, th, rgb) = if is_heavy_page {
        downscale_rgb_if_needed(img.to_rgb8().into_raw(), w, h, 1200)
    } else {
        (w, h, img.to_rgb8().into_raw())
    };

    if is_heavy_page {
        let mut jpeg_out = Vec::with_capacity((rgb.len() / 6).max(16 * 1024));
        let mut enc = JpegEncoder::new_with_quality(&mut jpeg_out, 76);
        if enc.encode(&rgb, tw, th, image::ExtendedColorType::Rgb8).is_ok() {
            // Si ya era JPEG y quedó más grande que el original, conservar el original
            if buf[0] == 0xFF && buf[1] == 0xD8 && jpeg_out.len() >= buf.len() {
                return Some(PreparedPage {
                    width: w,
                    height: h,
                    is_jpeg: true,
                    data: buf.to_vec(),
                });
            }
            return Some(PreparedPage {
                width: tw,
                height: th,
                is_jpeg: true,
                data: jpeg_out,
            });
        }
    }

    let mut enc = ZlibEncoder::new(Vec::with_capacity(rgb.len() / 2), Compression::fast());
    enc.write_all(&rgb).ok()?;
    let compressed = enc.finish().ok()?;
    Some(PreparedPage {
        width: tw,
        height: th,
        is_jpeg: false,
        data: compressed,
    })
}

/// Ensambla un PDF fuera del heap de V8 procesando páginas en paralelo con Rayon,
/// comprimiendo automáticamente páginas pesadas para mantener RAM y peso bajos.
pub fn ensamblar_pdf_mangas(pages: &[Vec<u8>]) -> Option<Vec<u8>> {
    if pages.is_empty() {
        return None;
    }
    let total_bytes: usize = pages.iter().map(|p| p.len()).sum();
    let compress_heavy = total_bytes > HEAVY_PDF_THRESHOLD_BYTES;
    let prepared: Vec<PreparedPage> = pages
        .par_iter()
        .filter_map(|p| prepare_page(p, compress_heavy))
        .collect();
    if prepared.is_empty() {
        return None;
    }

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut page_ids = Vec::with_capacity(prepared.len());

    for (idx, p) in prepared.into_iter().enumerate() {
        let page_h = (p.height as f32) * (PAGE_W / (p.width as f32));
        let filter = if p.is_jpeg { "DCTDecode" } else { "FlateDecode" };
        let img_dict = dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => p.width as i64,
            "Height" => p.height as i64,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8,
            "Filter" => filter,
            "Length" => p.data.len() as i64,
        };
        let img_id = doc.add_object(Stream::new(img_dict, p.data));

        let img_name = format!("Im{}", idx);
        let content_str = format!("q\n{PAGE_W:.2} 0 0 {page_h:.2} 0 0 cm\n/{img_name} Do\nQ\n");
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_str.into_bytes()));

        let mut xobj_dict = lopdf::Dictionary::new();
        xobj_dict.set(img_name.as_bytes(), img_id);
        let resources_id = doc.add_object(dictionary! {
            "XObject" => xobj_dict,
        });

        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), Object::Real(PAGE_W), Object::Real(page_h)],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        page_ids.push(page_id);
    }

    let kids: Vec<Object> = page_ids.iter().copied().map(Object::Reference).collect();
    let count = kids.len() as i64;
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => count,
        }),
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let mut out = Vec::with_capacity(256 * 1024);
    doc.save_to(&mut out).ok()?;
    Some(out)
}
