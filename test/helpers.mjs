import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgliteDb } from '../lib/db.mjs';
import { loadItems } from '../lib/catalog.mjs';

export const CONFIG = Object.freeze({ appEnv: 'development', keyId: 'rzp_test_unit', keySecret: 'key-secret-for-tests', webhookSecret: 'whsec-for-tests', statusTokenSecret: 'x'.repeat(40), accountId: null, siteUrl: 'http://localhost:8888', paymentsEnabled: true });

export async function freshDb() {
  const lite = new PGlite();
  await lite.exec(readFileSync(new URL('../db/migrations/001_payments.sql', import.meta.url), 'utf8'));
  await lite.exec(readFileSync(new URL('../db/migrations/002_accounts.sql', import.meta.url), 'utf8'));
  return pgliteDb(lite);
}
// In-memory stand-in for Razorpay. Failure injection via `.failNext`.
export function fakeProvider() {
  const p = { orders: new Map(), payments: new Map(), refunds: [], calls: { createOrder: 0, createRefund: 0 }, failNext: null, n: 0 };
  const maybeFail = (name) => { if (p.failNext === name) { p.failNext = null; throw new Error('provider_timeout'); } };
  Object.assign(p, {
    async createOrder(o) { p.calls.createOrder++; const id = `order_${++p.n}`; const rec = { id, amount: o.amount, currency: o.currency, receipt: o.receipt }; p.orders.set(id, rec); maybeFail('createOrder_after'); return rec; },
    async findOrderByReceipt(r) { return [...p.orders.values()].find((o) => o.receipt === r) ?? null; },
    async fetchPayment(id) { maybeFail('fetchPayment'); const x = p.payments.get(id); if (!x) throw new Error('not_found'); return x; },
    async fetchOrderPayments(oid) { return [...p.payments.values()].filter((x) => x.order_id === oid); },
    async listPayments() { return [...p.payments.values()]; },
    async createRefund(pid, r) { p.calls.createRefund++; const rec = { id: `rfnd_${++p.n}`, payment_id: pid, amount: r.amount, notes: r.notes }; p.refunds.push(rec); maybeFail('createRefund_after'); return rec; },
    async findRefundByKey(pid, key) { return p.refunds.find((x) => x.payment_id === pid && x.notes?.refund_key === key) ?? null; },
    addPayment(orderId, { id = `pay_${++p.n}`, status = 'captured', amount, currency = 'INR' }) { const rec = { id, order_id: orderId, status, amount, currency }; p.payments.set(id, rec); return rec; },
  });
  return p;
}
export const idem = () => randomBytes(12).toString('hex');

export function validBody(over = {}) {
  const cat = loadItems();
  const others = [...cat.values()].filter((i) => i.kind !== 'cramp' && i.premiumPaise === 0).slice(0, 4).map((i) => i.id);
  return { size: 'TIER_5', plan: 'once', items: [...others, 'patch'], comfort: 'patch', your_name: 'Test Boy', whatsapp: '9876543210', address: '1 Test Road, Mumbai', pincode: '400001', consent: true, ...over };
}
export const sign = (raw, secret = CONFIG.webhookSecret) => createHmac('sha256', secret).update(raw).digest('hex');
export const clientSig = (oid, pid, secret = CONFIG.keySecret) => createHmac('sha256', secret).update(`${oid}|${pid}`).digest('hex');
export function webhookReq(payload, { eventId = `evt_${randomBytes(6).toString('hex')}`, secret = CONFIG.webhookSecret, signature, method = 'POST' } = {}) {
  const rawBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers = new Headers({ 'x-razorpay-event-id': eventId });
  const s = signature === undefined ? sign(rawBody, secret) : signature;
  if (s !== null) headers.set('x-razorpay-signature', s);
  return { method, rawBody, headers, eventId };
}
export const paymentEvent = (event, { id, orderId, amount, currency = 'INR' }) => ({ event, payload: { payment: { entity: { id, order_id: orderId, amount, currency, status: event.split('.')[1] } } } });
