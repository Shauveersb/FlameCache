const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const crypto = require('crypto');
const { FlameCache, EventBus, Cluster } = require('./cache');
const { FileStore, DynamoStore } = require('./persistence');

const app = express();
const port = Number(process.env.PORT || 3000);
const events = new EventBus(); const cluster = new Cluster();
const store = process.env.DYNAMODB_TABLE ? new DynamoStore(process.env.DYNAMODB_TABLE) : new FileStore(process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'flame-cache.json'));
const cache = new FlameCache({ maxItems: Number(process.env.CACHE_MAX_ITEMS || 1000), persist: store, events });
const visits = new Map();
const accounts = new FileStore(process.env.ACCOUNTS_FILE || path.join(__dirname, '..', 'data', 'accounts.json'));
const accountsReady = accounts.init();
const sessions = new Map();
const passwordHash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
function sessionUser(req) { const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('flame_session='))?.slice(14); const session = sessions.get(token); if (!session || session.expires < Date.now()) { if (token) sessions.delete(token); return null; } return session.username; }
function setSession(res, username) { const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, { username, expires: Date.now() + 86400000 }); res.setHeader('Set-Cookie', `flame_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`); }
function limiter(req, res, next) { const key = req.ip; const now = Date.now(); const bucket = visits.get(key) || { count: 0, reset: now + 60000 }; if (now > bucket.reset) { bucket.count = 0; bucket.reset = now + 60000; } bucket.count++; visits.set(key, bucket); if (bucket.count > Number(process.env.RATE_LIMIT_PER_MINUTE || 120)) return res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' }); next(); }

app.use(helmet({ contentSecurityPolicy: false })); app.use(cors()); app.use(express.json({ limit: '256kb' })); app.use(morgan('tiny')); app.use('/api', limiter);
app.get('/health', (_, res) => res.json({ status: 'ok', persistence: process.env.DYNAMODB_TABLE ? 'dynamodb' : 'file', time: new Date().toISOString() }));
app.post('/api/auth/register', async (req, res, next) => { try { await accountsReady; const username = String(req.body.username || '').trim().toLowerCase(); const password = String(req.body.password || ''); if (!/^[a-z0-9_.-]{3,32}$/.test(username) || password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Use a 3–32 character username and a password of at least 8 characters.' }); let created = false; await accounts.mutate(data => { if (Object.hasOwn(data, username)) return; const salt = crypto.randomBytes(16).toString('hex'); data[username] = { salt, hash: passwordHash(password, salt) }; created = true; }); if (!created) return res.status(409).json({ error: 'That username is already taken.' }); setSession(res, username); res.status(201).json({ username }); } catch (e) { next(e); } });
app.post('/api/auth/login', async (req, res, next) => { try { await accountsReady; const username = String(req.body.username || '').trim().toLowerCase(); const password = String(req.body.password || ''); const account = await accounts.get(username); if (!account || password.length > 128 || !crypto.timingSafeEqual(Buffer.from(account.hash, 'hex'), Buffer.from(passwordHash(password, account.salt), 'hex'))) return res.status(401).json({ error: 'Incorrect username or password.' }); setSession(res, username); res.json({ username }); } catch (e) { next(e); } });
app.get('/api/auth/session', (req, res) => { const username = sessionUser(req); if (!username) return res.status(401).json({ error: 'Sign in required.' }); res.json({ username }); });
app.post('/api/auth/logout', (req, res) => { const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('flame_session='))?.slice(14); if (token) sessions.delete(token); res.setHeader('Set-Cookie', 'flame_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.use('/api', (req, res, next) => sessionUser(req) ? next() : res.status(401).json({ error: 'Sign in required.' }));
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
