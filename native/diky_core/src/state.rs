#![allow(dead_code)]

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

const MS_MIN: u64 = 60_000;
const MS_HORA: u64 = 3_600_000;

// ============================================================================
// 1. RATE LIMITER (Off-heap sliding windows + bounded LRU eviction)
// ============================================================================

struct RateLimiterInstance {
    max_entries: usize,
    ttl_ms: u64,
    // key -> (timestamps ascending, last_touch_ms)
    windows: HashMap<String, (VecDeque<u64>, u64)>,
    order: VecDeque<(String, u64)>,
}

impl RateLimiterInstance {
    fn new(max_entries: usize, ttl_ms: u64) -> Self {
        Self {
            max_entries: max_entries.max(16),
            ttl_ms,
            windows: HashMap::with_capacity(256),
            order: VecDeque::with_capacity(256),
        }
    }

    fn evict_if_needed(&mut self, now: u64) {
        if self.ttl_ms > 0 && self.windows.len() >= self.max_entries {
            let cutoff = now.saturating_sub(self.ttl_ms);
            self.windows.retain(|_, (_, last)| *last >= cutoff);
        }
        while self.windows.len() >= self.max_entries {
            if let Some((oldest_key, ts)) = self.order.pop_front() {
                if let Some((_, last)) = self.windows.get(&oldest_key) {
                    if *last == ts {
                        self.windows.remove(&oldest_key);
                    }
                }
            } else {
                break;
            }
        }
    }

    fn prune_window(dq: &mut VecDeque<u64>, cutoff: u64) {
        while let Some(&front) = dq.front() {
            if front <= cutoff {
                dq.pop_front();
            } else {
                break;
            }
        }
    }

    fn check(&mut self, key: &str, max_req: u32, window_ms: u64, now: u64) -> (bool, u32, u64, u32) {
        let cutoff = now.saturating_sub(window_ms);
        if !self.windows.contains_key(key) {
            self.evict_if_needed(now);
            let mut dq = VecDeque::with_capacity(8);
            dq.push_back(now);
            self.windows.insert(key.to_string(), (dq, now));
            self.order.push_back((key.to_string(), now));
            return (true, max_req.saturating_sub(1), now + window_ms, 0);
        }

        let (dq, last) = self.windows.get_mut(key).unwrap();
        if self.ttl_ms > 0 && now.saturating_sub(*last) > self.ttl_ms {
            dq.clear();
        }
        Self::prune_window(dq, cutoff);
        let count = dq.len() as u32;
        if count >= max_req {
            let oldest = *dq.front().unwrap_or(&now);
            let reset_time = oldest + window_ms;
            let retry_after = ((reset_time.saturating_sub(now)) + 999) / 1000;
            *last = now;
            return (false, 0, reset_time, retry_after as u32);
        }
        dq.push_back(now);
        *last = now;
        (true, max_req - (count + 1), now + window_ms, 0)
    }

    fn increment(&mut self, key: &str, window_ms: u64, now: u64) {
        let cutoff = now.saturating_sub(window_ms);
        if !self.windows.contains_key(key) {
            self.evict_if_needed(now);
            let mut dq = VecDeque::with_capacity(8);
            dq.push_back(now);
            self.windows.insert(key.to_string(), (dq, now));
            self.order.push_back((key.to_string(), now));
            return;
        }
        let (dq, last) = self.windows.get_mut(key).unwrap();
        Self::prune_window(dq, cutoff);
        dq.push_back(now);
        *last = now;
    }

    fn status(&mut self, key: &str, max_req: u32, window_ms: u64, now: u64) -> (u32, u32, u32, u64) {
        let cutoff = now.saturating_sub(window_ms);
        if let Some((dq, last)) = self.windows.get_mut(key) {
            if self.ttl_ms > 0 && now.saturating_sub(*last) > self.ttl_ms {
                dq.clear();
                return (max_req, max_req, 0, now + window_ms);
            }
            Self::prune_window(dq, cutoff);
            let used = dq.len() as u32;
            let reset_time = dq.front().map(|&o| o + window_ms).unwrap_or(now + window_ms);
            return (max_req, max_req.saturating_sub(used), used, reset_time);
        }
        (max_req, max_req, 0, now + window_ms)
    }
}

struct RlRegistry {
    next_id: u32,
    map: HashMap<u32, RateLimiterInstance>,
}

static RL_STORE: OnceLock<Mutex<RlRegistry>> = OnceLock::new();

fn rl_store() -> &'static Mutex<RlRegistry> {
    RL_STORE.get_or_init(|| {
        Mutex::new(RlRegistry {
            next_id: 1,
            map: HashMap::new(),
        })
    })
}

pub fn rl_create(max_entries: usize, ttl_ms: u64) -> u32 {
    let mut g = rl_store().lock().unwrap();
    let id = g.next_id;
    g.next_id += 1;
    g.map.insert(id, RateLimiterInstance::new(max_entries, ttl_ms));
    id
}

pub fn rl_check(id: u32, key: &str, max_req: u32, window_ms: u64, now: u64) -> (bool, u32, u64, u32) {
    let mut g = rl_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        inst.check(key, max_req, window_ms, now)
    } else {
        (true, max_req, now + window_ms, 0)
    }
}

pub fn rl_increment(id: u32, key: &str, window_ms: u64, now: u64) {
    let mut g = rl_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        inst.increment(key, window_ms, now);
    }
}

pub fn rl_status(id: u32, key: &str, max_req: u32, window_ms: u64, now: u64) -> (u32, u32, u32, u64) {
    let mut g = rl_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        inst.status(key, max_req, window_ms, now)
    } else {
        (max_req, max_req, 0, now + window_ms)
    }
}

pub fn rl_size(id: u32) -> usize {
    let g = rl_store().lock().unwrap();
    g.map.get(&id).map(|i| i.windows.len()).unwrap_or(0)
}

// ============================================================================
// 2. ANTI-BAN RING BUFFER (O(1) VecDeque off-heap)
// ============================================================================

struct AntiBanInstance {
    envios: VecDeque<u64>,
    despedidas: HashMap<String, u64>,
}

impl AntiBanInstance {
    fn new() -> Self {
        Self {
            envios: VecDeque::with_capacity(512),
            despedidas: HashMap::new(),
        }
    }

    fn podar(&mut self, now: u64) {
        let limite = now.saturating_sub(MS_HORA);
        while let Some(&front) = self.envios.front() {
            if front <= limite {
                self.envios.pop_front();
            } else {
                break;
            }
        }
    }

    fn contar_minuto(&self, now: u64) -> usize {
        let limite = now.saturating_sub(MS_MIN);
        let mut count = 0usize;
        for &ts in self.envios.iter().rev() {
            if ts > limite {
                count += 1;
            } else {
                break;
            }
        }
        count
    }
}

struct AbRegistry {
    next_id: u32,
    map: HashMap<u32, AntiBanInstance>,
}

static AB_STORE: OnceLock<Mutex<AbRegistry>> = OnceLock::new();

fn ab_store() -> &'static Mutex<AbRegistry> {
    AB_STORE.get_or_init(|| {
        Mutex::new(AbRegistry {
            next_id: 1,
            map: HashMap::new(),
        })
    })
}

pub fn ab_create() -> u32 {
    let mut g = ab_store().lock().unwrap();
    let id = g.next_id;
    g.next_id += 1;
    g.map.insert(id, AntiBanInstance::new());
    id
}

pub fn ab_record(id: u32, now: u64) {
    let mut g = ab_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        inst.podar(now);
        inst.envios.push_back(now);
    }
}

pub fn ab_counts(id: u32, now: u64, max_por_min: usize) -> (usize, usize, u64, u64) {
    let mut g = ab_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        inst.podar(now);
        let en_hora = inst.envios.len();
        let en_min = inst.contar_minuto(now);
        let oldest_hora = inst.envios.front().copied().unwrap_or(0);
        let oldest_min = if max_por_min > 0 && en_hora >= max_por_min {
            inst.envios.get(en_hora - max_por_min).copied().unwrap_or(0)
        } else {
            0
        };
        (en_min, en_hora, oldest_min, oldest_hora)
    } else {
        (0, 0, 0, 0)
    }
}

pub fn ab_suppress(id: u32, group_id: &str, until_ts: u64) {
    let mut g = ab_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        let entry = inst.despedidas.entry(group_id.to_string()).or_insert(0);
        if until_ts > *entry {
            *entry = until_ts;
        }
    }
}

pub fn ab_is_suppressed(id: u32, group_id: &str, now: u64) -> bool {
    let mut g = ab_store().lock().unwrap();
    if let Some(inst) = g.map.get_mut(&id) {
        if let Some(&until) = inst.despedidas.get(group_id) {
            if until > now {
                return true;
            }
            inst.despedidas.remove(group_id);
        }
    }
    false
}

// ============================================================================
// 3. STICKER CACHE STORE (Off-heap LRU, eliminates V8 string heap bloat)
// ============================================================================

struct StickerEntry {
    json: String,
    ultimo: u64,
}

struct StickerCacheState {
    max_entries: usize,
    entries: HashMap<String, StickerEntry>,
    lru_order: VecDeque<String>,
    total_bytes: usize,
}

impl StickerCacheState {
    fn new(max_entries: usize) -> Self {
        Self {
            max_entries,
            entries: HashMap::with_capacity(max_entries),
            lru_order: VecDeque::with_capacity(max_entries),
            total_bytes: 0,
        }
    }

    fn touch_order(&mut self, key: &str) {
        if let Some(pos) = self.lru_order.iter().position(|k| k == key) {
            self.lru_order.remove(pos);
        }
        self.lru_order.push_back(key.to_string());
    }

    fn set(&mut self, key: &str, json: String, now: u64) {
        if let Some(old) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(key.len() + old.json.len());
        }
        self.total_bytes += key.len() + json.len();
        self.entries.insert(key.to_string(), StickerEntry { json, ultimo: now });
        self.touch_order(key);
        while self.entries.len() > self.max_entries {
            if let Some(oldest) = self.lru_order.pop_front() {
                if let Some(rem) = self.entries.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(oldest.len() + rem.json.len());
                }
            } else {
                break;
            }
        }
    }

    fn get(&mut self, key: &str, now: u64) -> Option<String> {
        let json = self.entries.get_mut(key).map(|e| {
            e.ultimo = now;
            e.json.clone()
        })?;
        self.touch_order(key);
        Some(json)
    }

    fn delete(&mut self, key: &str) -> bool {
        if let Some(rem) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(key.len() + rem.json.len());
            if let Some(pos) = self.lru_order.iter().position(|k| k == key) {
                self.lru_order.remove(pos);
            }
            true
        } else {
            false
        }
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.lru_order.clear();
        self.total_bytes = 0;
    }
}

static SC_STORE: OnceLock<Mutex<StickerCacheState>> = OnceLock::new();

fn sc_store() -> &'static Mutex<StickerCacheState> {
    SC_STORE.get_or_init(|| Mutex::new(StickerCacheState::new(500)))
}

pub fn sc_get(key: &str, now: u64) -> Option<String> {
    sc_store().lock().unwrap().get(key, now)
}

pub fn sc_set(key: &str, json: String, now: u64, max_entries: usize) {
    let mut g = sc_store().lock().unwrap();
    if max_entries > 0 {
        g.max_entries = max_entries;
    }
    g.set(key, json, now);
}

pub fn sc_delete(key: &str) -> bool {
    sc_store().lock().unwrap().delete(key)
}

pub fn sc_clear() {
    sc_store().lock().unwrap().clear();
}

pub fn sc_stats() -> (usize, usize, usize) {
    let g = sc_store().lock().unwrap();
    (g.entries.len(), g.max_entries, g.total_bytes)
}

pub fn sc_url_vigente(url: &str, now_ms: u64) -> bool {
    if url.is_empty() {
        return true;
    }
    let bytes = url.as_bytes();
    for i in 0..bytes.len() {
        if (bytes[i] == b'?' || bytes[i] == b'&') && i + 4 <= bytes.len() && &bytes[i + 1..i + 4] == b"oe=" {
            let start = i + 4;
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_hexdigit() {
                end += 1;
            }
            if end > start {
                if let Ok(hex_str) = std::str::from_utf8(&bytes[start..end]) {
                    if let Ok(expira_sec) = u64::from_str_radix(hex_str, 16) {
                        return expira_sec.saturating_mul(1000) > now_ms.saturating_add(60_000);
                    }
                }
            }
            return true;
        }
    }
    true
}

// ============================================================================
// 4. LATENCY TRACKER (Ring buffer off-heap)
// ============================================================================

struct LatencyRing {
    cap: usize,
    samples: VecDeque<(String, u64)>,
}

static LAT_STORE: OnceLock<Mutex<LatencyRing>> = OnceLock::new();

fn lat_store() -> &'static Mutex<LatencyRing> {
    LAT_STORE.get_or_init(|| {
        Mutex::new(LatencyRing {
            cap: 200,
            samples: VecDeque::with_capacity(200),
        })
    })
}

pub fn lat_record(cmd: &str, ms: u64) {
    let mut g = lat_store().lock().unwrap();
    if g.samples.len() >= g.cap {
        g.samples.pop_front();
    }
    g.samples.push_back((cmd.to_string(), ms));
}

pub fn lat_summary() -> Option<(usize, u64, u64, u64, Vec<(String, u32, u64)>)> {
    let g = lat_store().lock().unwrap();
    if g.samples.is_empty() {
        return None;
    }
    let n = g.samples.len();
    let mut vals: Vec<u64> = g.samples.iter().map(|(_, ms)| *ms).collect();
    vals.sort_unstable();
    let p50 = vals[(n / 2).min(n - 1)];
    let p95 = vals[((n * 95) / 100).min(n - 1)];
    let max = vals[n - 1];

    let mut by_cmd: HashMap<&str, (u32, u64)> = HashMap::new();
    for (c, ms) in &g.samples {
        let e = by_cmd.entry(c.as_str()).or_insert((0, 0));
        e.0 += 1;
        e.1 += *ms;
    }
    let mut top: Vec<(String, u32, u64)> = by_cmd
        .into_iter()
        .map(|(c, (cnt, tot))| (c.to_string(), cnt, (tot + (cnt as u64 / 2)) / (cnt as u64)))
        .collect();
    top.sort_by(|a, b| b.2.cmp(&a.2));
    top.truncate(5);
    Some((n, p50, p95, max, top))
}

// ============================================================================
// 5. SMART SPAM / FLOOD DETECTOR (Bounded off-heap trigram Jaccard, < 150 KB)
// ============================================================================

const SPAM_MAX_KEYS: usize = 300;
const SPAM_WINDOW_MS: u64 = 25_000;
const SPAM_MAX_MSGS: usize = 6;

fn normalize_spam_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len().min(160));
    let mut prev_space = true;
    for ch in s.chars().take(200) {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out.trim().to_string()
}

fn trigrams(s: &str) -> Vec<u32> {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() < 3 {
        let mut h = 0u32;
        for c in chars {
            h = h.wrapping_mul(31).wrapping_add(c as u32);
        }
        return vec![h];
    }
    let mut out = Vec::with_capacity(chars.len() - 2);
    for w in chars.windows(3) {
        let code = ((w[0] as u32 & 0x3FF) << 20)
            | ((w[1] as u32 & 0x3FF) << 10)
            | (w[2] as u32 & 0x3FF);
        out.push(code);
    }
    out.sort_unstable();
    out.dedup();
    out
}

fn trigram_jaccard_pct(a: &[u32], b: &[u32]) -> u32 {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    let (mut i, mut j, mut inter) = (0usize, 0usize, 0usize);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            inter += 1;
            i += 1;
            j += 1;
        } else if a[i] < b[j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    let union = a.len() + b.len() - inter;
    if union == 0 {
        0
    } else {
        ((inter * 100) / union) as u32
    }
}

struct SpamTracker {
    entries: HashMap<String, (u64, VecDeque<(u64, Vec<u32>)>)>,
    order: VecDeque<String>,
}

static SPAM_STORE: OnceLock<Mutex<SpamTracker>> = OnceLock::new();

pub fn spam_check(key: &str, text: &str, now_ms: u64) -> (bool, u32, u32) {
    let norm = normalize_spam_text(text);
    if norm.len() < 3 {
        return (false, 0, 1);
    }
    let tris = trigrams(&norm);
    let cutoff = now_ms.saturating_sub(SPAM_WINDOW_MS);

    let store = SPAM_STORE.get_or_init(|| {
        Mutex::new(SpamTracker {
            entries: HashMap::with_capacity(128),
            order: VecDeque::with_capacity(SPAM_MAX_KEYS),
        })
    });
    let mut g = store.lock().unwrap();
    if !g.entries.contains_key(key) {
        if g.entries.len() >= SPAM_MAX_KEYS {
            if let Some(old) = g.order.pop_front() {
                g.entries.remove(&old);
            }
        }
        g.order.push_back(key.to_string());
    }

    let entry = g
        .entries
        .entry(key.to_string())
        .or_insert_with(|| (now_ms, VecDeque::with_capacity(SPAM_MAX_MSGS)));
    entry.0 = now_ms;
    while let Some(&(ts, _)) = entry.1.front() {
        if ts < cutoff {
            entry.1.pop_front();
        } else {
            break;
        }
    }

    let mut max_sim = 0u32;
    let mut similar_count = 1u32;
    for (_, prev_tris) in &entry.1 {
        let sim = trigram_jaccard_pct(&tris, prev_tris);
        if sim > max_sim {
            max_sim = sim;
        }
        if sim >= 70 {
            similar_count += 1;
        }
    }

    if entry.1.len() >= SPAM_MAX_MSGS {
        entry.1.pop_front();
    }
    entry.1.push_back((now_ms, tris));

    let is_spam = similar_count >= 3 && max_sim >= 70;
    (is_spam, max_sim, similar_count)
}
