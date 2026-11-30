const base = process.env.BASE_URL || 'http://localhost:3000';
(async () => { for (let i = 0; i < 100; i++) await fetch(`${base}/api/keys/demo:${i}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: { index: i, category: i % 2 ? 'warm' : 'hot' }, ttlSeconds: 3600 }) }); console.log('Seeded 100 keys'); })().catch(console.error);
