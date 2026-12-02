#![allow(dead_code)]

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaInfo {
    pub es_gif: bool,
    pub es_webp: bool,
    pub es_webp_animado: bool,
    pub es_mp4: bool,
    pub es_animado: bool,
    pub width: u32,
    pub height: u32,
    pub ext: &'static str,
}

#[inline]
fn read_u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn read_u24_le(b: &[u8], off: usize) -> u32 {
    (b[off] as u32) | ((b[off + 1] as u32) << 8) | ((b[off + 2] as u32) << 16)
}

#[inline]
fn read_u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn write_u24_le(dst: &mut [u8], val: u32) {
    dst[0] = (val & 0xFF) as u8;
    dst[1] = ((val >> 8) & 0xFF) as u8;
    dst[2] = ((val >> 16) & 0xFF) as u8;
}

pub fn dimensiones_webp(buf: &[u8]) -> (u32, u32) {
    if buf.len() < 25 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WEBP" {
        return (512, 512);
    }
    let chunk = &buf[12..16];
    if chunk == b"VP8X" && buf.len() >= 30 {
        return (read_u24_le(buf, 24) + 1, read_u24_le(buf, 27) + 1);
    }
    if chunk == b"VP8L" && buf.len() >= 25 {
        let bits = read_u32_le(buf, 21);
        return ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1);
    }
    if chunk == b"VP8 " && buf.len() >= 30 && buf[23] == 0x9d && buf[24] == 0x01 && buf[25] == 0x2a {
        return (
            (read_u16_le(buf, 26) & 0x3FFF) as u32,
            (read_u16_le(buf, 28) & 0x3FFF) as u32,
        );
    }
    (512, 512)
}

pub fn inspeccionar_media(buf: &[u8], como_video: bool) -> MediaInfo {
    let es_gif = buf.len() > 3 && &buf[0..3] == b"GIF";
    let es_webp = buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP";
    let es_webp_animado = es_webp && buf[..buf.len().min(64)].windows(4).any(|w| w == b"ANIM");
    let es_mp4 = buf.len() > 12 && &buf[4..8] == b"ftyp";
    let es_animado = es_gif || es_webp_animado || es_mp4;
    let (width, height) = if es_webp {
        dimensiones_webp(buf)
    } else {
        (0, 0)
    };
    let ext = if !como_video {
        "png"
    } else if es_gif {
        "gif"
    } else if es_webp {
        "webp"
    } else {
        "mp4"
    };
    MediaInfo {
        es_gif,
        es_webp,
        es_webp_animado,
        es_mp4,
        es_animado,
        width,
        height,
        ext,
    }
}

struct Chunk<'a> {
    id: [u8; 4],
    data: &'a [u8],
}

fn parse_chunks<'a>(buf: &'a [u8], start_off: usize) -> Vec<Chunk<'a>> {
    let mut out = Vec::with_capacity(8);
    let mut off = start_off;
    while off + 8 <= buf.len() {
        let id = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
        let size = read_u32_le(buf, off + 4) as usize;
        let data_start = off + 8;
        if data_start.saturating_add(size) > buf.len() {
            break;
        }
        out.push(Chunk {
            id,
            data: &buf[data_start..data_start + size],
        });
        off = data_start + size + (size & 1);
    }
    out
}

pub fn primer_frame_webp(buf: &[u8]) -> Option<Vec<u8>> {
    if buf.len() < 20 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WEBP" {
        return None;
    }
    let chunks = parse_chunks(buf, 12);
    let anmf = chunks.iter().find(|c| &c.id == b"ANMF")?;
    if anmf.data.len() < 17 {
        return None;
    }
    let ancho = read_u24_le(anmf.data, 6) + 1;
    let alto = read_u24_le(anmf.data, 9) + 1;
    let frame = &anmf.data[16..];
    let tiene_alpha = parse_chunks(frame, 0).iter().any(|c| &c.id == b"ALPH");

    let extra_vp8x = if tiene_alpha { 18 } else { 0 };
    let mut out = Vec::with_capacity(12 + extra_vp8x + frame.len());
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");
    if tiene_alpha {
        let mut vp8x = [0u8; 18];
        vp8x[0..4].copy_from_slice(b"VP8X");
        vp8x[4..8].copy_from_slice(&10u32.to_le_bytes());
        vp8x[8] = 0x10;
        write_u24_le(&mut vp8x[12..15], ancho.saturating_sub(1));
        write_u24_le(&mut vp8x[15..18], alto.saturating_sub(1));
        out.extend_from_slice(&vp8x);
    }
    out.extend_from_slice(frame);
    let riff_len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    Some(out)
}

fn push_json_escaped(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

pub fn construir_exif(pack: &str, autor: &str) -> Vec<u8> {
    let mut json = String::with_capacity(128 + pack.len() + autor.len());
    json.push_str(r#"{"sticker-pack-id":"diky-bot","sticker-pack-name":"#);
    push_json_escaped(&mut json, pack);
    json.push_str(r#","sticker-pack-publisher":"#);
    push_json_escaped(&mut json, autor);
    json.push_str(r#","emojis":[""]}"#);

    let jb = json.as_bytes();
    let mut exif = Vec::with_capacity(22 + jb.len());
    exif.extend_from_slice(&[
        0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
        0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00,
        0x00, 0x00,
    ]);
    exif[14..18].copy_from_slice(&(jb.len() as u32).to_le_bytes());
    exif.extend_from_slice(jb);
    exif
}

#[inline]
fn write_chunk(out: &mut Vec<u8>, id: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(id);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() & 1 == 1 {
        out.push(0);
    }
}

pub fn agregar_exif_webp(webp: &[u8], pack: &str, autor: &str) -> Option<Vec<u8>> {
    if webp.len() < 12 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
        return None;
    }
    let chunks = parse_chunks(webp, 12);
    if chunks.is_empty() {
        return None;
    }

    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut flags: u8 = 0x08; // EXIF bit

    for c in &chunks {
        match &c.id {
            b"VP8X" if c.data.len() >= 10 => {
                flags |= c.data[0];
                width = Some(read_u24_le(c.data, 4) + 1);
                height = Some(read_u24_le(c.data, 7) + 1);
            }
            b"VP8L" if c.data.len() >= 5 && width.is_none() => {
                let bits = read_u32_le(c.data, 1);
                width = Some((bits & 0x3FFF) + 1);
                height = Some(((bits >> 14) & 0x3FFF) + 1);
            }
            b"VP8 " if c.data.len() >= 10 && c.data[3] == 0x9d && c.data[4] == 0x01 && c.data[5] == 0x2a && width.is_none() => {
                width = Some((read_u16_le(c.data, 6) & 0x3FFF) as u32);
                height = Some((read_u16_le(c.data, 8) & 0x3FFF) as u32);
            }
            b"ICCP" => flags |= 0x20,
            b"ALPH" => flags |= 0x10,
            b"XMP " => flags |= 0x04,
            b"ANIM" => flags |= 0x02,
            _ => {}
        }
    }

    let (w, h) = match (width, height) {
        (Some(w), Some(h)) if w > 0 && h > 0 => (w, h),
        _ => return None,
    };

    let exif = construir_exif(pack, autor);
    let mut out = Vec::with_capacity(webp.len() + 32 + exif.len());
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");

    let mut vp8x = [0u8; 10];
    vp8x[0] = flags | 0x08;
    write_u24_le(&mut vp8x[4..7], w - 1);
    write_u24_le(&mut vp8x[7..10], h - 1);
    write_chunk(&mut out, b"VP8X", &vp8x);

    for c in &chunks {
        if &c.id == b"VP8X" || &c.id == b"EXIF" || &c.id == b"XMP " {
            continue;
        }
        write_chunk(&mut out, &c.id, c.data);
    }

    write_chunk(&mut out, b"EXIF", &exif);

    for c in &chunks {
        if &c.id == b"XMP " {
            write_chunk(&mut out, &c.id, c.data);
        }
    }

    let riff_len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    Some(out)
}
