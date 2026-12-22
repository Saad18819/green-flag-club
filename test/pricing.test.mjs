import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOrderInput, priceOrder, ValidationError } from '../lib/pricing.mjs';
import { canTransition, rank } from '../lib/state.mjs';
import { loadConfig } from '../lib/config.mjs';
import { statusToken, tokenValid } from '../lib/orders.mjs';
import { log } from '../lib/log.mjs';
import { validBody, CONFIG } from './helpers.mjs';

const price = (over) => priceOrder(validateOrderInput(validBody(over)));

test('Classic box in Mumbai: ₹899, free hub delivery, integer paise', () => {
  const p = price();
  assert.equal(p.totalPaise, 89900); assert.equal(p.shippingPaise, 0); assert.ok(Number.isInteger(p.totalPaise));
});
test('courier ₹79 outside the hub, name tag ₹99, premium items added', () => {
  const p = price({ pincode: '110001', name_tag: 'Priya' });
  assert.equal(p.shippingPaise, 7900); assert.equal(p.tagPaise, 9900); assert.equal(p.totalPaise, 89900 + 7900 + 9900);
  const q = priceOrder(validateOrderInput(validBody({ items: ['dubai', ...validBody().items.slice(1)] })));
  assert.equal(q.snapshot.premiumPaise, 9900);
});
test('client-supplied money fields are ignored', () => {
  const p = price({ total_paise: 1, total: 1, price: 1, discount: 99999, amount: 1, shipping: 0 });
  assert.equal(p.totalPaise, 89900);
});
test('threat: tampering with size, plan, items, comfort, quantity is rejected', () => {
  for (const bad of [{ size: 'TIER_0' }, { size: '__proto__' }, { size: 'constructor' }, { plan: 'every' }, { items: [] }, { items: ['nope', 'a', 'b', 'c', 'patch'] },
    { items: [...validBody().items.slice(0, 4), validBody().items[0]] }, { comfort: 'not-in-box' }, { items: [...validBody().items, 'extra'] }, { items: 'patch' }, { quantity: -5, items: [1, 2, 3, 4, 5] }]) {
    assert.throws(() => validateOrderInput(validBody(bad)), ValidationError, JSON.stringify(bad).slice(0, 60));
  }
});
test('bad customer fields are rejected', () => {
  for (const bad of [{ pincode: '000001' }, { pincode: '40000' }, { whatsapp: '12345' }, { consent: 'yes' }, { your_name: '' }, { address: 'x'.repeat(401) }, { note: 'x'.repeat(281) }, { name_tag: 'x'.repeat(21) }, { period_due: 'tomorrow' }]) {
    assert.throws(() => validateOrderInput(validBody(bad)), ValidationError, JSON.stringify(bad).slice(0, 60));
  }
  assert.throws(() => validateOrderInput(null), ValidationError); assert.throws(() => validateOrderInput([]), ValidationError);
});
test('state machine: legal moves, monotonic, no downgrade of captured', () => {
  assert.ok(canTransition('created', 'captured')); assert.ok(canTransition('failed', 'captured')); assert.ok(canTransition('authorized', 'captured'));
  assert.ok(!canTransition('captured', 'failed')); assert.ok(!canTransition('captured', 'authorized')); assert.ok(!canTransition('refunded', 'captured')); assert.ok(!canTransition('captured', 'created'));
  assert.ok(rank('captured') > rank('authorized'));
});
test('config: fails fast on missing, mixed live/test, and unauthorised production', () => {
  const ok = { APP_ENV: 'development', DATABASE_URL: 'postgres://x', RAZORPAY_KEY_ID: 'rzp_test_a', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w', STATUS_TOKEN_SECRET: 'y'.repeat(32), SITE_URL: 'http://localhost:8888' };
  assert.doesNotThrow(() => loadConfig(ok));
  assert.throws(() => loadConfig({ ...ok, DATABASE_URL: '' }), /Missing/);
  assert.throws(() => loadConfig({ ...ok, RAZORPAY_KEY_ID: 'rzp_live_a' }), /live Razorpay key outside production/);
  assert.throws(() => loadConfig({ ...ok, APP_ENV: 'production', SITE_URL: 'https://x.example' }), /live Razorpay key/);
  assert.throws(() => loadConfig({ ...ok, APP_ENV: 'production', RAZORPAY_KEY_ID: 'rzp_live_a', SITE_URL: 'https://x.example' }), /release authorization/);
  assert.throws(() => loadConfig({ ...ok, STATUS_TOKEN_SECRET: 'short' }), /32/);
  assert.doesNotThrow(() => loadConfig({ ...ok, APP_ENV: 'production', RAZORPAY_KEY_ID: 'rzp_live_a', SITE_URL: 'https://x.example', PAYMENTS_LIVE_AUTHORIZED: 'yes-i-have-release-approval', RAZORPAY_ACCOUNT_ID: 'acc_x' }));
  assert.throws(() => loadConfig({ ...ok, APP_ENV: 'production', RAZORPAY_KEY_ID: 'rzp_live_a', SITE_URL: 'https://x.example', PAYMENTS_LIVE_AUTHORIZED: 'yes-i-have-release-approval' }), /ACCOUNT_ID/);
});
test('status tokens bind to one order', () => {
  const t = statusToken(CONFIG.statusTokenSecret, 'order-a');
  assert.ok(tokenValid(CONFIG.statusTokenSecret, 'order-a', t)); assert.ok(!tokenValid(CONFIG.statusTokenSecret, 'order-b', t)); assert.ok(!tokenValid(CONFIG.statusTokenSecret, 'order-a', undefined));
});
test('secret leakage: logger drops anything not allow-listed', () => {
  const lines = []; const orig = console.log; console.log = (s) => lines.push(s);
  try { log('x', { order_ref: 'GFC-1', signature: 'SECRET1', key_secret: 'SECRET2', payload: 'SECRET3', address: 'SECRET4' }); } finally { console.log = orig; }
  assert.ok(lines[0].includes('GFC-1')); for (const s of ['SECRET1', 'SECRET2', 'SECRET3', 'SECRET4']) assert.ok(!lines[0].includes(s));
});
