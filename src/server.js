const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { FlameCache, EventBus, Cluster } = require('./cache');
const { FileStore, DynamoStore } = require('./persistence');

const app = express();
const port = Number(process.env.PORT || 3000);
const events = new EventBus(); const cluster = new Cluster();
const store = process.env.DYNAMODB_TABLE ? new DynamoStore(process.env.DYNAMODB_TABLE) : new FileStore(process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'flame-cache.json'));
const cache = new FlameCache({ maxItems: Number(process.env.CACHE_MAX_ITEMS || 1000), persist: store, events });
const visits = new Map();
function limiter(req, res, next) { const key = req.ip; const now = Date.now(); const bucket = visits.get(key) || { count: 0, reset: now + 60000 }; if (now > bucket.reset) { bucket.count = 0; bucket.reset = now + 60000; } bucket.count++; visits.set(key, bucket); if (bucket.count > Number(process.env.RATE_LIMIT_PER_MINUTE || 120)) return res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' }); next(); }

app.use(helmet({ contentSecurityPolicy: false })); app.use(cors()); app.use(express.json({ limit: '256kb' })); app.use(morgan('tiny')); app.use('/api', limiter);
app.get('/health', (_, res) => res.json({ status: 'ok', persistence: process.env.DYNAMODB_TABLE ? 'dynamodb' : 'file', time: new Date().toISOString() }));
app.get('/api/keys', async (req, res, next) => { try { if (req.query.search !== undefined && typeof req.query.search !== 'string') return res.status(400).json({ error: 'search must be a string' }); res.json(await cache.list(req.query.search || '')); } catch (e) { next(e); } });
app.get('/api/keys/:key', async (req, res, next) => { try { const item = await cache.get(req.params.key); if (!item) return res.status(404).json({ error: 'Key not found or expired' }); res.json(item); } catch (e) { next(e); } });
app.put('/api/keys/:key', async (req, res, next) => { try { if (!Object.hasOwn(req.body, 'value')) return res.status(400).json({ error: 'A value is required' }); const ttl = Number(req.body.ttlSeconds || 0); if (!Number.isFinite(ttl) || ttl < 0 || ttl > 86400) return res.status(400).json({ error: 'ttlSeconds must be 0–86400' }); const saved = await cache.set(req.params.key, req.body.value, ttl); res.status(201).json({ ...saved, node: cluster.route(req.params.key) }); } catch (e) { next(e); } });
app.delete('/api/keys/:key', async (req, res, next) => { try { const deleted = await cache.delete(req.params.key); res.status(deleted ? 200 : 404).json({ deleted, key: req.params.key }); } catch (e) { next(e); } });
app.get('/api/metrics', (_, res) => res.json({ ...cache.stats(), nodeDistribution: cluster.distribution([...cache.items.keys()]), nodes: cluster.nodes, messageDelayMs: events.delayMs, recentMessages: events.messages }));
app.get('/api/cluster', (_, res) => res.json({ nodes: cluster.nodes, distribution: cluster.distribution([...cache.items.keys()]) }));
app.post('/api/cluster/nodes/:id/:action', (req, res) => { const status = req.params.action === 'fail' ? 'failed' : req.params.action === 'recover' ? 'healthy' : null; if (!status) return res.status(400).json({ error: 'Action must be fail or recover' }); const node = cluster.setStatus(req.params.id, status); if (!node) return res.status(404).json({ error: 'Node not found' }); res.json({ node, distribution: cluster.distribution([...cache.items.keys()]) }); });
app.post('/api/cluster/rebalance', (_, res) => res.json({ message: 'Routing ring recalculated', distribution: cluster.distribution([...cache.items.keys()]) }));
app.post('/api/settings/message-delay', (req, res) => { const delay = Number(req.body.delayMs); if (!Number.isFinite(delay) || delay < 0 || delay > 10000) return res.status(400).json({ error: 'delayMs must be 0–10000' }); events.delayMs = delay; res.json({ delayMs: delay }); });
app.use(express.static(path.join(__dirname, '..', 'public'))); app.get('*', (_, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.use((err, _, res, __) => { if (err.status === 400 || err.status === 413) return res.status(err.status).json({ error: err.status === 413 ? 'Request body too large' : 'Invalid request body' }); console.error(err); res.status(500).json({ error: 'Internal server error', detail: process.env.NODE_ENV === 'development' ? err.message : undefined }); });

if (require.main === module) store.init().then(items => cache.restore(items)).then(() => app.listen(port, () => console.log(`Flame Cache running at http://localhost:${port}`))).catch(err => { console.error('Startup failed', err); process.exit(1); });
module.exports = { app, cache };
