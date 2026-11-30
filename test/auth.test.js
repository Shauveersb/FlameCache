const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('registration, login and API access', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flame-auth-'));
  process.env.ACCOUNTS_FILE = path.join(dir, 'accounts.json');
  const { app } = require('../src/server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(base + '/api/metrics')).status, 401);
    const created = await post('/api/auth/register', { username: 'alice', password: 'test-password' });
    assert.equal(created.status, 201);
    const cookie = created.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/metrics', { headers: { cookie } })).status, 200);
    assert.equal((await post('/api/auth/register', { username: 'alice', password: 'test-password' })).status, 409);
    assert.equal((await post('/api/auth/login', { username: 'alice', password: 'incorrect' })).status, 401);
    assert.equal((await post('/api/auth/login', { username: 'alice', password: 'test-password' })).status, 200);
    const saved = await fs.readFile(process.env.ACCOUNTS_FILE, 'utf8');
    assert.equal(saved.includes('test-password'), false);
    await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie } });
    assert.equal((await fetch(base + '/api/metrics', { headers: { cookie } })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
