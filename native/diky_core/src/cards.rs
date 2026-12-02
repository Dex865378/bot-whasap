#![allow(dead_code)]

use std::fmt::Write;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use resvg::tiny_skia;
use resvg::usvg::{self, fontdb};

static FONT_DB: OnceLock<Arc<fontdb::Database>> = OnceLock::new();

fn get_font_db() -> Arc<fontdb::Database> {
    FONT_DB
        .get_or_init(|| {
            let mut db = fontdb::Database::new();
            let candidates = [
                r"C:\Windows\Fonts\segoeui.ttf",
                r"C:\Windows\Fonts\segoeuib.ttf",
                r"C:\Windows\Fonts\arial.ttf",
                r"C:\Windows\Fonts\arialbd.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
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

pub fn render_perfil_card_png(d: &PerfilCardData<'_>) -> Option<Vec<u8>> {
    let pct = if d.xp_max > 0 {
        ((d.xp as f64 / d.xp_max as f64) * 100.0).clamp(0.0, 100.0)
    } else {
        100.0
    };
    let bar_w = (680.0 * (pct / 100.0)).round().max(10.0) as u32;

    let nombre = xml_escape(d.nombre);
    let rango = xml_escape(d.rango);
    let clase = xml_escape(d.clase);
    let win_rate = xml_escape(d.win_rate);
    let mascota = xml_escape(d.mascota);
    let logros = xml_escape(d.logros);

    let mut svg = String::with_capacity(2400);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="800" height="420" viewBox="0 0 800 420">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a855f7"/>
    </linearGradient>
  </defs>
  <rect width="800" height="420" rx="24" fill="url(#bg)"/>
  <rect x="18" y="18" width="764" height="384" rx="18" fill="#0b1120" fill-opacity="0.72" stroke="#334155" stroke-width="2"/>
  <rect x="44" y="42" width="12" height="54" rx="6" fill="url(#accent)"/>
  <text x="72" y="70" font-family="Segoe UI, Arial, sans-serif" font-size="30" font-weight="bold" fill="#f8fafc">{nombre}</text>
  <text x="72" y="96" font-family="Segoe UI, Arial, sans-serif" font-size="17" fill="#94a3b8">{rango}  |  Clase: {clase}  |  Prestigio {prestigio}</text>

  <rect x="618" y="46" width="136" height="42" rx="12" fill="#1e293b" stroke="#38bdf8" stroke-width="1.5"/>
  <text x="686" y="73" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="bold" fill="#38bdf8">LVL {nivel}</text>

  <text x="60" y="142" font-family="Segoe UI, Arial, sans-serif" font-size="15" font-weight="bold" fill="#cbd5e1">EXPERIENCIA ({xp} / {xp_max} XP)</text>
  <text x="740" y="142" text-anchor="end" font-family="Segoe UI, Arial, sans-serif" font-size="15" font-weight="bold" fill="#38bdf8">{pct:.0}%</text>
  <rect x="60" y="154" width="680" height="20" rx="10" fill="#1e293b"/>
  <rect x="60" y="154" width="{bar_w}" height="20" rx="10" fill="url(#accent)"/>

  <rect x="60" y="202" width="212" height="88" rx="14" fill="#111827" stroke="#1e293b" stroke-width="1.5"/>
  <text x="80" y="232" font-family="Segoe UI, Arial, sans-serif" font-size="14" fill="#94a3b8">MONEDAS (DIKY)</text>
  <text x="80" y="268" font-family="Segoe UI, Arial, sans-serif" font-size="26" font-weight="bold" fill="#fbbf24">{monedas}</text>

  <rect x="294" y="202" width="212" height="88" rx="14" fill="#111827" stroke="#1e293b" stroke-width="1.5"/>
  <text x="314" y="232" font-family="Segoe UI, Arial, sans-serif" font-size="14" fill="#94a3b8">WIN RATE DUELOS</text>
  <text x="314" y="268" font-family="Segoe UI, Arial, sans-serif" font-size="26" font-weight="bold" fill="#34d399">{win_rate}%</text>

  <rect x="528" y="202" width="212" height="88" rx="14" fill="#111827" stroke="#1e293b" stroke-width="1.5"/>
  <text x="548" y="232" font-family="Segoe UI, Arial, sans-serif" font-size="14" fill="#94a3b8">MASCOTA</text>
  <text x="548" y="266" font-family="Segoe UI, Arial, sans-serif" font-size="20" font-weight="bold" fill="#f472b6">{mascota}</text>

  <rect x="60" y="312" width="680" height="58" rx="12" fill="#111827" stroke="#1e293b" stroke-width="1.5"/>
  <text x="80" y="347" font-family="Segoe UI, Arial, sans-serif" font-size="16" fill="#e2e8f0">Logros: {logros}</text>
  <text x="740" y="392" text-anchor="end" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#64748b">DIKY ENGINE v4.2 HYBRID RUST</text>
</svg>"##,
        nombre = nombre,
        rango = rango,
        clase = clase,
        prestigio = d.prestigio,
        nivel = d.nivel,
        xp = d.xp,
        xp_max = d.xp_max,
        pct = pct,
        bar_w = bar_w,
        monedas = d.monedas,
        win_rate = win_rate,
        mascota = mascota,
        logros = logros,
    );

    render_svg_a_png(&svg)
}
