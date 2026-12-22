import test from 'node:test';
import assert from 'node:assert/strict';
import { readJson, errorResponse, json } from '../lib/app.mjs';
import { HttpError } from '../lib/orders.mjs';
import { CONFIG } from './helpers.mjs';

const req = (over = {}) => new Request('http://localhost:8888/api/checkout', { method: 'POST', headers: { 'content-type': 'application/json', origin: CONFIG.siteUrl, ...over.headers }, body: over.body ?? '{"a":1}', ...(over.method ? { method: over.method } : {}) });
const status = async (p) => { try { await p; return 200; } catch (e) { return e.status; } };

test('http: same-origin JSON accepted', async () => { assert.deepEqual(await readJson(req(), CONFIG), { a: 1 }); });
test('threat CSRF: cross-origin, wrong content-type, wrong method, oversized, bad JSON are rejected', async () => {
  assert.equal(await status(readJson(req({ headers: { origin: 'https://evil.example' } }), CONFIG)), 403);
  assert.equal(await status(readJson(req({ headers: { 'content-type': 'text/plain' } }), CONFIG)), 415);
  assert.equal(await status(readJson(req({ headers: { 'content-type': 'application/x-www-form-urlencoded' } }), CONFIG)), 415);
  assert.equal(await status(readJson(new Request('http://localhost:8888/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' }), CONFIG)), 405);
  assert.equal(await status(readJson(req({ body: JSON.stringify({ x: 'y'.repeat(9000) }) }), CONFIG)), 413);
  assert.equal(await status(readJson(req({ body: '{nope' }), CONFIG)), 400);
});
test('safe errors: unexpected errors never echo internals or secrets', async () => {
  const origErr = console.log; console.log = () => {};
  try {
    const r = errorResponse(new Error('connection to postgres://user:SECRETPASS@host failed'));
    const body = await r.text(); assert.equal(r.status, 500); assert.ok(!body.includes('SECRETPASS')); assert.deepEqual(JSON.parse(body), { error: 'internal_error' });
    const h = errorResponse(new HttpError(409, 'order_not_payable', 'paid')); assert.equal(h.status, 409);
    assert.equal(json(200, {}).headers.get('cache-control'), 'no-store');
  } finally { console.log = origErr; }
});
