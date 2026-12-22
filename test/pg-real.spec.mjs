// Concurrency tests against a REAL multi-connection Postgres (embedded-postgres), because PGlite serialises transactions
// and therefore cannot prove row-locking behaviour. Skipped (loudly) if the binary cannot start in this environment.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { pgDbFor } from './real-db.mjs';
import { createCheckout } from '../lib/orders.mjs';
import { handleWebhook } from '../lib/webhook.mjs';
import { requestRefund } from '../lib/refunds.mjs';
import { fakeProvider, CONFIG, validBody, idem, webhookReq, paymentEvent } from './helpers.mjs';

let env, skip = false;
before(async () => { try { env = await pgDbFor(); } catch (e) { skip = `embedded postgres unavailable: ${e.message}`; console.error('SKIPPING real-Postgres tests:', skip); } });
after(async () => { await env?.stop(); });

async function fresh() {
  await env.reset();
  const provider = fakeProvider();
  // Look up first, THEN stall, so concurrent same-key requests all observe 'not found' before any of them creates.
  const orig = provider.findOrderByReceipt.bind(provider); provider.findOrderByReceipt = async (r) => { const found = await orig(r); await new Promise((s) => setTimeout(s, 40)); return found; };
  return { db: env.db, provider, ctx: { db: env.db, provider, config: CONFIG } };
}
const one = async (db, sql, p) => (await db.query(sql, p)).rows[0];

test('real PG: 8 parallel same-key checkouts -> one order, one provider order', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, provider, db } = await fresh(); const key = idem();
  const rs = await Promise.all(Array.from({ length: 8 }, () => createCheckout(ctx, validBody(), key)));
  assert.equal(new Set(rs.map((r) => r.order_ref)).size, 1); assert.equal(provider.calls.createOrder, 1);
  assert.equal((await one(db, 'SELECT count(*)::int n FROM orders')).n, 1);
});
test('real PG: 10 parallel deliveries of the same webhook -> one fulfillment, one event row', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, db } = await fresh(); const c = await createCheckout(ctx, validBody(), idem());
  const req = webhookReq(paymentEvent('payment.captured', { id: 'pay_A', orderId: c.razorpay.order_id, amount: c.razorpay.amount }));
  const rs = await Promise.all(Array.from({ length: 10 }, () => handleWebhook(ctx, req)));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal((await one(db, 'SELECT count(*)::int n FROM fulfillment_records')).n, 1); assert.equal((await one(db, 'SELECT count(*)::int n FROM webhook_events')).n, 1); assert.equal((await one(db, 'SELECT count(*)::int n FROM outbox_jobs')).n, 1);
});
test('real PG: capture arriving as two different events at once (payment.captured + order.paid) -> one fulfillment', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, db } = await fresh(); const c = await createCheckout(ctx, validBody(), idem());
  const ev = paymentEvent('payment.captured', { id: 'pay_A', orderId: c.razorpay.order_id, amount: c.razorpay.amount });
  await Promise.all([handleWebhook(ctx, webhookReq(ev)), handleWebhook(ctx, webhookReq({ ...ev, event: 'order.paid' })), handleWebhook(ctx, webhookReq(ev))]);
  assert.equal((await one(db, 'SELECT count(*)::int n FROM fulfillment_records')).n, 1); assert.equal((await one(db, 'SELECT count(*)::int n FROM payments')).n, 1);
});
test('real PG: parallel refunds can never exceed the captured amount', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, db } = await fresh(); const c = await createCheckout(ctx, validBody(), idem());
  await handleWebhook(ctx, webhookReq(paymentEvent('payment.captured', { id: 'pay_A', orderId: c.razorpay.order_id, amount: c.razorpay.amount })));
  const pay = await one(db, 'SELECT * FROM payments');
  const rs = await Promise.allSettled(Array.from({ length: 6 }, () => requestRefund(ctx, { paymentId: pay.id, amountPaise: 30000, reason: 't', actor: 'a@b', idempotencyKey: idem() })));
  const total = (await one(db, 'SELECT COALESCE(sum(amount_paise),0)::int s FROM refunds')).s;
  assert.ok(total <= pay.amount_paise, `refunded ${total} of ${pay.amount_paise}`); assert.equal(rs.filter((r) => r.status === 'fulfilled').length, Math.floor(pay.amount_paise / 30000));
});
test('real PG: parallel refunds with the SAME key -> one refund, one provider call', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, db, provider } = await fresh(); const c = await createCheckout(ctx, validBody(), idem());
  await handleWebhook(ctx, webhookReq(paymentEvent('payment.captured', { id: 'pay_A', orderId: c.razorpay.order_id, amount: c.razorpay.amount })));
  const pay = await one(db, 'SELECT * FROM payments'); const key = idem();
  await Promise.allSettled(Array.from({ length: 5 }, () => requestRefund(ctx, { paymentId: pay.id, amountPaise: 10000, reason: 't', actor: 'a@b', idempotencyKey: key })));
  assert.equal((await one(db, 'SELECT count(*)::int n FROM refunds')).n, 1); assert.equal(provider.calls.createRefund, 1);
});

test('real PG: two DIFFERENT payments captured at the same moment on one order -> one fulfillment AND the duplicate is flagged', async (t) => {
  if (skip) return t.skip(skip);
  const { ctx, db } = await fresh(); const c = await createCheckout(ctx, validBody(), idem());
  const ev = (id) => webhookReq(paymentEvent('payment.captured', { id, orderId: c.razorpay.order_id, amount: c.razorpay.amount }));
  await Promise.all([handleWebhook(ctx, ev('pay_A')), handleWebhook(ctx, ev('pay_B')), handleWebhook(ctx, ev('pay_C'))]);
  assert.equal((await one(db, 'SELECT count(*)::int n FROM fulfillment_records')).n, 1);
  assert.equal((await one(db, "SELECT count(*)::int n FROM discrepancies WHERE kind = 'duplicate_capture'")).n, 2);
});
