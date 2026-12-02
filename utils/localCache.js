/**
 * 💾 CACHÉ LOCAL EMBEBIDO EN DISCO (RAM acotada < 4 MB)
 * Persiste lecturas frecuentes (perfiles, rankings) para responder en <1 ms
 * y reducir viajes repetidos a Turso.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'local_cache.json');
const MAX_ENTRIES = 400;
const MAX_BYTES = 4 * 1024 * 1024;
const FLUSH_DEBOUNCE_MS = 15000;

class LocalDiskCache {
    constructor(filePath = CACHE_FILE) {
        this.filePath = filePath;
        this.map = new Map();
        this.approxBytes = 0;
        this.dirty = false;
        this.hits = 0;
        this.misses = 0;
        this._flushTimer = null;
        this._load();
    }

    _estimateSize(key, val) {
        try {
            return String(key).length * 2 + Buffer.byteLength(JSON.stringify(val), 'utf8');
        } catch (_) {
            return 256;
        }
    }

    _load() {
        try {
            if (!fs.existsSync(this.filePath)) return;
            const raw = fs.readFileSync(this.filePath, 'utf8');
            if (!raw || raw.length > MAX_BYTES * 2) return;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;
            const now = Date.now();
            for (const item of parsed) {
                if (!item || typeof item.k !== 'string') continue;
                if (item.exp && item.exp <= now) continue;
                const sz = Number(item.sz) || this._estimateSize(item.k, item.v);
                if (this.map.size >= MAX_ENTRIES || this.approxBytes + sz > MAX_BYTES) break;
                this.map.set(item.k, { v: item.v, exp: item.exp || 0, sz });
                this.approxBytes += sz;
            }
        } catch (_) {
            this.map.clear();
            this.approxBytes = 0;
        }
    }

    _scheduleFlush() {
        this.dirty = true;
        if (this._flushTimer) return;
        this._flushTimer = setTimeout(() => {
            this._flushTimer = null;
            this.flush();
        }, FLUSH_DEBOUNCE_MS);
        if (typeof this._flushTimer.unref === 'function') {
            this._flushTimer.unref();
        }
    }

    _evictOne() {
        const oldestKey = this.map.keys().next().value;
        if (oldestKey === undefined) return false;
        const old = this.map.get(oldestKey);
        this.approxBytes = Math.max(0, this.approxBytes - (old?.sz || 0));
        this.map.delete(oldestKey);
        return true;
    }

    get(key) {
        const k = String(key || '');
        const entry = this.map.get(k);
        if (!entry) {
            this.misses++;
            return undefined;
        }
        if (entry.exp && entry.exp <= Date.now()) {
            this.approxBytes = Math.max(0, this.approxBytes - entry.sz);
            this.map.delete(k);
            this.misses++;
            return undefined;
        }
        // Refrescar LRU
        this.map.delete(k);
        this.map.set(k, entry);
        this.hits++;
        return entry.v;
    }

    set(key, value, ttlMs = 180000) {
        if (value === undefined) return false;
        const k = String(key || '');
        if (!k) return false;
        const sz = this._estimateSize(k, value);
        if (sz > 512 * 1024) return false; // nunca guardar blobs enormes en RAM

        if (this.map.has(k)) {
            const prev = this.map.get(k);
            this.approxBytes = Math.max(0, this.approxBytes - (prev?.sz || 0));
            this.map.delete(k);
        }
        while (this.map.size >= MAX_ENTRIES || (this.approxBytes + sz > MAX_BYTES && this.map.size > 0)) {
            if (!this._evictOne()) break;
        }
        const exp = ttlMs > 0 ? Date.now() + ttlMs : 0;
        this.map.set(k, { v: value, exp, sz });
        this.approxBytes += sz;
        this._scheduleFlush();
        return true;
    }

    del(key) {
        const k = String(key || '');
        const prev = this.map.get(k);
        if (!prev) return false;
        this.approxBytes = Math.max(0, this.approxBytes - prev.sz);
        this.map.delete(k);
        this._scheduleFlush();
        return true;
    }

    delPrefix(prefix) {
        const p = String(prefix || '');
        let removed = 0;
        for (const [k, entry] of [...this.map.entries()]) {
            if (k.startsWith(p)) {
                this.approxBytes = Math.max(0, this.approxBytes - entry.sz);
                this.map.delete(k);
                removed++;
            }
        }
        if (removed > 0) this._scheduleFlush();
        return removed;
    }

    flush() {
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        if (!this.dirty) return true;
        try {
            const dir = path.dirname(this.filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const now = Date.now();
            const arr = [];
            for (const [k, e] of this.map.entries()) {
                if (e.exp && e.exp <= now) continue;
                arr.push({ k, v: e.v, exp: e.exp, sz: e.sz });
            }
            const tmp = `${this.filePath}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(arr));
            fs.renameSync(tmp, this.filePath);
            this.dirty = false;
            return true;
        } catch (_) {
            return false;
        }
    }

    stats() {
        return {
            entries: this.map.size,
            maxEntries: MAX_ENTRIES,
            kb: +(this.approxBytes / 1024).toFixed(1),
            maxKb: Math.round(MAX_BYTES / 1024),
            hits: this.hits,
            misses: this.misses
        };
    }
}

const localCache = new LocalDiskCache();
module.exports = { localCache, LocalDiskCache };
