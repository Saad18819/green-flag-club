import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { validatePaymentVerification } from 'razorpay/dist/utils/razorpay-utils.js';
import { validateOrderInput, priceOrder } from './pricing.mjs';
import { applyPaymentEvent } from './payments.mjs';

export class HttpError extends Error {
  constructor(status, code, message) { super(message ?? code); this.status = status; this.code = code; }
}
const QUOTE_MINUTES = 30;          // dev default: how long a priced order may be paid for
const MAX_PENDING_PER_NUMBER = 5;  // abuse backstop per WhatsApp number per hour

export const statusToken = (secret, orderId) => createHmac('sha256', secret).update(`status:${orderId}`).digest('base64url');
export function tokenValid(secret, orderId, token) {
  if (typeof token !== 'string') return false;
  const a = Buffer.from(statusToken(secret, orderId)), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
const fingerprint = (input, priced) => createHash('sha256').update(JSON.stringify([input.size, input.plan, [...input.items].sort(), input.comfort, input.pincode, input.whatsapp, input.customerName, input.address, input.note, input.nameTag, input.periodDue, priced.totalPaise])).digest('hex');

export async function createCheckout({ db, provider, config }, rawBody, idemKey, userId = null) {
  if (typeof idemKey !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(idemKey)) throw new HttpError(400, 'invalid_idempotency_key');
  const input = validateOrderInput(rawBody);
  const priced = priceOrder(input);
  const fp = fingerprint(input, priced);

  let order;
  for (let attempt = 0; attempt < 2 && !order; attempt++) {
    try {
      order = await db.tx(async (q) => {
        const ex = (await q('SELECT * FROM orders WHERE idempotency_key = $1', [idemKey])).rows[0];
        if (ex) {
          if (ex.request_fingerprint !== fp) throw new HttpError(409, 'idempotency_key_reused', 'Idempotency key was used with different parameters');
          return ex;
        }
        const pending = (await q(`SELECT count(*)::int AS n FROM orders WHERE whatsapp = $1 AND status = 'pending_payment' AND created_at > now() - interval '1 hour'`, [input.whatsapp])).rows[0].n;
        if (pending >= MAX_PENDING_PER_NUMBER) throw new HttpError(429, 'too_many_pending_orders');
        const ref = 'GFC-' + randomBytes(5).toString('hex').toUpperCase();
        // user_id is only written for signed-in customers, so guest checkout keeps working even before the accounts migration is applied.
        const cols = ['ref','subtotal_paise','tag_paise','shipping_paise','discount_paise','total_paise','snapshot','customer_name','whatsapp','address','pincode','period_due','note','name_tag','idempotency_key','request_fingerprint'];
        const vals = [ref, priced.subtotalPaise, priced.tagPaise, priced.shippingPaise, priced.discountPaise, priced.totalPaise, JSON.stringify(priced.snapshot), input.customerName, input.whatsapp, input.address, input.pincode, input.periodDue, input.note || null, input.nameTag || null, idemKey, fp];
        if (userId) { cols.push('user_id'); vals.push(userId); }
        const o = (await q(`INSERT INTO orders (${cols.join(', ')}, expires_at) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, now() + ($${cols.length + 1} || ' minutes')::interval) RETURNING *`, [...vals, String(QUOTE_MINUTES)])).rows[0];
        await q('INSERT INTO payment_attempts (order_id, amount_paise, currency) VALUES ($1,$2,$3)', [o.id, o.total_paise, o.currency]);
        return o;
      });
    } catch (e) {
      if (e?.code === '23505' && attempt === 0) continue; // concurrent same-key insert lost the race: re-read
      throw e;
    }
  }
  if (order.status !== 'pending_payment') throw new HttpError(409, 'order_not_payable', order.status);

  // Provider order creation happens under a row lock so concurrent retries of the same key cannot create two provider orders.
  const att = await db.tx(async (q) => {
    const a = (await q('SELECT * FROM payment_attempts WHERE order_id = $1 FOR UPDATE', [order.id])).rows[0];
    if (a.provider_order_id) return a;
    const fresh = (await q('SELECT (expires_at < now()) AS expired FROM orders WHERE id = $1', [order.id])).rows[0];
    if (fresh.expired) throw new HttpError(410, 'quote_expired', 'This quote expired; start a new checkout');
    // Window A: a previous attempt may have created the provider order but lost the response. Look before creating.
    let po = await provider.findOrderByReceipt(order.ref);
    if (!po) po = await provider.createOrder({ amount: order.total_paise, currency: order.currency, receipt: order.ref, notes: { order_ref: order.ref } });
    if (po.amount !== order.total_paise || po.currency !== order.currency) throw new HttpError(502, 'provider_amount_mismatch');
    await q(`UPDATE payment_attempts SET provider_order_id = $2, status = 'provider_order_created' WHERE id = $1`, [a.id, po.id]);
    return { ...a, provider_order_id: po.id };
  });

  return {
    order_ref: order.ref,
    status_token: statusToken(config.statusTokenSecret, order.id),
    razorpay: { key_id: config.keyId, order_id: att.provider_order_id, amount: order.total_paise, currency: order.currency },
    breakdown: { subtotal_paise: order.subtotal_paise, name_tag_paise: order.tag_paise, shipping_paise: order.shipping_paise, discount_paise: order.discount_paise, total_paise: order.total_paise },
  };
}

// Unknown ref and wrong token are indistinguishable (404): no order-existence oracle.
async function loadOwned({ db, config }, ref, token) {
  const o = typeof ref === 'string' && ref.length <= 32 ? (await db.query('SELECT * FROM orders WHERE ref = $1', [ref])).rows[0] : undefined;
  if (!o || !tokenValid(config.statusTokenSecret, o.id, token)) throw new HttpError(404, 'not_found');
  return o;
}

export async function orderStatus(ctx, ref, token) {
  const o = await loadOwned(ctx, ref, token);
  return { order_ref: o.ref, status: o.status, total_paise: o.total_paise, currency: o.currency, expired: o.status === 'pending_payment' && new Date(o.expires_at) < new Date() };
}

// The browser's success callback is a HINT only. We verify its signature, then ask the provider for the payment's
// real state and apply that. A forged or replayed callback cannot mark anything paid.
export async function verifyClientPayment({ db, provider, config }, body) {
  const { order_ref: ref, status_token: token, razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = body ?? {};
  const o = await loadOwned({ db, config }, ref, token);
  const att = (await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [o.id])).rows[0];
  if (![oid, pid, sig].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 128) || att?.provider_order_id !== oid) throw new HttpError(400, 'invalid_payment_reference');
  let ok = false;
  try { ok = validatePaymentVerification({ order_id: oid, payment_id: pid }, sig, config.keySecret) === true; } catch { ok = false; }
  if (!ok) throw new HttpError(400, 'invalid_signature');
  let payment;
  try { payment = await provider.fetchPayment(pid); } catch { return { status: 'pending_verification' }; } // webhook/reconciliation will settle it
  if (payment.order_id !== oid) throw new HttpError(400, 'invalid_payment_reference');
  const status = { authorized: 'authorized', captured: 'captured', failed: 'failed' }[payment.status];
  if (status) await db.tx((q) => applyPaymentEvent(q, { providerOrderId: oid, providerPaymentId: pid, status, amountPaise: payment.amount, currency: payment.currency }));
  const now = (await db.query('SELECT status FROM orders WHERE id = $1', [o.id])).rows[0];
  return { status: now.status === 'pending_payment' ? 'pending_verification' : now.status };
}
