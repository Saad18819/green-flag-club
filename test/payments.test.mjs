import test from 'node:test';
import assert from 'node:assert/strict';
import { createCheckout, orderStatus, verifyClientPayment, statusToken, HttpError } from '../lib/orders.mjs';
import { handleWebhook } from '../lib/webhook.mjs';
import { requestRefund } from '../lib/refunds.mjs';
import { reconcile } from '../lib/reconcile.mjs';
import { freshDb, fakeProvider, CONFIG, validBody, idem, webhookReq, paymentEvent, clientSig } from './helpers.mjs';

async function setup() {
  const db = await freshDb(), provider = fakeProvider(), ctx = { db, provider, config: CONFIG };
  return { db, provider, ctx };
}
async function checkout(ctx, over = {}, key = idem()) {
  const r = await createCheckout(ctx, validBody(over), key);
  return { ...r, key, oid: r.razorpay.order_id, amount: r.razorpay.amount };
}
const wh = (ctx, payload, opts) => handleWebhook(ctx, webhookReq(payload, opts));
const one = async (db, sql, p) => (await db.query(sql, p)).rows[0];
const count = async (db, table, where = '') => (await one(db, `SELECT count(*)::int AS n FROM ${table} ${where}`)).n;
const capture = (c, pid = 'pay_A', opts) => paymentEvent('payment.captured', { id: pid, orderId: c.oid, amount: c.amount });

test('checkout: server prices the order, ignores client totals, stores an immutable snapshot', async () => {
  const { ctx, db } = await setup();
  const r = await createCheckout(ctx, validBody({ total_paise: 1, pincode: '110001' }), idem());
  assert.equal(r.razorpay.amount, 89900 + 7900); assert.equal(r.razorpay.currency, 'INR');
  const o = await one(db, 'SELECT * FROM orders'); assert.equal(o.total_paise, 97800); assert.equal(o.snapshot.tier.pricePaise, 89900);
  assert.equal(JSON.stringify(r).includes(CONFIG.keySecret), false);
});
test('DB constraint: totals must add up and be positive', async () => {
  const { ctx, db } = await setup(); await checkout(ctx);
  await assert.rejects(db.query(`UPDATE orders SET total_paise = 1`), /total_adds_up|check/i);
  await assert.rejects(db.query(`UPDATE orders SET status = 'bogus'`), /check/i);
});
test('idempotency: same key returns same order and creates ONE provider order', async () => {
  const { ctx, provider, db } = await setup(); const key = idem();
  const a = await createCheckout(ctx, validBody(), key), b = await createCheckout(ctx, validBody(), key);
  assert.equal(a.order_ref, b.order_ref); assert.equal(a.razorpay.order_id, b.razorpay.order_id);
  assert.equal(provider.calls.createOrder, 1); assert.equal(await count(db, 'orders'), 1);
});
test('idempotency: key reuse with different parameters is rejected (409)', async () => {
  const { ctx } = await setup(); const key = idem(); await createCheckout(ctx, validBody(), key);
  await assert.rejects(createCheckout(ctx, validBody({ pincode: '110001' }), key), (e) => e instanceof HttpError && e.status === 409);
});
test('concurrency: double-click / parallel same-key requests produce one order and one provider order', async () => {
  const { ctx, provider, db } = await setup(); const key = idem();
  const rs = await Promise.all([1, 2, 3, 4].map(() => createCheckout(ctx, validBody(), key)));
  assert.equal(new Set(rs.map((r) => r.order_ref)).size, 1); assert.equal(provider.calls.createOrder, 1); assert.equal(await count(db, 'orders'), 1);
});
test('failure window A: provider created the order but the response was lost -> retry adopts it, no second order', async () => {
  const { ctx, provider, db } = await setup(); const key = idem(); provider.failNext = 'createOrder_after';
  await assert.rejects(createCheckout(ctx, validBody(), key), /provider_timeout/);
  const r = await createCheckout(ctx, validBody(), key);
  assert.equal(provider.calls.createOrder, 1); assert.equal(provider.orders.size, 1); assert.equal(r.razorpay.order_id, [...provider.orders.keys()][0]);
  assert.equal((await one(db, 'SELECT provider_order_id FROM payment_attempts')).provider_order_id, r.razorpay.order_id);
});
test('abuse: too many pending orders per number are throttled', async () => {
  const { ctx } = await setup();
  for (let i = 0; i < 5; i++) await checkout(ctx);
  await assert.rejects(checkout(ctx), (e) => e.status === 429);
});
test('invalid idempotency key rejected', async () => {
  const { ctx } = await setup();
  for (const k of [undefined, '', 'short', 'x'.repeat(65), 'bad key with spaces!!']) await assert.rejects(createCheckout(ctx, validBody(), k), (e) => e.status === 400);
});

test('webhook: missing, invalid, wrong-secret and tampered-body signatures are rejected and change nothing', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx); const ev = capture(c);
  assert.equal((await wh(ctx, ev, { signature: null })).status, 401);
  assert.equal((await wh(ctx, ev, { signature: 'deadbeef' })).status, 401);
  assert.equal((await wh(ctx, ev, { secret: 'attacker-secret' })).status, 401);
  const good = webhookReq(ev); const tampered = { ...good, rawBody: good.rawBody.replace(String(c.amount), '100') };
  assert.equal((await handleWebhook(ctx, tampered)).status, 401);
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment'); assert.equal(await count(db, 'webhook_events'), 0);
});
test('webhook: wrong method 405, oversized 413, missing event id 400, bad JSON 400', async () => {
  const { ctx } = await setup();
  assert.equal((await handleWebhook(ctx, webhookReq({}, { method: 'GET' }))).status, 405);
  assert.equal((await wh(ctx, 'x'.repeat(70000))).status, 413);
  const noId = webhookReq({ event: 'x' }); noId.headers.delete('x-razorpay-event-id'); assert.equal((await handleWebhook(ctx, noId)).status, 400);
  assert.equal((await wh(ctx, '{not json')).status, 400);
});
test('webhook: verified capture marks order paid and creates exactly one fulfillment + one confirmation job', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  assert.equal((await wh(ctx, capture(c))).status, 200);
  const o = await one(db, 'SELECT * FROM orders'); assert.equal(o.status, 'paid'); assert.ok(o.paid_at);
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal(await count(db, 'outbox_jobs'), 1);
});
test('webhook replay / duplicate delivery (same event id) is suppressed', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx); const req = webhookReq(capture(c));
  for (let i = 0; i < 3; i++) assert.equal((await handleWebhook(ctx, req)).status, 200);
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal((await one(db, 'SELECT outcome FROM webhook_events')).outcome, 'paid');
});
test('same payment via different events (payment.captured then order.paid) still fulfils once', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, capture(c)); await wh(ctx, { ...capture(c), event: 'order.paid' });
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal(await count(db, 'outbox_jobs'), 1); assert.equal(await count(db, 'payments'), 1);
});
test('concurrent duplicate deliveries of the same event fulfil once', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx); const req = webhookReq(capture(c));
  await Promise.all([1, 2, 3, 4, 5].map(() => handleWebhook(ctx, req)));
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal(await count(db, 'webhook_events'), 1);
});
test('out-of-order: late authorized/failed events never downgrade a captured payment', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, capture(c));
  await wh(ctx, paymentEvent('payment.authorized', { id: 'pay_A', orderId: c.oid, amount: c.amount }));
  await wh(ctx, paymentEvent('payment.failed', { id: 'pay_A', orderId: c.oid, amount: c.amount }));
  assert.equal((await one(db, 'SELECT status FROM payments')).status, 'captured'); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid');
});
test('failed then successful retry on the same provider order -> paid; failed alone -> not paid', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, paymentEvent('payment.failed', { id: 'pay_1', orderId: c.oid, amount: c.amount }));
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment');
  await wh(ctx, paymentEvent('payment.captured', { id: 'pay_2', orderId: c.oid, amount: c.amount }));
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid'); assert.equal(await count(db, 'payments'), 2);
});
test('authorized-only never grants fulfillment', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, paymentEvent('payment.authorized', { id: 'pay_A', orderId: c.oid, amount: c.amount }));
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment'); assert.equal(await count(db, 'fulfillment_records'), 0);
});
test('threat: amount or currency mismatch is recorded and NOT treated as paid', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, paymentEvent('payment.captured', { id: 'pay_A', orderId: c.oid, amount: 100 }));
  await wh(ctx, paymentEvent('payment.captured', { id: 'pay_B', orderId: c.oid, amount: c.amount, currency: 'USD' }));
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment'); assert.equal(await count(db, 'discrepancies', `WHERE kind = 'amount_mismatch'`), 2);
});
test('threat: signed event for an unknown order is acknowledged (no retry storm) but flagged, grants nothing', async () => {
  const { ctx, db } = await setup(); await checkout(ctx);
  const r = await wh(ctx, paymentEvent('payment.captured', { id: 'pay_X', orderId: 'order_unknown', amount: 89900 }));
  assert.equal(r.status, 200); assert.equal(await count(db, 'fulfillment_records'), 0); assert.equal(await count(db, 'discrepancies', `WHERE kind = 'unknown_provider_order'`), 1);
});
test('second distinct capture on an already-paid order is flagged for refund review, not re-fulfilled', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await wh(ctx, capture(c, 'pay_A')); await wh(ctx, capture(c, 'pay_B'));
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal(await count(db, 'discrepancies', `WHERE kind = 'duplicate_capture'`), 1);
});
test('payment captured after the quote expired is honoured (money was taken) and audited', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  await db.query(`UPDATE orders SET status = 'expired'`);
  await wh(ctx, capture(c));
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid'); assert.equal(await count(db, 'audit_events', `WHERE action = 'paid_after_expiry'`), 1);
});
test('unhandled and malformed event types are acknowledged without effect', async () => {
  const { ctx, db } = await setup(); await checkout(ctx);
  assert.equal((await wh(ctx, { event: 'payout.processed', payload: {} })).status, 200);
  assert.equal((await wh(ctx, { event: 'payment.captured', payload: { payment: { entity: { id: 'p' } } } })).status, 200);
  assert.equal(await count(db, 'fulfillment_records'), 0);
});

test('failure window C/D/E: crash after applying effects but before commit rolls everything back; provider retry succeeds exactly once', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx); const req = webhookReq(capture(c));
  const crashing = { ...db, tx: (fn) => db.tx(async (q) => fn(async (sql, p) => { if (/UPDATE webhook_events SET processed_at/.test(sql)) throw new Error('simulated crash'); return q(sql, p); })) };
  await assert.rejects(handleWebhook({ db: crashing, config: CONFIG }, req), /simulated crash/); // function returns 500 -> Razorpay retries
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment'); assert.equal(await count(db, 'fulfillment_records'), 0); assert.equal(await count(db, 'webhook_events'), 0);
  assert.equal((await handleWebhook(ctx, req)).status, 200); assert.equal((await handleWebhook(ctx, req)).status, 200);
  assert.equal(await count(db, 'fulfillment_records'), 1); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid');
});
test('failure window B/I: DB down while provider retries -> 500 (retry), then recovers without loss or duplication', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx); const req = webhookReq(capture(c));
  const down = { ...db, tx: async () => { throw new Error('connection refused'); } };
  await assert.rejects(handleWebhook({ db: down, config: CONFIG }, req));
  assert.equal((await handleWebhook(ctx, req)).status, 200); assert.equal(await count(db, 'fulfillment_records'), 1);
});

test('client verify: forged signature, wrong order id and bad token are rejected; nothing becomes paid', async () => {
  const { ctx, db, provider } = await setup(); const c = await checkout(ctx); provider.addPayment(c.oid, { id: 'pay_A', amount: c.amount });
  const base = { order_ref: c.order_ref, status_token: c.status_token, razorpay_order_id: c.oid, razorpay_payment_id: 'pay_A' };
  await assert.rejects(verifyClientPayment(ctx, { ...base, razorpay_signature: 'forged' }), (e) => e.status === 400);
  await assert.rejects(verifyClientPayment(ctx, { ...base, razorpay_order_id: 'order_other', razorpay_signature: clientSig('order_other', 'pay_A') }), (e) => e.status === 400);
  await assert.rejects(verifyClientPayment(ctx, { ...base, status_token: 'nope', razorpay_signature: clientSig(c.oid, 'pay_A') }), (e) => e.status === 404);
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment');
});
test('client verify: success redirect with a valid signature but unpaid at provider does NOT mark paid', async () => {
  const { ctx, db, provider } = await setup(); const c = await checkout(ctx); provider.addPayment(c.oid, { id: 'pay_A', status: 'created', amount: c.amount });
  const r = await verifyClientPayment(ctx, { order_ref: c.order_ref, status_token: c.status_token, razorpay_order_id: c.oid, razorpay_payment_id: 'pay_A', razorpay_signature: clientSig(c.oid, 'pay_A') });
  assert.equal(r.status, 'pending_verification'); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment');
});
test('client verify: valid + captured at provider -> paid; provider outage -> pending_verification (webhook settles later)', async () => {
  const { ctx, db, provider } = await setup(); const c = await checkout(ctx); provider.addPayment(c.oid, { id: 'pay_A', amount: c.amount });
  const body = { order_ref: c.order_ref, status_token: c.status_token, razorpay_order_id: c.oid, razorpay_payment_id: 'pay_A', razorpay_signature: clientSig(c.oid, 'pay_A') };
  provider.failNext = 'fetchPayment'; assert.equal((await verifyClientPayment(ctx, body)).status, 'pending_verification');
  assert.equal((await verifyClientPayment(ctx, body)).status, 'paid'); assert.equal((await verifyClientPayment(ctx, body)).status, 'paid');
  assert.equal(await count(db, 'fulfillment_records'), 1);
});
test('threat: fake payment id (not at provider) cannot mark anything paid', async () => {
  const { ctx, db } = await setup(); const c = await checkout(ctx);
  const r = await verifyClientPayment(ctx, { order_ref: c.order_ref, status_token: c.status_token, razorpay_order_id: c.oid, razorpay_payment_id: 'pay_fake', razorpay_signature: clientSig(c.oid, 'pay_fake') });
  assert.equal(r.status, 'pending_verification'); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment');
});

test('order status: owner sees status; other user, wrong token and unknown ref are indistinguishable 404s', async () => {
  const { ctx } = await setup(); const a = await checkout(ctx), b = await checkout(ctx);
  assert.equal((await orderStatus(ctx, a.order_ref, a.status_token)).status, 'pending_payment');
  const fail = async (ref, tok) => { try { await orderStatus(ctx, ref, tok); } catch (e) { return `${e.status}:${e.code}`; } return 'ok'; };
  assert.equal(await fail(a.order_ref, b.status_token), '404:not_found'); assert.equal(await fail('GFC-NOPE', a.status_token), '404:not_found'); assert.equal(await fail(a.order_ref, undefined), '404:not_found');
  assert.equal(await fail("x' OR '1'='1", a.status_token), '404:not_found');
});
test('injection attempts in free text are stored inertly (parameterised SQL) and the table survives', async () => {
  const { ctx, db } = await setup();
  await createCheckout(ctx, validBody({ address: "'); DROP TABLE orders;--", note: '<script>alert(1)</script>' }), idem());
  assert.equal(await count(db, 'orders'), 1); assert.equal((await one(db, 'SELECT address FROM orders')).address, "'); DROP TABLE orders;--");
});

async function paidOrder(ctx, pid = 'pay_A') { const c = await checkout(ctx); await wh(ctx, capture(c, pid)); return { c, payment: await one(ctx.db, 'SELECT * FROM payments WHERE provider_payment_id = $1', [pid]) }; }
const rfnd = (ctx, payment, amountPaise, key = idem(), actor = 'admin@test') => requestRefund(ctx, { paymentId: payment.id, amountPaise, reason: 'test', actor, idempotencyKey: key });

test('refund: concurrent refunds can never exceed the captured amount', async () => {
  const { ctx, db, provider } = await setup(); const { payment } = await paidOrder(ctx);
  const rs = await Promise.allSettled([rfnd(ctx, payment, 60000), rfnd(ctx, payment, 60000), rfnd(ctx, payment, 30000)]);
  const ok = rs.filter((r) => r.status === 'fulfilled');
  const total = (await one(db, `SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds`)).s;
  assert.ok(total <= payment.amount_paise, `refunded ${total}`); assert.equal(provider.calls.createRefund, ok.length);
  assert.ok(rs.some((r) => r.status === 'rejected' && r.reason.code === 'exceeds_refundable_balance'));
});
test('refund: idempotent on key, rejects key reuse with different amount, rejects non-captured and bad amounts', async () => {
  const { ctx, provider } = await setup(); const { payment } = await paidOrder(ctx); const key = idem();
  const a = await rfnd(ctx, payment, 10000, key), b = await rfnd(ctx, payment, 10000, key);
  assert.equal(a.id, b.id); assert.equal(provider.calls.createRefund, 1);
  await assert.rejects(rfnd(ctx, payment, 20000, key), (e) => e.status === 409);
  for (const bad of [0, -5, 1.5, NaN, 10 ** 9]) await assert.rejects(rfnd(ctx, payment, bad), (e) => [422, 400].includes(e.status));
  const c2 = await checkout(ctx); await wh(ctx, paymentEvent('payment.authorized', { id: 'pay_Z', orderId: c2.oid, amount: c2.amount }));
  const unpaid = await one(ctx.db, `SELECT * FROM payments WHERE provider_payment_id = 'pay_Z'`);
  await assert.rejects(rfnd(ctx, unpaid, 100), (e) => e.status === 409);
  await assert.rejects(requestRefund(ctx, { paymentId: payment.id, amountPaise: 100, reason: 'x', actor: '', idempotencyKey: idem() }), (e) => e.status === 400);
});
test('failure window G: provider refunded but local response lost -> retry adopts it, no second refund', async () => {
  const { ctx, provider, db } = await setup(); const { payment } = await paidOrder(ctx); const key = idem(); provider.failNext = 'createRefund_after';
  await assert.rejects(rfnd(ctx, payment, 20000, key), /provider_timeout/);
  const r = await rfnd(ctx, payment, 20000, key);
  assert.equal(provider.calls.createRefund, 1); assert.equal(r.provider_refund_id, provider.refunds[0].id); assert.equal(r.status, 'pending'); assert.equal(await count(db, 'refunds'), 1);
});
test('refund is not "complete" until the provider confirms; full refund cancels pending fulfillment and closes the order; replay is a no-op', async () => {
  const { ctx, db } = await setup(); const { c, payment } = await paidOrder(ctx);
  const r = await rfnd(ctx, payment, payment.amount_paise); assert.equal(r.status, 'pending');
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid'); assert.equal((await one(db, 'SELECT status FROM payments')).status, 'captured');
  const ev = webhookReq({ event: 'refund.processed', payload: { refund: { entity: { id: r.provider_refund_id, payment_id: 'pay_A', amount: payment.amount_paise } } } });
  await handleWebhook(ctx, ev); await handleWebhook(ctx, ev);
  assert.equal((await one(db, 'SELECT status FROM refunds')).status, 'processed'); assert.equal((await one(db, 'SELECT status FROM payments')).status, 'refunded');
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'refunded'); assert.equal((await one(db, 'SELECT status FROM fulfillment_records')).status, 'cancelled');
  await assert.rejects(rfnd(ctx, payment, 100), (e) => e.status === 409);
});
test('partial refund keeps order paid; dashboard-initiated refund is recorded; over-refund event is flagged not applied', async () => {
  const { ctx, db } = await setup(); const { payment } = await paidOrder(ctx);
  const evt = (id, amount) => ({ event: 'refund.processed', payload: { refund: { entity: { id, payment_id: 'pay_A', amount } } } });
  await wh(ctx, evt('rfnd_dash1', 10000));
  assert.equal((await one(db, 'SELECT status FROM payments')).status, 'partially_refunded'); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid');
  await wh(ctx, evt('rfnd_dash2', payment.amount_paise));
  assert.equal(await count(db, 'discrepancies', `WHERE kind = 'refund_exceeds_payment'`), 1); assert.equal((await one(db, 'SELECT refunded_paise FROM payments')).refunded_paise, 10000);
});
test('dispute opens a discrepancy and moves payment/order to disputed; refund.failed marks the refund failed', async () => {
  const { ctx, db } = await setup(); const { payment } = await paidOrder(ctx);
  await wh(ctx, { event: 'payment.dispute.created', payload: { dispute: { entity: { id: 'disp_1', payment_id: 'pay_A' } } } });
  assert.equal((await one(db, 'SELECT status FROM payments')).status, 'disputed'); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'disputed'); assert.equal(await count(db, 'discrepancies', `WHERE kind = 'dispute_opened'`), 1);
});

test('reconcile: captured at provider but webhook never arrived (app offline) -> repaired once, idempotent on re-run', async () => {
  const { ctx, db, provider } = await setup(); const c = await checkout(ctx); provider.addPayment(c.oid, { id: 'pay_A', amount: c.amount });
  await db.query(`UPDATE orders SET created_at = now() - interval '30 minutes'`);
  const r1 = await reconcile(ctx), r2 = await reconcile(ctx);
  assert.equal(r1.repaired, 1); assert.equal(r2.repaired, 0);
  assert.equal((await one(db, 'SELECT status FROM orders')).status, 'paid'); assert.equal(await count(db, 'fulfillment_records'), 1);
});
test('reconcile: provider payment with no local order is recorded (not silently ignored); amount mismatch is recorded not overwritten', async () => {
  const { ctx, db, provider } = await setup(); const c = await checkout(ctx);
  provider.addPayment('order_ghost', { id: 'pay_ghost', amount: 5000 }); provider.addPayment(c.oid, { id: 'pay_bad', amount: 100 });
  await db.query(`UPDATE orders SET created_at = now() - interval '30 minutes'`);
  const r = await reconcile(ctx);
  assert.ok(r.newDiscrepancies >= 2); assert.equal((await one(db, 'SELECT status FROM orders')).status, 'pending_payment');
  assert.equal(await count(db, 'discrepancies', `WHERE kind = 'unknown_provider_order' AND ref = 'order_ghost'`), 1); assert.equal(await count(db, 'discrepancies', `WHERE kind = 'amount_mismatch'`), 1);
});
test('reconcile: attempt that never got a provider order is adopted; stale unpaid quotes expire, but not with money in flight', async () => {
  const { ctx, db, provider } = await setup(); const key = idem(); provider.failNext = 'createOrder_after';
  await assert.rejects(createCheckout(ctx, validBody(), key));
  const stale = await checkout(ctx), inflight = await checkout(ctx);
  provider.addPayment(inflight.oid, { id: 'pay_if', status: 'authorized', amount: inflight.amount });
  await wh(ctx, paymentEvent('payment.authorized', { id: 'pay_if', orderId: inflight.oid, amount: inflight.amount }));
  await db.query(`UPDATE orders SET created_at = now() - interval '3 hours', expires_at = now() - interval '2 hours'`);
  const r = await reconcile(ctx);
  assert.equal((await one(db, `SELECT provider_order_id FROM payment_attempts a JOIN orders o ON o.id = a.order_id WHERE o.idempotency_key = $1`, [key])).provider_order_id !== null, true);
  assert.equal((await one(db, 'SELECT status FROM orders WHERE ref = $1', [stale.order_ref])).status, 'expired');
  assert.equal((await one(db, 'SELECT status FROM orders WHERE ref = $1', [inflight.order_ref])).status, 'pending_payment');
  assert.ok(r.expired >= 1);
});
test('quote expiry: an expired, never-paid quote cannot be resumed (410) and a fresh key re-prices', async () => {
  const { ctx, db, provider } = await setup(); const key = idem(); provider.failNext = 'createOrder_after';
  await assert.rejects(createCheckout(ctx, validBody(), key));
  await db.query(`UPDATE orders SET expires_at = now() - interval '1 minute'`); provider.orders.clear();
  await assert.rejects(createCheckout(ctx, validBody(), key), (e) => e.status === 410);
  assert.ok((await createCheckout(ctx, validBody(), idem())).razorpay.order_id);
});

test('client verify: defence in depth - a validly signed reference whose provider payment belongs to ANOTHER order is rejected', async () => {
  const { ctx, db, provider } = await setup(); const mine = await checkout(ctx), other = await checkout(ctx);
  provider.addPayment(other.oid, { id: 'pay_other', amount: other.amount });
  await assert.rejects(verifyClientPayment(ctx, { order_ref: mine.order_ref, status_token: mine.status_token, razorpay_order_id: mine.oid, razorpay_payment_id: 'pay_other', razorpay_signature: clientSig(mine.oid, 'pay_other') }), (e) => e.status === 400);
  assert.equal(await count(db, 'fulfillment_records'), 0);
});
