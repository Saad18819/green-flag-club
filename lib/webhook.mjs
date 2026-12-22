// Razorpay webhook handler. Returns { status, body }. Persisted + processed in ONE transaction, so a crash at any
// point either rolls everything back (provider retries, we reprocess) or commits event + effects + "processed" together.
import { validateWebhookSignature } from 'razorpay/dist/utils/razorpay-utils.js';
import { applyPaymentEvent, applyRefundProcessed, applyRefundFailed, applyDispute } from './payments.mjs';
import { log } from './log.mjs';

export const MAX_WEBHOOK_BYTES = 64 * 1024;
const PAYMENT_STATUS = { 'payment.authorized': 'authorized', 'payment.captured': 'captured', 'payment.failed': 'failed', 'order.paid': 'captured' };

export function verifySignature(rawBody, signature, secret) {
  if (!signature || typeof signature !== 'string') return false;
  try { return validateWebhookSignature(rawBody, signature, secret) === true; } catch { return false; }
}

export async function handleWebhook({ db, config }, { method, rawBody, headers }) {
  if (method !== 'POST') return { status: 405, body: { error: 'method_not_allowed' } };
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_WEBHOOK_BYTES) return { status: 413, body: { error: 'too_large' } };
  const sig = headers.get('x-razorpay-signature');
  if (!verifySignature(rawBody, sig, config.webhookSecret)) { log('webhook_rejected', { code: 'bad_signature' }); return { status: 401, body: { error: 'invalid_signature' } }; }
  const eventId = headers.get('x-razorpay-event-id');
  if (!eventId || eventId.length > 128) return { status: 400, body: { error: 'missing_event_id' } };
  let payload;
  try { payload = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'bad_json' } }; }
  const type = typeof payload?.event === 'string' ? payload.event : '';
  if (config.accountId && payload.account_id && payload.account_id !== config.accountId) {
    log('webhook_rejected', { code: 'wrong_account', provider_event_id: eventId });
    return { status: 200, body: { ok: true, ignored: 'wrong_account' } }; // 2xx: retrying will never help
  }
  const pay = payload.payload?.payment?.entity, ord = payload.payload?.order?.entity, ref = payload.payload?.refund?.entity, dis = payload.payload?.dispute?.entity;
  const providerPaymentId = pay?.id ?? ref?.payment_id ?? dis?.payment_id ?? null;
  const providerOrderId = pay?.order_id ?? ord?.id ?? null;

  const outcome = await db.tx(async (q) => {
    const ins = await q(`INSERT INTO webhook_events (provider_event_id, event_type, provider_order_id, provider_payment_id) VALUES ($1,$2,$3,$4) ON CONFLICT (provider_event_id) DO NOTHING RETURNING provider_event_id`,
      [eventId, type.slice(0, 64), providerOrderId, providerPaymentId]);
    if (!ins.rows.length) {
      const prev = (await q('SELECT processed_at FROM webhook_events WHERE provider_event_id = $1 FOR UPDATE', [eventId])).rows[0];
      if (prev?.processed_at) return 'duplicate_suppressed';
    }
    let result = 'unhandled_type';
    if (PAYMENT_STATUS[type]) {
      if (!pay?.id || !pay.order_id || !Number.isSafeInteger(pay.amount) || typeof pay.currency !== 'string') result = 'malformed_ignored';
      else result = await applyPaymentEvent(q, { providerOrderId: pay.order_id, providerPaymentId: pay.id, status: PAYMENT_STATUS[type], amountPaise: pay.amount, currency: pay.currency });
    } else if (type === 'refund.processed') {
      result = (ref?.id && ref.payment_id && Number.isSafeInteger(ref.amount)) ? await applyRefundProcessed(q, { providerPaymentId: ref.payment_id, providerRefundId: ref.id, amountPaise: ref.amount }) : 'malformed_ignored';
    } else if (type === 'refund.failed') {
      result = ref?.id ? await applyRefundFailed(q, { providerRefundId: ref.id }) : 'malformed_ignored';
    } else if (type === 'payment.dispute.created') {
      result = (dis?.id && dis.payment_id) ? await applyDispute(q, { providerPaymentId: dis.payment_id, disputeId: dis.id }) : 'malformed_ignored';
    }
    await q(`UPDATE webhook_events SET processed_at = now(), outcome = $2 WHERE provider_event_id = $1`, [eventId, result]);
    return result;
  });
  log('webhook_processed', { provider_event_id: eventId, event_type: type, outcome });
  return { status: 200, body: { ok: true } };
}
