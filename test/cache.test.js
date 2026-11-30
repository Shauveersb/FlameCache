const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FlameCache, Cluster } = require('../src/cache');
const { FileStore } = require('../src/persistence');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('persistent writes survive restart and expiration', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flame-test-'));
  try {
    const file = path.join(dir, 'cache.json'); const store = new FileStore(file); await store.init();
    const cache = new FlameCache({ persist: store });
    await Promise.all(Array.from({ length: 20 }, (_, i) => cache.set('key' + i, i, 0)));
    await cache.set('expired', 'value', 0.001); await new Promise(resolve => setTimeout(resolve, 10));
    const restoredStore = new FileStore(file); const data = await restoredStore.init();
    assert.equal(Object.keys(data).length, 21);
    const restored = new FlameCache({ persist: restoredStore }); restored.restore(data);
    assert.equal((await restored.get('key19')).value, 19);
    assert.equal(await restored.get('expired'), null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('failing a node only moves keys assigned to it', () => {
  const cluster = new Cluster(); const keys = Array.from({ length: 100 }, (_, i) => 'key' + i);
  const before = keys.map(k => cluster.route(k)); cluster.setStatus('node-b', 'failed');
  keys.forEach((key, i) => { if (before[i] !== 'node-b') assert.equal(cluster.route(key), before[i]); });
});

test('search includes evicted persisted values and excludes expired values', async () => {
  const data = new Map(); const store = { set: async (k,v) => data.set(k,v), get: async k => data.get(k), delete: async k => data.delete(k), list: async () => Object.fromEntries(data) };
  const cache = new FlameCache({ maxItems: 1, persist: store });
  await cache.set('first', 1, 0); await cache.set('second', 2, 0);
  assert.deepEqual((await cache.list('first')).map(x => x.key), ['first']);
  await cache.set('short', 3, 0.001); await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await cache.get('short'), null);
  await cache.set('short', 4, 0);
  assert.equal((await cache.get('short')).value, 4);
});

test('file store handles special keys and recovers after a failed write', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flame-test-'));
  try {
    const store = new FileStore(path.join(dir, 'cache.json')); await store.init();
    const flush = store.flush.bind(store); store.flush = async () => { throw new Error('disk failure'); };
    await assert.rejects(store.set('failed', 1), /disk failure/);
    assert.equal(await store.get('failed'), null);
    store.flush = flush; await store.set('__proto__', { value: 42 });
    assert.deepEqual(await store.get('__proto__'), { value: 42 });
    const reopened = new FileStore(store.file); await reopened.init();
    assert.deepEqual(await reopened.get('__proto__'), { value: 42 });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('reads wait for writes on the same key and cache misses are counted correctly', async () => {
  const data = new Map(); const store = { set: async (k,v) => { await new Promise(r => setTimeout(r, 10)); data.set(k,v); }, get: async k => data.get(k), delete: async k => data.delete(k), list: async () => Object.fromEntries(data) };
  const cache = new FlameCache({ maxItems: 1, persist: store });
  const write = cache.set('a', 1, 0); const read = cache.get('a');
  await write; assert.equal((await read).value, 1);
  await cache.set('b', 2, 0); assert.equal((await cache.get('a')).value, 1);
  assert.equal(cache.metrics.hits, 1); assert.equal(cache.metrics.misses, 1);
});
