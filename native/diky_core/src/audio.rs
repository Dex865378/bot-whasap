#![allow(dead_code)]

pub fn validar_ogg_opus(buf: &[u8]) -> bool {
    if buf.len() < 100 || &buf[0..4] != b"OggS" {
        return false;
    }
    if !buf.windows(8).any(|w| w == b"OpusHead") {
        return false;
    }

    let mut pos = 0usize;
    let mut paginas = 0u32;
    let mut tiene_audio = false;

    while pos < buf.len() {
        if pos + 27 > buf.len() || &buf[pos..pos + 4] != b"OggS" {
            return false;
        }
        let num_segs = buf[pos + 26] as usize;
        let hdr_end = pos + 27 + num_segs;
        if hdr_end > buf.len() {
            return false;
        }
        let mut body_len = 0usize;
        for &seg in &buf[pos + 27..hdr_end] {
            body_len += seg as usize;
        }
        if hdr_end + body_len > buf.len() {
            return false;
        }
        paginas += 1;
        if paginas >= 3 && body_len > 0 {
            tiene_audio = true;
        }
        pos = hdr_end + body_len;
    }

    pos == buf.len() && paginas >= 3 && tiene_audio
}

pub fn calcular_waveform_pcm(pcm: &[u8]) -> Option<[u8; 64]> {
    let muestras = pcm.len() / 2;
    if muestras < 160 {
        return None;
    }
    const N: usize = 64;
    let paso = muestras / N;
    let mut promedios = [0f64; N];
    let mut max_promedio = 0f64;

    if paso > 0 {
        let paso_bytes = paso * 2;
        for (i, avg_slot) in promedios.iter_mut().enumerate() {
            let base = i * paso_bytes;
            let mut suma = 0u64;
            let slice = &pcm[base..base + paso_bytes];
            for pair in slice.chunks_exact(2) {
                let sample = i16::from_le_bytes([pair[0], pair[1]]);
                suma += (sample as i32).unsigned_abs() as u64;
            }
            let avg = (suma as f64) / (paso as f64);
            *avg_slot = avg;
            if avg > max_promedio {
                max_promedio = avg;
            }
        }
    }

    let mut waveform = [0u8; N];
    for (i, out) in waveform.iter_mut().enumerate() {
        *out = if max_promedio > 0.0 {
            let v = ((promedios[i] / max_promedio) * 100.0).round() as i32;
            v.clamp(0, 100) as u8
        } else {
            1
        };
    }
    Some(waveform)
}

#[inline]
fn read_varint(buf: &[u8], pos: &mut usize, hasta: usize) -> Option<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    while *pos < hasta {
        let b = buf[*pos];
        *pos += 1;
        if shift < 64 {
            val |= ((b & 0x7F) as u64) << shift;
        }
        if (b & 0x80) == 0 {
            return Some(val);
        }
        shift += 7;
        if shift > 70 {
            return None;
        }
    }
    None
}

pub fn escanear_protobuf_campo(
    buf: &[u8],
    desde: usize,
    hasta: usize,
    campo_objetivo: u32,
) -> Option<(usize, usize)> {
    if desde >= hasta || hasta > buf.len() {
        return None;
    }
    let mut pos = desde;
    while pos < hasta {
        let tag = read_varint(buf, &mut pos, hasta)? as u32;
        let field = tag >> 3;
        let wire = tag & 7;
        match wire {
            0 => {
                read_varint(buf, &mut pos, hasta)?;
            }
            1 => {
                if pos + 8 > hasta {
                    return None;
                }
                pos += 8;
            }
            2 => {
                let len = read_varint(buf, &mut pos, hasta)? as usize;
                let fin = pos.checked_add(len)?;
                if fin > hasta {
                    return None;
                }
                if field == campo_objetivo {
                    return Some((pos, fin));
                }
                pos = fin;
            }
            3 => {
                // Skip deprecated group until matching end-group (wire 4)
                let mut depth = 1u32;
                while depth > 0 && pos < hasta {
                    let gtag = read_varint(buf, &mut pos, hasta)? as u32;
                    match gtag & 7 {
                        0 => { read_varint(buf, &mut pos, hasta)?; }
                        1 => { pos = pos.checked_add(8)?; if pos > hasta { return None; } }
                        2 => {
                            let l = read_varint(buf, &mut pos, hasta)? as usize;
                            pos = pos.checked_add(l)?;
                            if pos > hasta { return None; }
                        }
                        3 => depth += 1,
                        4 => depth -= 1,
                        5 => { pos = pos.checked_add(4)?; if pos > hasta { return None; } }
                        _ => return None,
                    }
                }
            }
            4 => return None,
            5 => {
                if pos + 4 > hasta {
                    return None;
                }
                pos += 4;
            }
            _ => return None,
        }
    }
    None
}
