const crypto = require('crypto');

class FlameCache {
  constructor({ maxItems = 1000, persist, events }) {
    this.maxItems = maxItems;
    this.items = new Map();
    this.persist = persist;
    this.events = events;
    this.operations = new Map();
    this.metrics = { hits: 0, misses: 0, writes: 0, deletes: 0, evictions: 0, requests: 0, latencyTotalMs: 0 };
  }

  static alive(item) { return !item.expiresAt || item.expiresAt > Date.now(); }
  _record(start) { this.metrics.requests++; this.metrics.latencyTotalMs += Date.now() - start; }
  async _serialize(key, action) { const previous = this.operations.get(key) || Promise.resolve(); const current = previous.catch(() => {}).then(action); this.operations.set(key, current); try { return await current; } finally { if (this.operations.get(key) === current) this.operations.delete(key); } }
  _expired(key, item) { if (item && !FlameCache.alive(item)) { this.items.delete(key); return true; } return false; }
  async get(key) {
    return this._serialize(key, async () => {
    const start = Date.now(); let item = this.items.get(key);
    if (this._expired(key, item)) item = null;
    if (item) this.metrics.hits++; else { this.metrics.misses++; if (this.persist) { item = await this.persist.get(key); if (item && !FlameCache.alive(item)) item = null; if (item) { this.items.set(key, item); this._evict(); } } }
    if (!item) { this._record(start); return null; }
    this.items.delete(key); item.lastAccessedAt = Date.now(); this.items.set(key, item); this._record(start);
    return { key, ...item }; });
  }
  async set(key, value, ttlSeconds) {
    return this._serialize(key, async () => {
    const start = Date.now(); const now = Date.now();
    const item = { value, createdAt: now, lastAccessedAt: now, expiresAt: ttlSeconds ? now + ttlSeconds * 1000 : null };
    await this.persist?.set(key, item); this.items.delete(key); this.items.set(key, item); this._evict(); this.events?.publish('invalidate', { key, operation: 'set' });
    this.metrics.writes++; this._record(start); return { key, ...item }; });
  }
  async delete(key) {
    return this._serialize(key, async () => {
    const start = Date.now(); const existing = this.items.get(key) || await this.persist?.get(key); const existed = Boolean(existing && FlameCache.alive(existing)); await this.persist?.delete(key); this.items.delete(key); this.events?.publish('invalidate', { key, operation: 'delete' });
    this.metrics.deletes++; this._record(start); return existed; });
  }
  async list(search = '') {
    for (const [key, item] of this.items) this._expired(key, item);
    const all = this.persist?.list ? await this.persist.list() : Object.fromEntries(this.items);
    return Object.entries(all).filter(([key, item]) => FlameCache.alive(item) && key.toLowerCase().includes(search.toLowerCase())).map(([key, item]) => ({ key, ...item }));
  }
  _evict() { while (this.items.size > this.maxItems) { this.items.delete(this.items.keys().next().value); this.metrics.evictions++; } }
  restore(items) { for (const [key, item] of Object.entries(items || {})) if (FlameCache.alive(item)) { this.items.set(key, item); this._evict(); } }
  snapshot() { return Object.fromEntries(this.items); }
  stats() { const m = this.metrics; return { ...m, entries: this.items.size, hitRate: m.hits + m.misses ? +(m.hits / (m.hits + m.misses) * 100).toFixed(1) : 0, avgLatencyMs: m.requests ? +(m.latencyTotalMs / m.requests).toFixed(2) : 0, memoryEstimateBytes: Buffer.byteLength(JSON.stringify(this.snapshot())), uptimeSeconds: Math.round(process.uptime()) }; }
}

class EventBus {
  constructor() { this.delayMs = 0; this.messages = []; }
  publish(type, payload) { const message = { id: crypto.randomUUID(), type, payload, sentAt: Date.now(), delayMs: this.delayMs }; setTimeout(() => { message.deliveredAt = Date.now(); }, this.delayMs); this.messages.unshift(message); this.messages = this.messages.slice(0, 50); return message; }
}

class Cluster {
  constructor(nodes = ['node-a', 'node-b', 'node-c']) { this.nodes = nodes.map(id => ({ id, status: 'healthy' })); }
  route(key) { const healthy = this.nodes.filter(n => n.status === 'healthy'); if (!healthy.length) return null; return healthy.map(n => ({ id: n.id, score: crypto.createHash('sha256').update(n.id + ':' + key).digest('hex') })).sort((a, b) => b.score.localeCompare(a.score))[0].id; }
  distribution(keys) { const counts = Object.fromEntries(this.nodes.map(n => [n.id, 0])); keys.forEach(k => { const node = this.route(k); if (node) counts[node]++; }); return counts; }
  setStatus(id, status) { const node = this.nodes.find(n => n.id === id); if (!node) return null; node.status = status; return node; }
}
module.exports = { FlameCache, EventBus, Cluster };
