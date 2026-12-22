// Refunds are server-side only, need an actor, are idempotent, and never exceed the captured amount.
// A refund is NOT "done" until the provider's refund.processed webhook arrives (see payments.applyRefundProcessed).
import { HttpError } from './orders.mjs';
import { audit } from './payments.mjs';

export async function requestRefund({ db, provider }, { paymentId, amountPaise, reason, actor, idempotencyKey }) {
  if (!actor || !reason || !/^[A-Za-z0-9_-]{16,64}$/.test(idempotencyKey ?? '')) throw new HttpError(400, 'invalid_refund_request');
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new HttpError(422, 'invalid_amount');
  const row = await db.tx(async (q) => {
    const pay = (await q('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId])).rows[0]; // serialises concurrent refunds
    if (!pay) throw new HttpError(404, 'not_found');
    const ex = (await q('SELECT * FROM refunds WHERE idempotency_key = $1', [idempotencyKey])).rows[0];
    if (ex) {
      if (ex.payment_id !== pay.id || ex.amount_paise !== amountPaise) throw new HttpError(409, 'idempotency_key_reused');
      return { refund: ex, pay };
    }
    if (!['captured', 'partially_refunded'].includes(pay.status)) throw new HttpError(409, 'payment_not_refundable', pay.status);
    const reserved = (await q(`SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds WHERE payment_id = $1 AND status IN ('requested','pending','processed')`, [pay.id])).rows[0].s;
    if (amountPaise > pay.amount_paise - reserved) throw new HttpError(422, 'exceeds_refundable_balance');
    const r = (await q(`INSERT INTO refunds (payment_id, amount_paise, idempotency_key, reason, actor) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [pay.id, amountPaise, idempotencyKey, String(reason).slice(0, 200), actor])).rows[0];
    await audit(q, actor, 'refund_requested', 'payment', pay.id, { refund: r.id, amount_paise: amountPaise });
    return { refund: r, pay };
  });
  if (row.refund.provider_refund_id) return row.refund;
  // Window G: provider may have accepted an earlier call whose response we lost. Look before creating.
  let pr = await provider.findRefundByKey(row.pay.provider_payment_id, idempotencyKey);
  if (!pr) pr = await provider.createRefund(row.pay.provider_payment_id, { amount: amountPaise, speed: 'normal', notes: { refund_key: idempotencyKey } });
  await db.query(`UPDATE refunds SET provider_refund_id = $2, status = CASE WHEN status = 'processed' THEN status ELSE 'pending' END, updated_at = now() WHERE id = $1`, [row.refund.id, pr.id]);
  return (await db.query('SELECT * FROM refunds WHERE id = $1', [row.refund.id])).rows[0];
}
