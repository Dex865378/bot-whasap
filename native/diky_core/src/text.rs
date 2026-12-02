#![allow(dead_code)]

const EXTENDED_PICTOGRAPHIC: &[(u32, u32)] = &[
    (0xa9, 0xa9), (0xae, 0xae), (0x203c, 0x203c), (0x2049, 0x2049), (0x2122, 0x2122),
    (0x2139, 0x2139), (0x2194, 0x2199), (0x21a9, 0x21aa), (0x231a, 0x231b), (0x2328, 0x2328),
    (0x23cf, 0x23cf), (0x23e9, 0x23f3), (0x23f8, 0x23fa), (0x24c2, 0x24c2), (0x25aa, 0x25ab),
    (0x25b6, 0x25b6), (0x25c0, 0x25c0), (0x25fb, 0x25fe), (0x2600, 0x2604), (0x260e, 0x260e),
    (0x2611, 0x2611), (0x2614, 0x2615), (0x2618, 0x2618), (0x261d, 0x261d), (0x2620, 0x2620),
    (0x2622, 0x2623), (0x2626, 0x2626), (0x262a, 0x262a), (0x262e, 0x262f), (0x2638, 0x263a),
    (0x2640, 0x2640), (0x2642, 0x2642), (0x2648, 0x2653), (0x265f, 0x2660), (0x2663, 0x2663),
    (0x2665, 0x2666), (0x2668, 0x2668), (0x267b, 0x267b), (0x267e, 0x267f), (0x2692, 0x2697),
    (0x2699, 0x2699), (0x269b, 0x269c), (0x26a0, 0x26a1), (0x26a7, 0x26a7), (0x26aa, 0x26ab),
    (0x26b0, 0x26b1), (0x26bd, 0x26be), (0x26c4, 0x26c5), (0x26c8, 0x26c8), (0x26ce, 0x26cf),
    (0x26d1, 0x26d1), (0x26d3, 0x26d4), (0x26e9, 0x26ea), (0x26f0, 0x26f5), (0x26f7, 0x26fa),
    (0x26fd, 0x26fd), (0x2702, 0x2702), (0x2705, 0x2705), (0x2708, 0x270d), (0x270f, 0x270f),
    (0x2712, 0x2712), (0x2714, 0x2714), (0x2716, 0x2716), (0x271d, 0x271d), (0x2721, 0x2721),
    (0x2728, 0x2728), (0x2733, 0x2734), (0x2744, 0x2744), (0x2747, 0x2747), (0x274c, 0x274c),
    (0x274e, 0x274e), (0x2753, 0x2755), (0x2757, 0x2757), (0x2763, 0x2764), (0x2795, 0x2797),
    (0x27a1, 0x27a1), (0x27b0, 0x27b0), (0x27bf, 0x27bf), (0x2934, 0x2935), (0x2b05, 0x2b07),
    (0x2b1b, 0x2b1c), (0x2b50, 0x2b50), (0x2b55, 0x2b55), (0x3030, 0x3030), (0x303d, 0x303d),
    (0x3297, 0x3297), (0x3299, 0x3299), (0x1f004, 0x1f004), (0x1f02c, 0x1f02f), (0x1f094, 0x1f09f),
    (0x1f0af, 0x1f0b0), (0x1f0c0, 0x1f0c0), (0x1f0cf, 0x1f0d0), (0x1f0f6, 0x1f0ff), (0x1f170, 0x1f171),
    (0x1f17e, 0x1f17f), (0x1f18e, 0x1f18e), (0x1f191, 0x1f19a), (0x1f1ae, 0x1f1e5), (0x1f201, 0x1f20f),
    (0x1f21a, 0x1f21a), (0x1f22f, 0x1f22f), (0x1f232, 0x1f23a), (0x1f23c, 0x1f23f), (0x1f249, 0x1f25f),
    (0x1f266, 0x1f321), (0x1f324, 0x1f393), (0x1f396, 0x1f397), (0x1f399, 0x1f39b), (0x1f39e, 0x1f3f0),
    (0x1f3f3, 0x1f3f5), (0x1f3f7, 0x1f3fa), (0x1f400, 0x1f4fd), (0x1f4ff, 0x1f53d), (0x1f549, 0x1f54e),
    (0x1f550, 0x1f567), (0x1f56f, 0x1f570), (0x1f573, 0x1f57a), (0x1f587, 0x1f587), (0x1f58a, 0x1f58d),
    (0x1f590, 0x1f590), (0x1f595, 0x1f596), (0x1f5a4, 0x1f5a5), (0x1f5a8, 0x1f5a8), (0x1f5b1, 0x1f5b2),
    (0x1f5bc, 0x1f5bc), (0x1f5c2, 0x1f5c4), (0x1f5d1, 0x1f5d3), (0x1f5dc, 0x1f5de), (0x1f5e1, 0x1f5e1),
    (0x1f5e3, 0x1f5e3), (0x1f5e8, 0x1f5e8), (0x1f5ef, 0x1f5ef), (0x1f5f3, 0x1f5f3), (0x1f5fa, 0x1f64f),
    (0x1f680, 0x1f6c5), (0x1f6cb, 0x1f6d2), (0x1f6d5, 0x1f6e5), (0x1f6e9, 0x1f6e9), (0x1f6eb, 0x1f6f0),
    (0x1f6f3, 0x1f6ff), (0x1f7da, 0x1f7ff), (0x1f80c, 0x1f80f), (0x1f848, 0x1f84f), (0x1f85a, 0x1f85f),
    (0x1f888, 0x1f88f), (0x1f8ae, 0x1f8af), (0x1f8bc, 0x1f8bf), (0x1f8c2, 0x1f8cf), (0x1f8d9, 0x1f8ff),
    (0x1f90c, 0x1f93a), (0x1f93c, 0x1f945), (0x1f947, 0x1f9ff), (0x1fa58, 0x1fa5f), (0x1fa6e, 0x1faff),
    (0x1fc00, 0x1fffd),
];

#[inline(always)]
fn is_extended_pictographic(cp: u32) -> bool {
    if cp < 0xa9 {
        return false;
    }
    if cp >= 0x1f300 {
        // Fast path for the main emoji blocks; still verify via binary search for gaps
    }
    EXTENDED_PICTOGRAPHIC
        .binary_search_by(|&(lo, hi)| {
            if cp < lo {
                std::cmp::Ordering::Greater
            } else if cp > hi {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

#[inline(always)]
fn is_emoji_char(c: char) -> bool {
    let cp = c as u32;
    if cp < 0xa9 {
        return false;
    }
    matches!(cp, 0x1F3FB..=0x1F3FF | 0x1F1E6..=0x1F1FF | 0x200D | 0xFE0F | 0x20E3)
        || is_extended_pictographic(cp)
}

#[inline(always)]
fn is_banner_char(c: char) -> bool {
    let cp = c as u32;
    matches!(cp, 0x2500..=0x257F | 0x2580..=0x259F | 0x25A0..=0x25FF | 0x2605 | 0x2606 | 0x2726 | 0x2727)
}

fn match_kaomoji(s: &str) -> Option<usize> {
    if s.starts_with("¯\\_(ツ)_/¯") {
        return Some("¯\\_(ツ)_/¯".len());
    }
    if s.starts_with("(づ｡◕‿‿◕｡)づ") {
        return Some("(づ｡◕‿‿◕｡)づ".len());
    }
    if s.starts_with("(╯") {
        let bytes = s.as_bytes();
        let mut i = "(╯".len();
        while i < bytes.len() {
            let ch = s[i..].chars().next()?;
            if ch == '\n' || ch == '\r' {
                break;
            }
            if s[i..].starts_with("╯︵") {
                let mut j = i + "╯︵".len();
                while j < bytes.len() {
                    let ws = s[j..].chars().next()?;
                    if ws.is_whitespace() {
                        j += ws.len_utf8();
                    } else {
                        break;
                    }
                }
                if s[j..].starts_with("┻━┻") {
                    return Some(j + "┻━┻".len());
                }
            }
            i += ch.len_utf8();
        }
    }
    if s.starts_with('(') {
        let mut j = 1;
        while let Some(c) = s[j..].chars().next() {
            if c.is_whitespace() {
                j += c.len_utf8();
            } else {
                break;
            }
        }
        if s[j..].starts_with('^') {
            j += 1;
            if let Some(mid) = s[j..].chars().next() {
                if matches!(mid, '_' | '-' | '.' | '~') {
                    j += 1;
                }
            }
            if s[j..].starts_with('^') {
                j += 1;
                while let Some(c) = s[j..].chars().next() {
                    if c.is_whitespace() {
                        j += c.len_utf8();
                    } else {
                        break;
                    }
                }
                if s[j..].starts_with(')') {
                    return Some(j + 1);
                }
            }
        }
    }
    None
}

#[inline(always)]
fn push_collapsed(out: &mut String, ch: char) {
    if ch == ' ' || ch == '\t' {
        let b = out.as_bytes();
        if let Some(&last) = b.last() {
            if last == b' ' {
                return;
            }
            if last == b'\t' {
                out.pop();
                out.push(' ');
                return;
            }
        }
        out.push(ch);
    } else if ch == '\n' {
        while matches!(out.as_bytes().last(), Some(b' ' | b'\t')) {
            out.pop();
        }
        if out.ends_with("\n\n") {
            return;
        }
        out.push('\n');
    } else {
        out.push(ch);
    }
}

/// Single-pass Unicode emoji/kaomoji/banner/whitespace sanitizer (zero intermediate String).
pub fn quitar_emojis(texto: &str) -> String {
    if texto.is_empty() {
        return String::new();
    }

    let mut out = String::with_capacity(texto.len());
    let bytes = texto.as_bytes();
    let len = texto.len();
    let mut i = 0usize;
    let mut banner_run_start: Option<usize> = None;
    let mut banner_count: usize = 0;

    while i < len {
        let b0 = bytes[i];
        // Ultra-fast ASCII path
        if b0 < 0x80 {
            // Check keycap [0-9#*]\uFE0F?\u20E3
            if matches!(b0, b'0'..=b'9' | b'#' | b'*') && i + 3 < len {
                let after1 = &texto[i + 1..];
                if after1.starts_with('\u{20E3}') {
                    banner_run_start = None;
                    banner_count = 0;
                    push_collapsed(&mut out, ' ');
                    i += 1 + '\u{20E3}'.len_utf8();
                    continue;
                }
                if let Some(after_fe) = after1.strip_prefix('\u{FE0F}') {
                    if after_fe.starts_with('\u{20E3}') {
                        banner_run_start = None;
                        banner_count = 0;
                        push_collapsed(&mut out, ' ');
                        i += 1 + '\u{FE0F}'.len_utf8() + '\u{20E3}'.len_utf8();
                        continue;
                    }
                }
            }
            // Check kaomoji starting with '('
            if b0 == b'(' {
                if let Some(klen) = match_kaomoji(&texto[i..]) {
                    banner_run_start = None;
                    banner_count = 0;
                    push_collapsed(&mut out, ' ');
                    i += klen;
                    continue;
                }
            }
            banner_run_start = None;
            banner_count = 0;
            push_collapsed(&mut out, b0 as char);
            i += 1;
            continue;
        }

        // Kaomoji starting with '¯' (0xC2 0xAF)
        if b0 == 0xC2 {
            if let Some(klen) = match_kaomoji(&texto[i..]) {
                banner_run_start = None;
                banner_count = 0;
                push_collapsed(&mut out, ' ');
                i += klen;
                continue;
            }
        }

        let ch = texto[i..].chars().next().unwrap();
        let ch_len = ch.len_utf8();

        if is_emoji_char(ch) {
            banner_run_start = None;
            banner_count = 0;
            push_collapsed(&mut out, ' ');
            i += ch_len;
            continue;
        }

        if is_banner_char(ch) {
            if banner_count == 0 {
                banner_run_start = Some(out.len());
                banner_count = 1;
                out.push(ch);
            } else {
                banner_count += 1;
                if banner_count == 2 {
                    if let Some(start_off) = banner_run_start {
                        out.truncate(start_off);
                    }
                    push_collapsed(&mut out, ' ');
                }
            }
            i += ch_len;
            continue;
        }

        banner_run_start = None;
        banner_count = 0;
        push_collapsed(&mut out, ch);
        i += ch_len;
    }

    let trimmed = out.trim();
    if trimmed.len() == out.len() {
        out
    } else {
        trimmed.to_string()
    }
}

#[inline]
fn strip_combining_and_fold(ch: char, out: &mut String) {
    let cp = ch as u32;
    if matches!(cp, 0x0300..=0x036F) {
        return;
    }
    let mapped = match ch {
        'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' | 'Å' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
        'ñ' | 'Ñ' => 'n',
        'ç' | 'Ç' => 'c',
        'ý' | 'ÿ' | 'Ý' | 'Ÿ' => 'y',
        c if c.is_ascii() => c.to_ascii_lowercase(),
        c => {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
            return;
        }
    };
    out.push(mapped);
}

pub fn normalizar_comando(txt: &str) -> String {
    let trimmed = txt.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        strip_combining_and_fold(ch, &mut out);
    }
    if out.ends_with('.') || out.ends_with(',') {
        out.pop();
    }
    out
}

pub fn sanitizar_texto(
    input: &str,
    remove_html: bool,
    trim: bool,
    max_len: usize,
    allow_newlines: bool,
) -> String {
    let mut s = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        if remove_html {
            if ch == '<' {
                in_tag = true;
                continue;
            }
            if in_tag {
                if ch == '>' {
                    in_tag = false;
                }
                continue;
            }
        }
        if !allow_newlines && (ch == '\n' || ch == '\r') {
            s.push(' ');
        } else {
            s.push(ch);
        }
    }
    let slice = if trim { s.trim() } else { s.as_str() };
    if max_len == 0 {
        return String::new();
    }
    let char_count = slice.chars().count();
    if char_count <= max_len {
        slice.to_string()
    } else {
        slice.chars().take(max_len).collect()
    }
}
