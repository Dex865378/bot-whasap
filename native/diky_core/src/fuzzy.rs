#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};

use crate::text::normalizar_comando;

#[inline]
fn levenshtein_bounded(a: &[char], b: &[char], max_dist: u32) -> u32 {
    let m = a.len();
    let n = b.len();
    if m.abs_diff(n) > max_dist as usize {
        return u32::MAX;
    }
    if m == 0 {
        return n as u32;
    }
    if n == 0 {
        return m as u32;
    }
    let mut prev: Vec<u32> = (0..=n as u32).collect();
    let mut curr = vec![0u32; n + 1];
    for (i, &ca) in a.iter().enumerate() {
        curr[0] = (i + 1) as u32;
        let mut row_min = curr[0];
        for (j, &cb) in b.iter().enumerate() {
            let cost = if ca == cb { 0 } else { 1 };
            let del = prev[j + 1] + 1;
            let ins = curr[j] + 1;
            let sub = prev[j] + cost;
            let v = del.min(ins).min(sub);
            curr[j + 1] = v;
            if v < row_min {
                row_min = v;
            }
        }
        if row_min > max_dist {
            return u32::MAX;
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
}

struct NormalizedEntry {
    norm: String,
    chars: Vec<char>,
    words: Vec<Vec<char>>,
}

impl NormalizedEntry {
    fn new(raw: &str) -> Self {
        let norm = normalizar_comando(raw);
        let chars: Vec<char> = norm.chars().collect();
        let words: Vec<Vec<char>> = norm
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(|w| w.chars().collect())
            .collect();
        Self { norm, chars, words }
    }

    #[inline]
    fn score(
        &self,
        q_norm: &str,
        q_chars: &[char],
        max_dist: u32,
        pat: &Pattern,
        matcher: &mut Matcher,
    ) -> Option<u32> {
        if self.norm.is_empty() {
            return None;
        }
        if self.norm == q_norm {
            return Some(0);
        }
        if self.norm.starts_with(q_norm) {
            return Some(1);
        }
        if self.norm.contains(q_norm) {
            return Some(2);
        }

        // 1. Subsecuencia estilo fzf con nucleo-matcher (ej. "nrt sh" -> "naruto shippuden")
        let mut buf = Vec::new();
        let hay = Utf32Str::new(&self.norm, &mut buf);
        if let Some(nscore) = pat.score(hay, matcher) {
            if nscore > 0 {
                // Convertir a escala ascendente (menor = mejor) entre 3..99
                return Some(3 + 500u32.saturating_sub(nscore.min(499)));
            }
        }

        // 2. Tolerancia a errores tipográficos (Levenshtein acotado)
        let mut best_dist = levenshtein_bounded(q_chars, &self.chars, max_dist);
        for w in &self.words {
            let d = levenshtein_bounded(q_chars, w, max_dist);
            if d < best_dist {
                best_dist = d;
            }
        }
        if best_dist <= max_dist {
            Some(600 + best_dist)
        } else {
            None
        }
    }
}

struct FuzzyStore {
    next_id: u32,
    indexes: HashMap<u32, Vec<NormalizedEntry>>,
}

static FUZZY_STORE: OnceLock<Mutex<FuzzyStore>> = OnceLock::new();

fn fuzzy_store() -> &'static Mutex<FuzzyStore> {
    FUZZY_STORE.get_or_init(|| {
        Mutex::new(FuzzyStore {
            next_id: 1,
            indexes: HashMap::new(),
        })
    })
}

pub fn fuzzy_index_create(candidatos: &[String]) -> u32 {
    let entries: Vec<NormalizedEntry> = candidatos.iter().map(|s| NormalizedEntry::new(s)).collect();
    let mut g = fuzzy_store().lock().unwrap();
    let id = g.next_id;
    g.next_id += 1;
    g.indexes.insert(id, entries);
    id
}

pub fn fuzzy_index_query(id: u32, query: &str, max_results: usize) -> Vec<(usize, u32)> {
    let q_norm = normalizar_comando(query);
    if q_norm.is_empty() || max_results == 0 {
        return Vec::new();
    }
    let q_chars: Vec<char> = q_norm.chars().collect();
    let q_len = q_chars.len();
    let max_dist = if q_len <= 4 { 1 } else if q_len <= 8 { 2 } else { (q_len / 3).min(4) } as u32;
    let pat = Pattern::parse(&q_norm, CaseMatching::Ignore, Normalization::Never);
    let mut matcher = Matcher::new(Config::DEFAULT);

    let g = fuzzy_store().lock().unwrap();
    let Some(entries) = g.indexes.get(&id) else {
        return Vec::new();
    };
    let mut matches: Vec<(usize, u32)> = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        if let Some(sc) = entry.score(&q_norm, &q_chars, max_dist, &pat, &mut matcher) {
            matches.push((idx, sc));
        }
    }
    matches.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    matches.truncate(max_results);
    matches
}

pub fn buscar_fuzzy(query: &str, candidatos: &[String], max_results: usize) -> Vec<(usize, u32)> {
    let q_norm = normalizar_comando(query);
    if q_norm.is_empty() || candidatos.is_empty() || max_results == 0 {
        return Vec::new();
    }
    let q_chars: Vec<char> = q_norm.chars().collect();
    let q_len = q_chars.len();
    let max_dist = if q_len <= 4 { 1 } else if q_len <= 8 { 2 } else { (q_len / 3).min(4) } as u32;
    let pat = Pattern::parse(&q_norm, CaseMatching::Ignore, Normalization::Never);
    let mut matcher = Matcher::new(Config::DEFAULT);

    let mut matches: Vec<(usize, u32)> = Vec::new();
    for (idx, cand) in candidatos.iter().enumerate() {
        let entry = NormalizedEntry::new(cand);
        if let Some(sc) = entry.score(&q_norm, &q_chars, max_dist, &pat, &mut matcher) {
            matches.push((idx, sc));
        }
    }

    matches.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    matches.truncate(max_results);
    matches
}
