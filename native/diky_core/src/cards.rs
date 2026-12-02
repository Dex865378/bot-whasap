#![allow(dead_code)]

use std::fmt::Write;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use resvg::tiny_skia;
use resvg::usvg::{self, fontdb};

static FONT_DB: OnceLock<Arc<fontdb::Database>> = OnceLock::new();

const FONT_STACK: &str = "Segoe UI, Noto Sans, DejaVu Sans, Segoe UI Symbol, Cambria Math, Yu Gothic, Microsoft YaHei, Malgun Gothic, Arial, sans-serif";

fn get_font_db() -> Arc<fontdb::Database> {
    FONT_DB
        .get_or_init(|| {
            let mut db = fontdb::Database::new();
            let candidates = [
                r"C:\Windows\Fonts\segoeui.ttf",
                r"C:\Windows\Fonts\segoeuib.ttf",
                r"C:\Windows\Fonts\seguisb.ttf",
                r"C:\Windows\Fonts\arial.ttf",
                r"C:\Windows\Fonts\arialbd.ttf",
                r"C:\Windows\Fonts\seguisym.ttf",
                r"C:\Windows\Fonts\cambria.ttc",
                r"C:\Windows\Fonts\YuGothR.ttc",
                r"C:\Windows\Fonts\msgothic.ttc",
                r"C:\Windows\Fonts\malgun.ttf",
                r"C:\Windows\Fonts\msyh.ttc",
                r"C:\Windows\Fonts\DejaVuSans.ttf",
                r"C:\Windows\Fonts\DejaVuSans-Bold.ttf",
                r"C:\Windows\Fonts\DejaVuMathTeXGyre.ttf",
                r"C:\Windows\Fonts\NotoSans-Regular.ttf",
                r"C:\Windows\Fonts\NotoSans-Bold.ttf",
                r"C:\Windows\Fonts\NotoSansArabic-Regular.ttf",
                r"C:\Windows\Fonts\NotoSansHebrew-Regular.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
                "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
            ];
            let mut loaded = 0usize;
            for p in candidates {
                if Path::new(p).exists() && db.load_font_file(p).is_ok() {
                    loaded += 1;
                }
            }
            if loaded == 0 {
                db.load_system_fonts();
            }
            Arc::new(db)
        })
        .clone()
}

pub fn render_svg_a_png(svg: &str) -> Option<Vec<u8>> {
    if svg.is_empty() {
        return None;
    }
    let mut opts = usvg::Options::default();
    opts.fontdb = get_font_db();
    opts.font_family = "Segoe UI".to_string();

    let tree = usvg::Tree::from_str(svg, &opts).ok()?;
    let size = tree.size().to_int_size();
    let mut pixmap = tiny_skia::Pixmap::new(size.width(), size.height())?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    pixmap.encode_png().ok()
}

pub fn render_meme_overlay_rgba(w: u32, h: u32, top: &str, bottom: &str) -> Option<Vec<u8>> {
    if w == 0 || h == 0 {
        return None;
    }
    let top_clean = xml_escape(&normalizar_texto_card(top, 42, "").to_uppercase());
    let bot_clean = xml_escape(&normalizar_texto_card(bottom, 42, "").to_uppercase());
    if top_clean.is_empty() && bot_clean.is_empty() {
        return None;
    }

    let min_dim = w.min(h) as f32;
    let font_size = (min_dim * 0.105).clamp(20.0, 56.0);
    let stroke_w = (font_size * 0.14).clamp(2.5, 8.0);
    let cx = w as f32 / 2.0;
    let top_y = (font_size * 1.15).max(24.0);
    let bot_y = (h as f32 - font_size * 0.42).max(top_y + 10.0);

    let mut svg = String::with_capacity(1024);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"##
    );
    if !top_clean.is_empty() {
        let _ = write!(
            svg,
            r##"<text x="{cx}" y="{top_y}" text-anchor="middle" font-family="{FONT_STACK}" font-size="{font_size:.1}" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="{stroke_w:.1}" paint-order="stroke" stroke-linejoin="round">{top_clean}</text>"##
        );
    }
    if !bot_clean.is_empty() {
        let _ = write!(
            svg,
            r##"<text x="{cx}" y="{bot_y}" text-anchor="middle" font-family="{FONT_STACK}" font-size="{font_size:.1}" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="{stroke_w:.1}" paint-order="stroke" stroke-linejoin="round">{bot_clean}</text>"##
        );
    }
    svg.push_str("</svg>");

    let mut opts = usvg::Options::default();
    opts.fontdb = get_font_db();
    opts.font_family = "Segoe UI".to_string();

    let tree = usvg::Tree::from_str(&svg, &opts).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    Some(pixmap.take())
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn map_math_alphanumeric(cp: u32) -> Option<char> {
    match cp {
        // Explicit holes in Unicode Mathematical Alphanumeric Symbols (Letterlike block U+21xx)
        0x2102 => Some('C'),
        0x210A => Some('g'),
        0x210B | 0x210C | 0x210D => Some('H'),
        0x210E | 0x210F => Some('h'),
        0x2110 | 0x2111 => Some('I'),
        0x2112 | 0x2113 => Some('L'),
        0x2115 => Some('N'),
        0x2119 => Some('P'),
        0x211A => Some('Q'),
        0x211B | 0x211C | 0x211D => Some('R'),
        0x2124 => Some('Z'),
        0x2128 => Some('Z'),
        0x212C => Some('B'),
        0x212D => Some('C'),
        0x212F => Some('e'),
        0x2130 => Some('E'),
        0x2131 => Some('F'),
        0x2133 => Some('M'),
        0x2134 => Some('o'),
        // Bold / Italic / Bold-Italic / Script / Fraktur / Double-struck / Sans / Monospace A-Z & a-z
        0x1D400..=0x1D6A3 => {
            let offset = cp - 0x1D400;
            let in_style = offset % 52;
            let ch = if in_style < 26 {
                (b'A' + in_style as u8) as char
            } else {
                (b'a' + (in_style - 26) as u8) as char
            };
            Some(ch)
        }
        // Mathematical Bold / Double-Struck / Sans / Sans-Bold / Monospace digits 0-9
        0x1D7CE..=0x1D7FF => {
            let digit = (cp - 0x1D7CE) % 10;
            Some((b'0' + digit as u8) as char)
        }
        // Fullwidth ASCII variants U+FF01..=U+FF5E
        0xFF01..=0xFF5E => char::from_u32(cp - 0xFF01 + 0x21),
        // Small Caps common Latin subset
        0x1D00 => Some('A'),
        0x1D04 => Some('C'),
        0x1D05 => Some('D'),
        0x1D07 => Some('E'),
        0xA730 => Some('F'),
        0x0262 => Some('G'),
        0x029C => Some('H'),
        0x026A => Some('I'),
        0x1D0A => Some('J'),
        0x1D0B => Some('K'),
        0x029F => Some('L'),
        0x1D0D => Some('M'),
        0x0274 => Some('N'),
        0x1D0F => Some('O'),
        0x1D18 => Some('P'),
        0xA7AF => Some('Q'),
        0x0280 => Some('R'),
        0xA731 => Some('S'),
        0x1D1B => Some('T'),
        0x1D1C => Some('U'),
        0x1D20 => Some('V'),
        0x1D21 => Some('W'),
        0x028F => Some('Y'),
        0x1D22 => Some('Z'),
        // Circled / Negative Circled / Parenthesized A-Z, a-z, 1-9
        0x24B6..=0x24CF => Some((b'A' + (cp - 0x24B6) as u8) as char),
        0x24D0..=0x24E9 => Some((b'a' + (cp - 0x24D0) as u8) as char),
        0x2460..=0x2468 => Some((b'1' + (cp - 0x2460) as u8) as char),
        0x24EA => Some('0'),
        0x1F130..=0x1F149 => Some((b'A' + (cp - 0x1F130) as u8) as char),
        0x1F150..=0x1F169 => Some((b'A' + (cp - 0x1F150) as u8) as char),
        0x1F170..=0x1F189 => Some((b'A' + (cp - 0x1F170) as u8) as char),
        _ => None,
    }
}

#[inline]
fn is_supported_card_char(ch: char) -> bool {
    let cp = ch as u32;
    if ch.is_ascii() {
        return !ch.is_control();
    }
    // Latin-1 + Latin Extended + Greek + Cyrillic + Arabic + Hebrew + CJK + Kana + Hangul
    matches!(
        cp,
        0x00A0..=0x024F
            | 0x0370..=0x03FF
            | 0x0400..=0x04FF
            | 0x0590..=0x06FF
            | 0x2010..=0x2027
            | 0x2030..=0x203A
            | 0x20AC
            | 0x2190..=0x21FF
            | 0x25A0..=0x2606
            | 0x2713..=0x2728
            | 0x3000..=0x30FF
            | 0x3130..=0x318F
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
    )
}

/// Normaliza nombres decorados (fuentes Unicode raras, fullwidth, Zalgo, emojis sin soporte SVG)
/// para evitar cuadritos (`□□□`) al renderizar PNGs con resvg.
pub fn normalizar_texto_card(s: &str, max_chars: usize, fallback: &str) -> String {
    let no_emoji = crate::text::quitar_emojis(s);
    let src = if no_emoji.is_empty() { s } else { no_emoji.as_str() };

    let mut out = String::with_capacity(src.len());
    let mut prev_space = false;
    let mut combining_run = 0u8;

    for ch in src.chars() {
        let cp = ch as u32;
        if cp == 0xFE0E || cp == 0xFE0F || cp == 0x200D || (0x200B..=0x200F).contains(&cp) || cp == 0xFEFF {
            continue;
        }
        // Limitar marcas combinantes (Zalgo) a 1 si es latín estándar
        if (0x0300..=0x036F).contains(&cp) || (0x1AB0..=0x1AFF).contains(&cp) || (0xFE20..=0xFE2F).contains(&cp) {
            combining_run = combining_run.saturating_add(1);
            if combining_run <= 1 && cp <= 0x036F && !out.is_empty() {
                out.push(ch);
            }
            continue;
        }
        combining_run = 0;

        let mapped = map_math_alphanumeric(cp).unwrap_or(ch);
        if mapped.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if is_supported_card_char(mapped) {
            out.push(mapped);
            prev_space = false;
        }
    }

    let trimmed = out.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    let count = trimmed.chars().count();
    if count <= max_chars || max_chars == 0 {
        trimmed.to_string()
    } else {
        let cut: String = trimmed.chars().take(max_chars.saturating_sub(3)).collect();
        format!("{}...", cut.trim_end())
    }
}

fn format_compact_u64(v: u64) -> String {
    if v >= 1_000_000_000 {
        format!("{:.1}B", v as f64 / 1_000_000_000.0).replace(".0B", "B")
    } else if v >= 1_000_000 {
        format!("{:.1}M", v as f64 / 1_000_000.0).replace(".0M", "M")
    } else if v >= 10_000 {
        format!("{:.1}K", v as f64 / 1_000.0).replace(".0K", "K")
    } else {
        v.to_string()
    }
}

fn iniciales_nombre(s: &str) -> String {
    let clean = normalizar_texto_card(s, 20, "D");
    let mut parts = clean.split_whitespace();
    let mut out = String::new();
    if let Some(p1) = parts.next() {
        if let Some(c) = p1.chars().next() {
            out.extend(c.to_uppercase());
        }
    }
    if let Some(p2) = parts.next() {
        if let Some(c) = p2.chars().next() {
            out.extend(c.to_uppercase());
        }
    }
    if out.is_empty() {
        "DK".to_string()
    } else {
        out
    }
}

pub struct PerfilCardData<'a> {
    pub nombre: &'a str,
    pub rango: &'a str,
    pub nivel: u32,
    pub xp: u64,
    pub xp_max: u64,
    pub monedas: u64,
    pub clase: &'a str,
    pub prestigio: u32,
    pub win_rate: &'a str,
    pub mascota: &'a str,
    pub logros: &'a str,
}

fn paleta_rango(nivel: u32) -> (&'static str, &'static str, &'static str) {
    if nivel >= 500 {
        ("#f59e0b", "#ef4444", "#fde68a") // Deidad oro/carmesí
    } else if nivel >= 300 {
        ("#ec4899", "#8b5cf6", "#f9a8d4") // Sannin/Maestro magenta-violeta
    } else if nivel >= 100 {
        ("#38bdf8", "#818cf8", "#bae6fd") // Kage/Jonin cian-índigo
    } else {
        ("#10b981", "#38bdf8", "#a7f3d0") // Chunin/Genin esmeralda-cian
    }
}

pub fn render_perfil_card_png(d: &PerfilCardData<'_>) -> Option<Vec<u8>> {
    let pct = if d.xp_max > 0 {
        ((d.xp as f64 / d.xp_max as f64) * 100.0).clamp(0.0, 100.0)
    } else {
        100.0
    };
    let bar_w = (700.0 * (pct / 100.0)).round().max(12.0) as u32;
    let (acc1, acc2, acc_soft) = paleta_rango(d.nivel);

    let nombre = xml_escape(&normalizar_texto_card(d.nombre, 26, "Jugador"));
    let initials = xml_escape(&iniciales_nombre(d.nombre));
    let rango = xml_escape(&normalizar_texto_card(d.rango, 24, "Estudiante"));
    let clase = xml_escape(&normalizar_texto_card(d.clase, 18, "Novato"));
    let win_rate = xml_escape(&normalizar_texto_card(d.win_rate, 10, "0.0"));
    let mascota = xml_escape(&normalizar_texto_card(d.mascota, 18, "Ninguna"));
    let logros_norm = normalizar_texto_card(d.logros, 64, "Sin logros todavia");
    let monedas_str = format_compact_u64(d.monedas);
    let nivel_txt = if d.nivel >= 9999 {
        "MAX".to_string()
    } else {
        format!("LVL {}", d.nivel)
    };

    let logros_pills: Vec<String> = logros_norm
        .split('|')
        .map(|x| x.trim())
        .filter(|x| !x.is_empty())
        .take(4)
        .map(|x| xml_escape(x))
        .collect();

    let mut svg = String::with_capacity(5000);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="460" viewBox="0 0 840 460">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070b14"/>
      <stop offset="55%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#17153b"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="{acc1}"/>
      <stop offset="100%" stop-color="{acc2}"/>
    </linearGradient>
    <radialGradient id="glow1" cx="15%" cy="15%" r="55%">
      <stop offset="0%" stop-color="{acc1}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="{acc1}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="90%" cy="85%" r="50%">
      <stop offset="0%" stop-color="{acc2}" stop-opacity="0.20"/>
      <stop offset="100%" stop-color="{acc2}" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="840" height="460" rx="26" fill="url(#bg)"/>
  <rect width="840" height="460" rx="26" fill="url(#glow1)"/>
  <rect width="840" height="460" rx="26" fill="url(#glow2)"/>
  <rect x="16" y="16" width="808" height="428" rx="20" fill="#0b1120" fill-opacity="0.78" stroke="#334155" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="url(#accent)"/>

  <!-- Avatar badge -->
  <circle cx="82" cy="84" r="34" fill="#111827" stroke="url(#accent)" stroke-width="3"/>
  <text x="82" y="94" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="{acc_soft}">{initials}</text>

  <!-- Nombre y rango -->
  <text x="132" y="76" font-family="{FONT_STACK}" font-size="30" font-weight="bold" fill="#f8fafc">{nombre}</text>
  <rect x="132" y="90" width="142" height="24" rx="8" fill="#1e293b" stroke="{acc1}" stroke-opacity="0.55" stroke-width="1"/>
  <text x="203" y="106" text-anchor="middle" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="{acc_soft}">{rango}</text>
  <text x="288" y="106" font-family="{FONT_STACK}" font-size="14" fill="#94a3b8">Clase: {clase}  |  Prestigio {prestigio}</text>

  <!-- Nivel pill -->
  <rect x="652" y="54" width="138" height="48" rx="14" fill="#111827" stroke="url(#accent)" stroke-width="2"/>
  <text x="721" y="85" text-anchor="middle" font-family="{FONT_STACK}" font-size="20" font-weight="bold" fill="{acc_soft}">{nivel_txt}</text>

  <!-- Barra XP -->
  <text x="50" y="156" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="#94a3b8">PROGRESO DE NIVEL</text>
  <text x="790" y="156" text-anchor="end" font-family="{FONT_STACK}" font-size="14" font-weight="bold" fill="{acc_soft}">{xp} / {xp_max} XP ({pct:.0}%)</text>
  <rect x="50" y="168" width="740" height="20" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1"/>
  <rect x="50" y="168" width="{bar_w}" height="20" rx="10" fill="url(#accent)"/>

  <!-- Card 1: Monedas -->
  <rect x="50" y="212" width="232" height="104" rx="16" fill="#0f172a" stroke="#334155" stroke-width="1.4"/>
  <circle cx="82" cy="244" r="14" fill="#f59e0b" fill-opacity="0.18" stroke="#f59e0b" stroke-width="1.5"/>
  <text x="82" y="249" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" font-weight="bold" fill="#fbbf24">$</text>
  <text x="106" y="249" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="#94a3b8">MONEDAS DIKY</text>
  <text x="70" y="294" font-family="{FONT_STACK}" font-size="30" font-weight="bold" fill="#fbbf24">{monedas_str}</text>

  <!-- Card 2: Win Rate -->
  <rect x="304" y="212" width="232" height="104" rx="16" fill="#0f172a" stroke="#334155" stroke-width="1.4"/>
  <circle cx="336" cy="244" r="14" fill="#10b981" fill-opacity="0.18" stroke="#10b981" stroke-width="1.5"/>
  <path d="M330 245 L335 250 L343 239" fill="none" stroke="#34d399" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="360" y="249" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="#94a3b8">WIN RATE DUELOS</text>
  <text x="324" y="294" font-family="{FONT_STACK}" font-size="30" font-weight="bold" fill="#34d399">{win_rate}%</text>

  <!-- Card 3: Mascota -->
  <rect x="558" y="212" width="232" height="104" rx="16" fill="#0f172a" stroke="#334155" stroke-width="1.4"/>
  <circle cx="590" cy="244" r="14" fill="#ec4899" fill-opacity="0.18" stroke="#ec4899" stroke-width="1.5"/>
  <circle cx="590" cy="246" r="4" fill="#f472b6"/>
  <circle cx="585" cy="240" r="2" fill="#f472b6"/>
  <circle cx="595" cy="240" r="2" fill="#f472b6"/>
  <text x="614" y="249" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="#94a3b8">MASCOTA ACTIVA</text>
  <text x="578" y="292" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#f472b6">{mascota}</text>

  <!-- Logros -->
  <rect x="50" y="336" width="740" height="68" rx="14" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
  <text x="70" y="362" font-family="{FONT_STACK}" font-size="12" font-weight="bold" fill="#94a3b8">LOGROS DESBLOQUEADOS</text>
"##,
        acc1 = acc1,
        acc2 = acc2,
        acc_soft = acc_soft,
        initials = initials,
        nombre = nombre,
        rango = rango,
        clase = clase,
        prestigio = d.prestigio,
        nivel_txt = nivel_txt,
        xp = d.xp,
        xp_max = d.xp_max,
        pct = pct,
        bar_w = bar_w,
        monedas_str = monedas_str,
        win_rate = win_rate,
        mascota = mascota,
    );

    let mut px = 70u32;
    for pill in logros_pills {
        let pw = ((pill.chars().count() as u32) * 9 + 26).min(172);
        if px + pw > 775 {
            break;
        }
        let cx = px + pw / 2;
        let _ = write!(
            svg,
            r##"  <rect x="{px}" y="370" width="{pw}" height="24" rx="8" fill="#1e293b" stroke="{acc1}" stroke-opacity="0.5" stroke-width="1"/>
  <text x="{cx}" y="386" text-anchor="middle" font-family="{FONT_STACK}" font-size="12" font-weight="bold" fill="#e2e8f0">{pill}</text>
"##
        );
        px += pw + 10;
    }

    svg.push_str(&format!(
        r##"  <text x="790" y="428" text-anchor="end" font-family="{FONT_STACK}" font-size="11" fill="#64748b">DIKY ENGINE v4.3 HYBRID RUST</text>
</svg>"##
    ));

    render_svg_a_png(&svg)
}

fn color_categoria_mascota(cat: &str) -> (&'static str, &'static str) {
    match cat.trim().to_ascii_lowercase().as_str() {
        "dinosaurio" => ("#22c55e", "#15803d"),
        "ave" => ("#38bdf8", "#0284c7"),
        "dragon" => ("#f97316", "#dc2626"),
        "acuatico" => ("#06b6d4", "#2563eb"),
        "mitico" => ("#a855f7", "#ec4899"),
        _ => ("#eab308", "#10b981"),
    }
}

/// Tarjeta visual de !parque. Cada línea de `rows_tsv`:
/// `tipo\tversion\tcantidad\tes_principal\thambre\tcomidas\tatk\tcategoria`
pub fn render_parque_card_png(
    owner: &str,
    total: u32,
    page: u32,
    total_pages: u32,
    rows_tsv: &str,
) -> Option<Vec<u8>> {
    struct PetRow {
        nombre: String,
        sub: String,
        es_principal: bool,
        hambre: u32,
        comidas: u32,
        atk: u32,
        cat: String,
    }

    let mut pets = Vec::new();
    for line in rows_tsv.lines().take(6) {
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.is_empty() {
            continue;
        }
        let tipo = normalizar_texto_card(cols[0], 20, "Mascota");
        let version = cols.get(1).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
        let cantidad = cols.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(1);
        let es_principal = cols.get(3).map(|s| *s == "1" || *s == "true").unwrap_or(false);
        let hambre = cols.get(4).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0).min(100);
        let comidas = cols.get(5).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
        let atk = cols.get(6).and_then(|s| s.parse::<u32>().ok()).unwrap_or(50);
        let cat = cols.get(7).copied().unwrap_or("salvaje").to_string();

        let mut nombre = tipo;
        if version > 0 {
            let _ = write!(nombre, " v{version}");
        }
        if cantidad > 1 {
            let _ = write!(nombre, " x{cantidad}");
        }
        let sub = normalizar_texto_card(&cat, 14, "Mascota").to_uppercase();
        pets.push(PetRow {
            nombre,
            sub,
            es_principal,
            hambre,
            comidas,
            atk,
            cat,
        });
    }
    if pets.is_empty() {
        return None;
    }

    let rows_count = (pets.len() + 1) / 2;
    let height = 148 + (rows_count as u32) * 116 + 34;
    let owner_clean = xml_escape(&normalizar_texto_card(owner, 24, "Entrenador"));

    let mut svg = String::with_capacity(6000);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="{height}" viewBox="0 0 840 {height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#07110e"/>
      <stop offset="55%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#0a1a28"/>
    </linearGradient>
    <linearGradient id="hdr" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="840" height="{height}" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="{h_in}" rx="18" fill="#0b1120" fill-opacity="0.82" stroke="#1e3a3a" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="url(#hdr)"/>

  <text x="46" y="64" font-family="{FONT_STACK}" font-size="27" font-weight="bold" fill="#f8fafc">PARQUE DE MASCOTAS</text>
  <text x="46" y="90" font-family="{FONT_STACK}" font-size="15" fill="#94a3b8">Entrenador: {owner_clean}  |  Total: {total} mascotas</text>

  <rect x="668" y="42" width="124" height="38" rx="12" fill="#111827" stroke="#10b981" stroke-width="1.5"/>
  <text x="730" y="66" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" font-weight="bold" fill="#34d399">PAG {page} / {total_pages}</text>
"##,
        h_in = height - 32
    );

    for (idx, p) in pets.iter().enumerate() {
        let col = (idx % 2) as u32;
        let row = (idx / 2) as u32;
        let x = 44 + col * 384;
        let y = 114 + row * 116;
        let (c1, c2) = color_categoria_mascota(&p.cat);
        let stroke = if p.es_principal { "#fbbf24" } else { c1 };
        let bar_color = if p.hambre >= 65 {
            "#22c55e"
        } else if p.hambre >= 35 {
            "#f59e0b"
        } else {
            "#ef4444"
        };
        let bar_w = ((230.0 * (p.hambre as f64 / 100.0)).round() as u32).max(6);
        let pet_name = xml_escape(&p.nombre);
        let cat_txt = xml_escape(&p.sub);

        let _ = write!(
            svg,
            r##"  <rect x="{x}" y="{y}" width="368" height="102" rx="14" fill="#111827" stroke="{stroke}" stroke-width="1.6"/>
  <rect x="{x}" y="{y}" width="8" height="102" rx="4" fill="{c2}"/>
  <text x="{tx}" y="{ty1}" font-family="{FONT_STACK}" font-size="19" font-weight="bold" fill="#f8fafc">{pet_name}</text>
  <text x="{tx}" y="{ty2}" font-family="{FONT_STACK}" font-size="12" font-weight="bold" fill="{c1}">{cat_txt}  |  Comidas: {comidas}/100</text>
  <rect x="{ax}" y="{ay}" width="76" height="24" rx="8" fill="#1e293b" stroke="{c1}" stroke-opacity="0.7" stroke-width="1"/>
  <text x="{acx}" y="{aty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="12" font-weight="bold" fill="#f8fafc">ATK {atk}</text>
  <text x="{tx}" y="{hy}" font-family="{FONT_STACK}" font-size="12" fill="#cbd5e1">Salud / Hambre: {hambre}%</text>
  <rect x="{tx}" y="{by}" width="230" height="10" rx="5" fill="#1e293b"/>
  <rect x="{tx}" y="{by}" width="{bar_w}" height="10" rx="5" fill="{bar_color}"/>
"##,
            tx = x + 22,
            ty1 = y + 30,
            ty2 = y + 50,
            ax = x + 278,
            ay = y + 14,
            acx = x + 316,
            aty = y + 30,
            hy = y + 72,
            by = y + 80,
            comidas = p.comidas,
            atk = p.atk,
            hambre = p.hambre
        );

        if p.es_principal {
            let bx = x + 266;
            let by_p = y + 72;
            let bcx = x + 310;
            let bty = y + 88;
            let _ = write!(
                svg,
                r##"  <rect x="{bx}" y="{by_p}" width="88" height="22" rx="7" fill="#fbbf24"/>
  <text x="{bcx}" y="{bty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="11" font-weight="bold" fill="#0f172a">PRINCIPAL</text>
"##
            );
        }
    }

    let fy = height - 24;
    let _ = write!(
        svg,
        r##"  <text x="794" y="{fy}" text-anchor="end" font-family="{FONT_STACK}" font-size="11" fill="#64748b">DIKY ENGINE v4.3 HYBRID RUST</text>
</svg>"##
    );

    render_svg_a_png(&svg)
}

/// Tarjeta visual de !mejor (podio oro/plata/bronce + tabla top 4-10).
/// Cada línea de `rows_tsv`: `nombre\tvalor\tetiqueta`
pub fn render_mejor_card_png(titulo: &str, subtitulo: &str, rows_tsv: &str) -> Option<Vec<u8>> {
    struct Entry {
        nombre: String,
        valor: String,
        etiqueta: String,
    }
    let mut rows = Vec::new();
    for line in rows_tsv.lines().take(10) {
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        rows.push(Entry {
            nombre: normalizar_texto_card(cols.first().copied().unwrap_or("Jugador"), 18, "Jugador"),
            valor: normalizar_texto_card(cols.get(1).copied().unwrap_or("0"), 14, "0"),
            etiqueta: normalizar_texto_card(cols.get(2).copied().unwrap_or(""), 20, ""),
        });
    }
    if rows.is_empty() {
        return None;
    }

    let extra_rows = rows.len().saturating_sub(3) as u32;
    let height = 310 + extra_rows * 44 + 42;
    let tit = xml_escape(&normalizar_texto_card(titulo, 32, "RANKING GLOBAL"));
    let sub = xml_escape(&normalizar_texto_card(subtitulo, 46, "Mejores jugadores de Diky"));

    let mut svg = String::with_capacity(6000);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="{height}" viewBox="0 0 840 {height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a0c1b"/>
      <stop offset="50%" stop-color="#141831"/>
      <stop offset="100%" stop-color="#1f1235"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#fde047"/>
    </linearGradient>
  </defs>
  <rect width="840" height="{height}" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="{h_in}" rx="18" fill="#0b1020" fill-opacity="0.82" stroke="#334155" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="url(#gold)"/>

  <text x="420" y="64" text-anchor="middle" font-family="{FONT_STACK}" font-size="28" font-weight="bold" fill="#f8fafc">{tit}</text>
  <text x="420" y="90" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" fill="#94a3b8">{sub}</text>
"##,
        h_in = height - 32
    );

    // Podio Top 3: orden visual [2, 1, 3]
    let podium_slots: &[(usize, u32, u32, &str, &str)] = &[
        (1, 52, 146, "#94a3b8", "#2"),
        (0, 304, 118, "#fbbf24", "#1"),
        (2, 556, 158, "#f97316", "#3"),
    ];
    for &(idx, x, y, color, rank_lbl) in podium_slots {
        if let Some(e) = rows.get(idx) {
            let h = 294 - y;
            let nm = xml_escape(&e.nombre);
            let val = xml_escape(&e.valor);
            let etq = xml_escape(&e.etiqueta);
            let cx = x + 116;
            let _ = write!(
                svg,
                r##"  <rect x="{x}" y="{y}" width="232" height="{h}" rx="16" fill="#111827" stroke="{color}" stroke-width="2"/>
  <circle cx="{cx}" cy="{cy}" r="18" fill="{color}"/>
  <text x="{cx}" y="{rty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" font-weight="bold" fill="#0f172a">{rank_lbl}</text>
  <text x="{cx}" y="{nty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="18" font-weight="bold" fill="#f8fafc">{nm}</text>
  <text x="{cx}" y="{vty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="{color}">{val}</text>
  <text x="{cx}" y="{ety}" text-anchor="middle" font-family="{FONT_STACK}" font-size="12" fill="#94a3b8">{etq}</text>
"##,
                cy = y + 28,
                rty = y + 34,
                nty = y + 70,
                vty = y + 100,
                ety = y + 122
            );
        }
    }

    for (k, e) in rows.iter().skip(3).enumerate() {
        let pos = k + 4;
        let ry = 312 + (k as u32) * 44;
        let nm = xml_escape(&e.nombre);
        let val = xml_escape(&e.valor);
        let etq = xml_escape(&e.etiqueta);
        let _ = write!(
            svg,
            r##"  <rect x="52" y="{ry}" width="736" height="36" rx="10" fill="#111827" stroke="#1e293b" stroke-width="1"/>
  <text x="74" y="{ty}" font-family="{FONT_STACK}" font-size="15" font-weight="bold" fill="#38bdf8">#{pos}</text>
  <text x="122" y="{ty}" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#f1f5f9">{nm}</text>
  <text x="580" y="{ty}" text-anchor="end" font-family="{FONT_STACK}" font-size="13" fill="#94a3b8">{etq}</text>
  <text x="770" y="{ty}" text-anchor="end" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#fbbf24">{val}</text>
"##,
            ty = ry + 23
        );
    }

    let fy = height - 22;
    let _ = write!(
        svg,
        r##"  <text x="788" y="{fy}" text-anchor="end" font-family="{FONT_STACK}" font-size="11" fill="#64748b">DIKY ENGINE v4.3 HYBRID RUST</text>
</svg>"##
    );

    render_svg_a_png(&svg)
}

/// Tarjeta visual de !top <tema> (5 posiciones). Cada línea de `rows_tsv`: `posicion\tnombre`
pub fn render_top_card_png(tema: &str, rows_tsv: &str) -> Option<Vec<u8>> {
    let mut entries: Vec<(String, String)> = Vec::new();
    for (idx, line) in rows_tsv.lines().take(5).enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        let pos = cols
            .first()
            .copied()
            .filter(|s| !s.is_empty())
            .map(|s| normalizar_texto_card(s, 6, ""))
            .unwrap_or_else(|| format!("{}", idx + 1));
        let nom = normalizar_texto_card(cols.get(1).copied().unwrap_or("Miembro"), 26, "Miembro");
        entries.push((pos, nom));
    }
    if entries.is_empty() {
        return None;
    }

    let height = 140 + (entries.len() as u32) * 62 + 36;
    let tema_clean = xml_escape(&normalizar_texto_card(tema, 32, "GENERAL").to_uppercase());
    let colors = ["#fbbf24", "#cbd5e1", "#fb923c", "#38bdf8", "#a855f7"];

    let mut svg = String::with_capacity(4000);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="{height}" viewBox="0 0 840 {height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f0720"/>
      <stop offset="55%" stop-color="#131936"/>
      <stop offset="100%" stop-color="#0b132b"/>
    </linearGradient>
    <linearGradient id="neon" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f43f5e"/>
      <stop offset="50%" stop-color="#a855f7"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="840" height="{height}" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="{h_in}" rx="18" fill="#090d1a" fill-opacity="0.82" stroke="#334155" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="url(#neon)"/>

  <text x="420" y="60" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" font-weight="bold" fill="#a855f7">RANKING DEL GRUPO</text>
  <text x="420" y="94" text-anchor="middle" font-family="{FONT_STACK}" font-size="28" font-weight="bold" fill="#f8fafc">TOP 5: {tema_clean}</text>
"##,
        h_in = height - 32
    );

    for (i, (pos, nom)) in entries.iter().enumerate() {
        let y = 118 + (i as u32) * 62;
        let c = colors[i.min(colors.len() - 1)];
        let bar_w = 560 - (i as u32) * 70;
        let pos_x = xml_escape(pos);
        let nom_x = xml_escape(nom);
        let _ = write!(
            svg,
            r##"  <rect x="46" y="{y}" width="748" height="50" rx="14" fill="#111827" stroke="{c}" stroke-opacity="0.7" stroke-width="1.4"/>
  <rect x="46" y="{y}" width="{bar_w}" height="50" rx="14" fill="{c}" fill-opacity="0.08"/>
  <circle cx="80" cy="{cy}" r="16" fill="{c}"/>
  <text x="80" y="{ty_pos}" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" font-weight="bold" fill="#0f172a">#{pos_x}</text>
  <text x="114" y="{ty_nom}" font-family="{FONT_STACK}" font-size="20" font-weight="bold" fill="#f8fafc">{nom_x}</text>
"##,
            cy = y + 25,
            ty_pos = y + 30,
            ty_nom = y + 32
        );
    }

    let fy = height - 22;
    let _ = write!(
        svg,
        r##"  <text x="794" y="{fy}" text-anchor="end" font-family="{FONT_STACK}" font-size="11" fill="#64748b">DIKY ENGINE v4.4 HYBRID RUST</text>
</svg>"##
    );

    render_svg_a_png(&svg)
}

pub fn render_svg_to_rgba(svg: &str, expected_w: u32, expected_h: u32) -> Option<Vec<u8>> {
    if svg.is_empty() || expected_w == 0 || expected_h == 0 {
        return None;
    }
    let mut opts = usvg::Options::default();
    opts.fontdb = get_font_db();
    opts.font_family = "Segoe UI".to_string();

    let tree = usvg::Tree::from_str(svg, &opts).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(expected_w, expected_h)?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    Some(pixmap.take())
}

fn render_svg_pixmap(svg: &str) -> Option<tiny_skia::Pixmap> {
    let mut opts = usvg::Options::default();
    opts.fontdb = get_font_db();
    opts.font_family = "Segoe UI".to_string();
    let tree = usvg::Tree::from_str(svg, &opts).ok()?;
    let sz = tree.size().to_int_size();
    let mut pixmap = tiny_skia::Pixmap::new(sz.width(), sz.height())?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    Some(pixmap)
}

fn wrap_lines(s: &str, max_cols: usize, max_lines: usize) -> Vec<String> {
    let clean = normalizar_texto_card(s, max_cols * max_lines + 16, "...");
    let mut lines = Vec::with_capacity(max_lines);
    let mut cur = String::new();
    for word in clean.split_whitespace() {
        let wlen = word.chars().count();
        let clen = cur.chars().count();
        if !cur.is_empty() && clen + 1 + wlen > max_cols {
            lines.push(cur);
            cur = String::new();
            if lines.len() >= max_lines {
                break;
            }
        }
        if lines.len() >= max_lines {
            break;
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        if wlen > max_cols && cur.is_empty() {
            cur.push_str(&word.chars().take(max_cols).collect::<String>());
        } else {
            cur.push_str(word);
        }
    }
    if !cur.is_empty() && lines.len() < max_lines {
        lines.push(cur);
    }
    if lines.is_empty() {
        lines.push("...".to_string());
    }
    lines
}

fn blit_photo_cover(pixmap: &mut tiny_skia::Pixmap, photo: &[u8], dx: u32, dy: u32, dw: u32, dh: u32) -> bool {
    let Ok(img) = image::load_from_memory(photo) else {
        return false;
    };
    let rgba = img.to_rgba8();
    let (sw, sh) = rgba.dimensions();
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return false;
    }
    // Crop aspect center (object-fit: cover)
    let target_ar = dw as f64 / dh as f64;
    let src_ar = sw as f64 / sh as f64;
    let (cx, cy, cw, ch) = if src_ar > target_ar {
        let new_w = ((sh as f64 * target_ar).round() as u32).clamp(1, sw);
        ((sw - new_w) / 2, 0, new_w, sh)
    } else {
        let new_h = ((sw as f64 / target_ar).round() as u32).clamp(1, sh);
        (0, (sh - new_h) / 2, sw, new_h)
    };
    let cropped = image::imageops::crop_imm(&rgba, cx, cy, cw, ch).to_image();
    let Ok(src_fir) = fast_image_resize::images::Image::from_vec_u8(
        cw,
        ch,
        cropped.into_raw(),
        fast_image_resize::PixelType::U8x4,
    ) else {
        return false;
    };
    let mut dst_fir = fast_image_resize::images::Image::new(dw, dh, fast_image_resize::PixelType::U8x4);
    let mut resizer = fast_image_resize::Resizer::new();
    let opts = fast_image_resize::ResizeOptions::new()
        .resize_alg(fast_image_resize::ResizeAlg::Convolution(fast_image_resize::FilterType::Bilinear));
    if resizer.resize(&src_fir, &mut dst_fir, Some(&opts)).is_err() {
        return false;
    }
    let src_bytes = dst_fir.into_vec();
    let pw = pixmap.width();
    let ph = pixmap.height();
    let dst = pixmap.data_mut();
    for y in 0..dh {
        let py = dy + y;
        if py >= ph {
            break;
        }
        for x in 0..dw {
            let px = dx + x;
            if px >= pw {
                break;
            }
            let si = ((y * dw + x) * 4) as usize;
            let di = ((py * pw + px) * 4) as usize;
            let a = src_bytes[si + 3] as u32;
            if a == 255 {
                dst[di] = src_bytes[si];
                dst[di + 1] = src_bytes[si + 1];
                dst[di + 2] = src_bytes[si + 2];
                dst[di + 3] = 255;
            } else if a > 0 {
                // premultiply
                dst[di] = ((src_bytes[si] as u32 * a) / 255) as u8;
                dst[di + 1] = ((src_bytes[si + 1] as u32 * a) / 255) as u8;
                dst[di + 2] = ((src_bytes[si + 2] as u32 * a) / 255) as u8;
                dst[di + 3] = a as u8;
            }
        }
    }
    true
}

/// #24 Sticker estilo WhatsApp Quote (burbuja 512x512 WebP transparente + EXIF).
pub fn render_quote_sticker_webp(nombre: &str, texto: &str, pack: &str, autor: &str) -> Option<Vec<u8>> {
    let nom = xml_escape(&normalizar_texto_card(nombre, 24, "Usuario"));
    let inits = xml_escape(&iniciales_nombre(nombre));
    let lines = wrap_lines(texto, 26, 6);
    let bubble_h = 84 + (lines.len() as u32) * 32 + 24;
    let bubble_y = (512u32.saturating_sub(bubble_h)) / 2;

    let mut svg = String::with_capacity(2800);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="av" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a855f7"/>
    </linearGradient>
  </defs>
  <circle cx="54" cy="{av_y}" r="34" fill="url(#av)" stroke="#0f172a" stroke-width="3"/>
  <text x="54" y="{av_ty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#ffffff">{inits}</text>
  <rect x="98" y="{bubble_y}" width="396" height="{bubble_h}" rx="24" fill="#182229" stroke="#2a3942" stroke-width="2"/>
  <text x="122" y="{nom_y}" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#38bdf8">{nom}</text>
"##,
        av_y = bubble_y + 38,
        av_ty = bubble_y + 47,
        nom_y = bubble_y + 42
    );

    for (i, line) in lines.iter().enumerate() {
        let ly = bubble_y + 80 + (i as u32) * 32;
        let lx = xml_escape(line);
        let _ = write!(
            svg,
            r##"  <text x="122" y="{ly}" font-family="{FONT_STACK}" font-size="23" fill="#e9edef">{lx}</text>
"##
        );
    }
    let _ = write!(
        svg,
        r##"  <text x="474" y="{fy}" text-anchor="end" font-family="{FONT_STACK}" font-size="13" fill="#8696a0">DIKY QUOTE</text>
</svg>"##,
        fy = bubble_y + bubble_h - 14
    );

    let pix = render_svg_pixmap(&svg)?;
    // Un-premultiply? Quote background is opaque #182229 and transparent outside: alpha=0/255 mostly; edge pixels ok for WebP encoder.
    let enc = webp::Encoder::from_rgba(pix.data(), 512, 512);
    let mem = enc.encode(86.0);
    let raw = mem.as_ref();
    crate::media::agregar_exif_webp(raw, pack, autor).or_else(|| Some(raw.to_vec()))
}

/// #3 Cartel WANTED / SE BUSCA estilo RPG con foto opcional incrustada.
pub fn render_wanted_card_png(photo: Option<&[u8]>, nombre: &str, bounty: &str) -> Option<Vec<u8>> {
    let nom = xml_escape(&normalizar_texto_card(nombre, 20, "DESCONOCIDO").to_uppercase());
    let inits = xml_escape(&iniciales_nombre(nombre));
    let b_txt = xml_escape(&normalizar_texto_card(bounty, 18, "10,000"));

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="760" viewBox="0 0 600 760">
  <defs>
    <linearGradient id="parch" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2b2114"/>
      <stop offset="50%" stop-color="#1f170e"/>
      <stop offset="100%" stop-color="#140f09"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#d97706"/>
      <stop offset="50%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>
  </defs>
  <rect width="600" height="760" rx="22" fill="url(#parch)"/>
  <rect x="18" y="18" width="564" height="724" rx="16" fill="none" stroke="url(#gold)" stroke-width="4"/>
  <rect x="28" y="28" width="544" height="704" rx="12" fill="none" stroke="#92400e" stroke-width="1.5"/>
  <text x="300" y="96" text-anchor="middle" font-family="{FONT_STACK}" font-size="56" font-weight="bold" fill="url(#gold)">SE BUSCA</text>
  <text x="300" y="124" text-anchor="middle" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#d6d3d1">VIVO O MUERTO  •  DIKY BOUNTY</text>

  <rect x="76" y="146" width="448" height="360" rx="10" fill="#0f0b07" stroke="#f59e0b" stroke-width="3"/>
  <circle cx="300" cy="326" r="88" fill="#292524" stroke="#f59e0b" stroke-width="3"/>
  <text x="300" y="346" text-anchor="middle" font-family="{FONT_STACK}" font-size="56" font-weight="bold" fill="#fde68a">{inits}</text>

  <text x="300" y="566" text-anchor="middle" font-family="{FONT_STACK}" font-size="36" font-weight="bold" fill="#fef3c7">{nom}</text>
  <rect x="96" y="592" width="408" height="76" rx="14" fill="#0c0a09" stroke="#f59e0b" stroke-width="2"/>
  <text x="300" y="618" text-anchor="middle" font-family="{FONT_STACK}" font-size="13" font-weight="bold" fill="#fbbf24">RECOMPENSA</text>
  <text x="300" y="654" text-anchor="middle" font-family="{FONT_STACK}" font-size="32" font-weight="bold" fill="#fde047">$ {b_txt} DIKY</text>
  <text x="300" y="710" text-anchor="middle" font-family="{FONT_STACK}" font-size="13" fill="#a8a29e">EMITIDO POR EL GREMIO DIKY</text>
</svg>"##
    );

    let mut pix = render_svg_pixmap(&svg)?;
    if let Some(bytes) = photo {
        blit_photo_cover(&mut pix, bytes, 82, 152, 436, 348);
    }
    pix.encode_png().ok()
}

/// #3 Marco decorativo (neon, polaroid, oro) sobre foto enviada/citada.
pub fn render_marco_card_png(photo: &[u8], estilo: &str, titulo: &str) -> Option<Vec<u8>> {
    let est = estilo.trim().to_ascii_lowercase();
    let tit = xml_escape(&normalizar_texto_card(titulo, 26, "DIKY STUDIO"));

    if est == "polaroid" {
        let svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="700" viewBox="0 0 600 700">
  <rect width="600" height="700" rx="12" fill="#f8fafc"/>
  <rect x="34" y="34" width="532" height="520" fill="#0f172a"/>
  <text x="300" y="632" text-anchor="middle" font-family="{FONT_STACK}" font-size="28" font-weight="bold" fill="#1e293b">{tit}</text>
  <text x="300" y="664" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" fill="#64748b">DIKY MEMORIES</text>
</svg>"##
        );
        let mut pix = render_svg_pixmap(&svg)?;
        if !blit_photo_cover(&mut pix, photo, 34, 34, 532, 520) {
            return None;
        }
        return pix.encode_png().ok();
    }

    let (c1, c2, lbl) = if est == "oro" || est == "gold" {
        ("#f59e0b", "#fde047", "EDICION DORADA")
    } else {
        ("#ec4899", "#38bdf8", "NEON FRAME")
    };
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <defs>
    <linearGradient id="fr" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="{c1}"/>
      <stop offset="100%" stop-color="{c2}"/>
    </linearGradient>
  </defs>
  <rect width="600" height="600" rx="28" fill="#090d16"/>
  <rect x="14" y="14" width="572" height="572" rx="22" fill="none" stroke="url(#fr)" stroke-width="8"/>
  <rect x="36" y="36" width="528" height="492" rx="14" fill="#111827"/>
  <text x="300" y="566" text-anchor="middle" font-family="{FONT_STACK}" font-size="18" font-weight="bold" fill="{c2}">{tit}  •  {lbl}</text>
</svg>"##
    );
    let mut pix = render_svg_pixmap(&svg)?;
    if !blit_photo_cover(&mut pix, photo, 38, 38, 524, 488) {
        return None;
    }
    pix.encode_png().ok()
}

/// #9 Tarjeta visual !ship / !love.
pub fn render_ship_card_png(nom1: &str, nom2: &str, pct: u32, veredicto: &str) -> Option<Vec<u8>> {
    let pct_c = pct.min(100);
    let n1 = xml_escape(&normalizar_texto_card(nom1, 18, "Persona 1"));
    let n2 = xml_escape(&normalizar_texto_card(nom2, 18, "Persona 2"));
    let i1 = xml_escape(&iniciales_nombre(nom1));
    let i2 = xml_escape(&iniciales_nombre(nom2));
    let verd = xml_escape(&normalizar_texto_card(veredicto, 40, "Afinidad calculada"));
    let bar_w = ((700.0 * (pct_c as f64 / 100.0)).round() as u32).max(10);

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="380" viewBox="0 0 840 380">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#19081b"/>
      <stop offset="50%" stop-color="#1e1033"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="love" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f43f5e"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect width="840" height="380" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="348" rx="18" fill="#090b14" fill-opacity="0.78" stroke="#be185d" stroke-opacity="0.55" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="url(#love)"/>
  <text x="420" y="56" text-anchor="middle" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#f472b6">MEDIDOR DE COMPATIBILIDAD</text>

  <circle cx="170" cy="148" r="50" fill="#1e293b" stroke="#38bdf8" stroke-width="3"/>
  <text x="170" y="160" text-anchor="middle" font-family="{FONT_STACK}" font-size="32" font-weight="bold" fill="#bae6fd">{i1}</text>
  <text x="170" y="224" text-anchor="middle" font-family="{FONT_STACK}" font-size="18" font-weight="bold" fill="#f8fafc">{n1}</text>

  <circle cx="670" cy="148" r="50" fill="#1e293b" stroke="#f43f5e" stroke-width="3"/>
  <text x="670" y="160" text-anchor="middle" font-family="{FONT_STACK}" font-size="32" font-weight="bold" fill="#fecdd3">{i2}</text>
  <text x="670" y="224" text-anchor="middle" font-family="{FONT_STACK}" font-size="18" font-weight="bold" fill="#f8fafc">{n2}</text>

  <!-- Corazon vectorial -->
  <path d="M420 184 C420 184 358 144 358 106 C358 84 376 70 396 70 C410 70 420 82 420 82 C420 82 430 70 444 70 C464 70 482 84 482 106 C482 144 420 184 420 184 Z" fill="url(#love)"/>
  <text x="420" y="138" text-anchor="middle" font-family="{FONT_STACK}" font-size="26" font-weight="bold" fill="#ffffff">{pct_c}%</text>

  <rect x="70" y="254" width="700" height="22" rx="11" fill="#1e293b"/>
  <rect x="70" y="254" width="{bar_w}" height="22" rx="11" fill="url(#love)"/>

  <text x="420" y="320" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#f9a8d4">{verd}</text>
</svg>"##
    );
    render_svg_a_png(&svg)
}

/// #8 Tarjeta VS de combate (!duelo, !duelo_real, !lucha).
pub fn render_vs_card_png(
    titulo: &str,
    nom_a: &str,
    stat_a: &str,
    nom_b: &str,
    stat_b: &str,
    ganador: &str,
    detalle: &str,
) -> Option<Vec<u8>> {
    let tit = xml_escape(&normalizar_texto_card(titulo, 30, "COMBATE ARENA"));
    let na = xml_escape(&normalizar_texto_card(nom_a, 18, "Luchador A"));
    let sa = xml_escape(&normalizar_texto_card(stat_a, 24, "ATK"));
    let ia = xml_escape(&iniciales_nombre(nom_a));
    let nb = xml_escape(&normalizar_texto_card(nom_b, 18, "Luchador B"));
    let sb = xml_escape(&normalizar_texto_card(stat_b, 24, "ATK"));
    let ib = xml_escape(&iniciales_nombre(nom_b));
    let win = xml_escape(&normalizar_texto_card(ganador, 26, "Empate"));
    let det = xml_escape(&normalizar_texto_card(detalle, 54, "Combate resuelto"));

    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="420" viewBox="0 0 840 420">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#081b33"/>
      <stop offset="50%" stop-color="#111827"/>
      <stop offset="100%" stop-color="#2b0916"/>
    </linearGradient>
    <linearGradient id="vs" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#ef4444"/>
    </linearGradient>
  </defs>
  <rect width="840" height="420" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="388" rx="18" fill="#090d16" fill-opacity="0.72" stroke="#334155" stroke-width="1.5"/>
  <text x="420" y="54" text-anchor="middle" font-family="{FONT_STACK}" font-size="20" font-weight="bold" fill="#fbbf24">{tit}</text>

  <rect x="44" y="76" width="326" height="196" rx="16" fill="#0f172a" stroke="#38bdf8" stroke-width="2"/>
  <circle cx="207" cy="134" r="36" fill="#1e293b" stroke="#38bdf8" stroke-width="2.5"/>
  <text x="207" y="145" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#bae6fd">{ia}</text>
  <text x="207" y="206" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#f8fafc">{na}</text>
  <text x="207" y="238" text-anchor="middle" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#38bdf8">{sa}</text>

  <rect x="470" y="76" width="326" height="196" rx="16" fill="#0f172a" stroke="#f43f5e" stroke-width="2"/>
  <circle cx="633" cy="134" r="36" fill="#1e293b" stroke="#f43f5e" stroke-width="2.5"/>
  <text x="633" y="145" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#fecdd3">{ib}</text>
  <text x="633" y="206" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#f8fafc">{nb}</text>
  <text x="633" y="238" text-anchor="middle" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="#f43f5e">{sb}</text>

  <circle cx="420" cy="174" r="34" fill="url(#vs)" stroke="#0f172a" stroke-width="4"/>
  <text x="420" y="184" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#ffffff">VS</text>

  <rect x="44" y="294" width="752" height="90" rx="16" fill="#111827" stroke="#fbbf24" stroke-width="2"/>
  <text x="420" y="328" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#fde047">GANADOR: {win}</text>
  <text x="420" y="362" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" fill="#cbd5e1">{det}</text>
</svg>"##
    );
    render_svg_a_png(&svg)
}

/// #10, #11, #25 Tarjeta modular multipropósito para !inventario, !tienda, !logros, !tareas y !topactivos.
/// Cada fila TSV: `label\tvalor\tpct_0_a_100\testado` (estado: `ok` | `lock` | `bar` | `pill`)
pub fn render_lista_card_png(titulo: &str, subtitulo: &str, acento: &str, rows_tsv: &str) -> Option<Vec<u8>> {
    struct Row {
        label: String,
        valor: String,
        pct: u32,
        estado: String,
    }
    let mut rows = Vec::new();
    for line in rows_tsv.lines().take(12) {
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        rows.push(Row {
            label: normalizar_texto_card(cols.first().copied().unwrap_or("Item"), 34, "Item"),
            valor: normalizar_texto_card(cols.get(1).copied().unwrap_or(""), 22, ""),
            pct: cols.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0).min(100),
            estado: cols.get(3).copied().unwrap_or("pill").trim().to_ascii_lowercase(),
        });
    }
    if rows.is_empty() {
        return None;
    }

    let ac = if acento.starts_with('#') && acento.len() == 7 {
        acento
    } else {
        "#38bdf8"
    };
    let row_h = 52u32;
    let height = 132 + (rows.len() as u32) * row_h + 34;
    let tit = xml_escape(&normalizar_texto_card(titulo, 32, "LISTA DIKY"));
    let sub = xml_escape(&normalizar_texto_card(subtitulo, 48, ""));

    let mut svg = String::with_capacity(5000);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="840" height="{height}" viewBox="0 0 840 {height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070b14"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
  </defs>
  <rect width="840" height="{height}" rx="24" fill="url(#bg)"/>
  <rect x="16" y="16" width="808" height="{h_in}" rx="18" fill="#0b1120" fill-opacity="0.86" stroke="#334155" stroke-width="1.5"/>
  <rect x="16" y="16" width="808" height="6" rx="3" fill="{ac}"/>
  <text x="48" y="62" font-family="{FONT_STACK}" font-size="26" font-weight="bold" fill="#f8fafc">{tit}</text>
  <text x="48" y="88" font-family="{FONT_STACK}" font-size="14" fill="#94a3b8">{sub}</text>
"##,
        h_in = height - 32
    );

    for (i, r) in rows.iter().enumerate() {
        let y = 112 + (i as u32) * row_h;
        let lbl = xml_escape(&r.label);
        let val = xml_escape(&r.valor);
        let ty = y + 28;
        let _ = write!(
            svg,
            r##"  <rect x="44" y="{y}" width="752" height="42" rx="11" fill="#111827" stroke="#1e293b" stroke-width="1.2"/>
"##
        );
        if r.estado == "bar" && r.pct > 0 {
            let bw = ((752.0 * (r.pct as f64 / 100.0)).round() as u32).max(16);
            let _ = write!(
                svg,
                r##"  <rect x="44" y="{y}" width="{bw}" height="42" rx="11" fill="{ac}" fill-opacity="0.16"/>
"##
            );
        }
        let dot_color = match r.estado.as_str() {
            "ok" => "#22c55e",
            "lock" => "#64748b",
            _ => ac,
        };
        let cy = y + 21;
        let val_color = match r.estado.as_str() {
            "ok" => "#4ade80",
            "lock" => "#94a3b8",
            _ => "#fbbf24",
        };
        let _ = write!(
            svg,
            r##"  <circle cx="66" cy="{cy}" r="6" fill="{dot_color}"/>
  <text x="86" y="{ty}" font-family="{FONT_STACK}" font-size="17" font-weight="bold" fill="#f1f5f9">{lbl}</text>
  <text x="774" y="{ty}" text-anchor="end" font-family="{FONT_STACK}" font-size="16" font-weight="bold" fill="{val_color}">{val}</text>
"##
        );
    }

    let fy = height - 20;
    let _ = write!(
        svg,
        r##"  <text x="794" y="{fy}" text-anchor="end" font-family="{FONT_STACK}" font-size="11" fill="#64748b">DIKY ENGINE v4.4 HYBRID RUST</text>
</svg>"##
    );
    render_svg_a_png(&svg)
}

/// #7 Tableros gráficos vectoriales para !ttt, !c4, !naval y !ahorcado.
pub fn render_tablero_card_png(tipo: &str, titulo: &str, subtitulo: &str, estado: &str) -> Option<Vec<u8>> {
    let kind = tipo.trim().to_ascii_lowercase();
    let tit = xml_escape(&normalizar_texto_card(titulo, 30, "JUEGO DIKY"));
    let sub = xml_escape(&normalizar_texto_card(subtitulo, 46, "Tu turno"));

    match kind.as_str() {
        "ttt" => {
            let cells: Vec<char> = estado.chars().take(9).collect();
            let mut svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="640" viewBox="0 0 600 640">
  <rect width="600" height="640" rx="24" fill="#090d16"/>
  <rect x="16" y="16" width="568" height="608" rx="18" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>
  <text x="300" y="58" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#f8fafc">{tit}</text>
  <text x="300" y="86" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" fill="#94a3b8">{sub}</text>
"##
            );
            for i in 0..9 {
                let col = (i % 3) as u32;
                let row = (i / 3) as u32;
                let x = 75 + col * 155;
                let y = 118 + row * 155;
                let ch = cells.get(i).copied().unwrap_or('.');
                let stroke = if ch == 'X' { "#38bdf8" } else if ch == 'O' { "#f43f5e" } else { "#1e293b" };
                let _ = write!(
                    svg,
                    r##"  <rect x="{x}" y="{y}" width="140" height="140" rx="18" fill="#111827" stroke="{stroke}" stroke-width="3"/>
"##
                );
                if ch == 'X' {
                    let _ = write!(
                        svg,
                        r##"  <line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#38bdf8" stroke-width="12" stroke-linecap="round"/>
  <line x1="{x2}" y1="{y1}" x2="{x1}" y2="{y2}" stroke="#38bdf8" stroke-width="12" stroke-linecap="round"/>
"##,
                        x1 = x + 36,
                        y1 = y + 36,
                        x2 = x + 104,
                        y2 = y + 104
                    );
                } else if ch == 'O' {
                    let _ = write!(
                        svg,
                        r##"  <circle cx="{cx}" cy="{cy}" r="38" fill="none" stroke="#f43f5e" stroke-width="12"/>
"##,
                        cx = x + 70,
                        cy = y + 70
                    );
                } else {
                    let _ = write!(
                        svg,
                        r##"  <text x="{cx}" y="{ty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="36" font-weight="bold" fill="#475569">{num}</text>
"##,
                        cx = x + 70,
                        ty = y + 84,
                        num = i + 1
                    );
                }
            }
            svg.push_str("</svg>");
            render_svg_a_png(&svg)
        }
        "c4" => {
            let cells: Vec<char> = estado.chars().take(42).collect();
            let mut svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="720" height="640" viewBox="0 0 720 640">
  <rect width="720" height="640" rx="24" fill="#090d16"/>
  <text x="360" y="52" text-anchor="middle" font-family="{FONT_STACK}" font-size="25" font-weight="bold" fill="#f8fafc">{tit}</text>
  <text x="360" y="80" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" fill="#94a3b8">{sub}</text>
  <rect x="64" y="102" width="592" height="476" rx="22" fill="#1d4ed8" stroke="#3b82f6" stroke-width="3"/>
"##
            );
            for c in 0..7u32 {
                let cx = 114 + c * 82;
                let _ = write!(
                    svg,
                    r##"  <text x="{cx}" y="612" text-anchor="middle" font-family="{FONT_STACK}" font-size="22" font-weight="bold" fill="#38bdf8">{num}</text>
"##,
                    num = c + 1
                );
            }
            for r in 0..6u32 {
                for c in 0..7u32 {
                    let ch = cells.get((r * 7 + c) as usize).copied().unwrap_or('.');
                    let fill = match ch {
                        'R' => "#ef4444",
                        'A' => "#facc15",
                        _ => "#090d16",
                    };
                    let cx = 114 + c * 82;
                    let cy = 148 + r * 76;
                    let _ = write!(
                        svg,
                        r##"  <circle cx="{cx}" cy="{cy}" r="30" fill="{fill}" stroke="#1e3a8a" stroke-width="2"/>
"##
                    );
                }
            }
            svg.push_str("</svg>");
            render_svg_a_png(&svg)
        }
        "naval" => {
            let cells: Vec<char> = estado.chars().take(25).collect();
            let cols_lbl = ["A", "B", "C", "D", "E"];
            let mut svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="660" viewBox="0 0 640 660">
  <rect width="640" height="660" rx="24" fill="#06121e"/>
  <rect x="16" y="16" width="608" height="628" rx="18" fill="#0b1a2b" stroke="#0e7490" stroke-width="2"/>
  <text x="320" y="56" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#67e8f9">{tit}</text>
  <text x="320" y="84" text-anchor="middle" font-family="{FONT_STACK}" font-size="15" fill="#94a3b8">{sub}</text>
"##
            );
            for c in 0..5u32 {
                let cx = 140 + c * 92;
                let lbl = cols_lbl[c as usize];
                let _ = write!(
                    svg,
                    r##"  <text x="{cx}" y="120" text-anchor="middle" font-family="{FONT_STACK}" font-size="20" font-weight="bold" fill="#22d3ee">{lbl}</text>
"##
                );
            }
            for r in 0..5u32 {
                let cy_lbl = 186 + r * 92;
                let _ = write!(
                    svg,
                    r##"  <text x="64" y="{cy_lbl}" text-anchor="middle" font-family="{FONT_STACK}" font-size="20" font-weight="bold" fill="#22d3ee">{num}</text>
"##,
                    num = r + 1
                );
                for c in 0..5u32 {
                    let ch = cells.get((r * 5 + c) as usize).copied().unwrap_or('.');
                    let x = 98 + c * 92;
                    let y = 134 + r * 92;
                    let (fill, sym, sc) = match ch {
                        'H' => ("#7f1d1d", "X", "#f87171"),
                        'M' => ("#0e7490", "•", "#67e8f9"),
                        _ => ("#0f172a", "", "#334155"),
                    };
                    let _ = write!(
                        svg,
                        r##"  <rect x="{x}" y="{y}" width="84" height="84" rx="12" fill="{fill}" stroke="#164e63" stroke-width="2"/>
  <text x="{cx}" y="{ty}" text-anchor="middle" font-family="{FONT_STACK}" font-size="34" font-weight="bold" fill="{sc}">{sym}</text>
"##,
                        cx = x + 42,
                        ty = y + 54
                    );
                }
            }
            svg.push_str("</svg>");
            render_svg_a_png(&svg)
        }
        "ahorcado" => {
            let mut parts = estado.splitn(2, '|');
            let vidas = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(4).min(6);
            let oculto = xml_escape(&normalizar_texto_card(parts.next().unwrap_or("_ _"), 36, "_ _"));
            let errores = 4u32.saturating_sub(vidas.min(4));
            let mut svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="680" height="460" viewBox="0 0 680 460">
  <rect width="680" height="460" rx="24" fill="#090d16"/>
  <rect x="16" y="16" width="648" height="428" rx="18" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>
  <text x="340" y="56" text-anchor="middle" font-family="{FONT_STACK}" font-size="24" font-weight="bold" fill="#f8fafc">{tit}</text>
  <text x="340" y="84" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" fill="#94a3b8">{sub}</text>
  <!-- Horca -->
  <line x1="70" y1="360" x2="210" y2="360" stroke="#94a3b8" stroke-width="6" stroke-linecap="round"/>
  <line x1="115" y1="360" x2="115" y2="128" stroke="#94a3b8" stroke-width="6" stroke-linecap="round"/>
  <line x1="115" y1="128" x2="225" y2="128" stroke="#94a3b8" stroke-width="6" stroke-linecap="round"/>
  <line x1="225" y1="128" x2="225" y2="162" stroke="#f59e0b" stroke-width="4" stroke-linecap="round"/>
"##
            );
            if errores >= 1 {
                svg.push_str(r##"  <circle cx="225" cy="186" r="24" fill="none" stroke="#f43f5e" stroke-width="5"/>"##);
            }
            if errores >= 2 {
                svg.push_str(r##"  <line x1="225" y1="210" x2="225" y2="282" stroke="#f43f5e" stroke-width="5" stroke-linecap="round"/>"##);
            }
            if errores >= 3 {
                svg.push_str(r##"  <line x1="225" y1="228" x2="190" y2="262" stroke="#f43f5e" stroke-width="5" stroke-linecap="round"/>
  <line x1="225" y1="228" x2="260" y2="262" stroke="#f43f5e" stroke-width="5" stroke-linecap="round"/>"##);
            }
            if errores >= 4 {
                svg.push_str(r##"  <line x1="225" y1="282" x2="196" y2="328" stroke="#f43f5e" stroke-width="5" stroke-linecap="round"/>
  <line x1="225" y1="282" x2="254" y2="328" stroke="#f43f5e" stroke-width="5" stroke-linecap="round"/>"##);
            }
            let _ = write!(
                svg,
                r##"  <rect x="290" y="170" width="346" height="120" rx="16" fill="#111827" stroke="#38bdf8" stroke-width="2"/>
  <text x="463" y="210" text-anchor="middle" font-family="{FONT_STACK}" font-size="14" font-weight="bold" fill="#94a3b8">VIDAS RESTANTES: {vidas}</text>
  <text x="463" y="256" text-anchor="middle" font-family="{FONT_STACK}" font-size="28" font-weight="bold" fill="#fde047">{oculto}</text>
</svg>"##
            );
            render_svg_a_png(&svg)
        }
        _ => None,
    }
}
