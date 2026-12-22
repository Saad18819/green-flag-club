// The one place provider payment facts change local state. Called from webhooks, the client verify step and reconciliation.
// Always runs inside a transaction (q is the tx query function) and is idempotent.
import { canTransition } from './state.mjs';

export async function discrepancy(q, kind, ref, detail = {}) {
  await q('INSERT INTO discrepancies (kind, ref, detail) VALUES ($1,$2,$3) ON CONFLICT (kind, ref) DO NOTHING', [kind, String(ref), JSON.stringify(detail)]);
}
export async function audit(q, actor, action, entity, entityId, detail = {}) {
  await q('INSERT INTO audit_events (actor, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)', [actor, action, entity, String(entityId), JSON.stringify(detail)]);
}

// ev: { providerOrderId, providerPaymentId, status, amountPaise, currency }
export async function applyPaymentEvent(q, ev) {
  const att = (await q('SELECT * FROM payment_attempts WHERE provider_order_id = $1', [ev.providerOrderId])).rows[0];
  if (!att) { await discrepancy(q, 'unknown_provider_order', ev.providerOrderId, { payment: ev.providerPaymentId }); return 'ignored_unknown_order'; }
  const order = (await q('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [att.order_id])).rows[0];
  if (ev.amountPaise !== att.amount_paise || ev.currency !== att.currency) {
    await discrepancy(q, 'amount_mismatch', ev.providerPaymentId, { expected: att.amount_paise, got: ev.amountPaise, currency: ev.currency });
    return 'rejected_mismatch';
  }
  await q(`INSERT INTO payments (order_id, provider_payment_id, status, amount_paise, currency) VALUES ($1,$2,'created',$3,$4) ON CONFLICT (provider_payment_id) DO NOTHING`,
    [order.id, ev.providerPaymentId, ev.amountPaise, ev.currency]);
  const pay = (await q('SELECT * FROM payments WHERE provider_payment_id = $1 FOR UPDATE', [ev.providerPaymentId])).rows[0];
  if (pay.order_id !== order.id) { await discrepancy(q, 'payment_order_conflict', ev.providerPaymentId, {}); return 'rejected_conflict'; }
  if (pay.status === ev.status) return ev.status === 'captured' ? await onCaptured(q, order, pay) : 'noop_same_state';
  if (!canTransition(pay.status, ev.status)) return 'stale_ignored';
  await q('UPDATE payments SET status = $2, updated_at = now() WHERE id = $1', [pay.id, ev.status]);
  if (ev.status === 'captured') return onCaptured(q, order, pay);
  return 'applied';
}

async function onCaptured(q, order, pay) {
  if (order.status === 'pending_payment' || order.status === 'expired') {
    await q(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [order.id]);
    await q(`INSERT INTO fulfillment_records (order_id, fulfillment_key) VALUES ($1, $2) ON CONFLICT (order_id) DO NOTHING`, [order.id, `box:${order.id}`]);
    await q(`INSERT INTO outbox_jobs (type, dedupe_key, payload) VALUES ('order_confirmation', $1, $2) ON CONFLICT (dedupe_key) DO NOTHING`, [`confirm:${order.id}`, JSON.stringify({ order_id: order.id })]);
    if (order.status === 'expired') await audit(q, 'system', 'paid_after_expiry', 'order', order.id, { payment: pay.provider_payment_id });
    return 'paid';
  }
  if (order.status === 'paid') {
    const others = (await q(`SELECT count(*)::int AS n FROM payments WHERE order_id = $1 AND status IN ('captured','partially_refunded','refunded','disputed') AND id <> $2`, [order.id, pay.id])).rows[0].n;
    if (others > 0) { await discrepancy(q, 'duplicate_capture', pay.provider_payment_id, { order: order.ref }); return 'duplicate_capture_flagged'; }
    return 'already_paid';
  }
  await discrepancy(q, 'capture_on_closed_order', pay.provider_payment_id, { order: order.ref, status: order.status });
  return 'capture_on_closed_order_flagged';
}

// refund.processed: provider confirms money moved. Local state follows the provider, never the other way round.
export async function applyRefundProcessed(q, { providerPaymentId, providerRefundId, amountPaise }) {
  const pay = (await q('SELECT * FROM payments WHERE provider_payment_id = $1 FOR UPDATE', [providerPaymentId])).rows[0];
  if (!pay) { await discrepancy(q, 'refund_for_unknown_payment', providerRefundId, { payment: providerPaymentId }); return 'ignored_unknown_payment'; }
  const existing = (await q('SELECT * FROM refunds WHERE provider_refund_id = $1', [providerRefundId])).rows[0];
  if (existing) {
    if (existing.status === 'processed') return 'noop_same_state';
    await q(`UPDATE refunds SET status = 'processed', updated_at = now() WHERE id = $1`, [existing.id]);
  } else {
    const done = (await q(`SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds WHERE payment_id = $1 AND status = 'processed'`, [pay.id])).rows[0].s;
    if (done + amountPaise > pay.amount_paise) { await discrepancy(q, 'refund_exceeds_payment', providerRefundId, { payment: providerPaymentId }); return 'rejected_exceeds'; }
    await q(`INSERT INTO refunds (payment_id, amount_paise, status, provider_refund_id, idempotency_key, reason, actor) VALUES ($1,$2,'processed',$3,$4,'created at provider','provider_dashboard')`,
      [pay.id, amountPaise, providerRefundId, `provider:${providerRefundId}`]);
  }
  const total = (await q(`SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds WHERE payment_id = $1 AND status = 'processed'`, [pay.id])).rows[0].s;
  const full = total >= pay.amount_paise;
  if (pay.status !== 'disputed') await q('UPDATE payments SET refunded_paise = $2, status = $3, updated_at = now() WHERE id = $1', [pay.id, total, full ? 'refunded' : 'partially_refunded']);
  else await q('UPDATE payments SET refunded_paise = $2, updated_at = now() WHERE id = $1', [pay.id, total]);
  if (full) {
    await q(`UPDATE orders SET status = 'refunded' WHERE id = $1 AND status IN ('paid','disputed')`, [pay.order_id]);
    await q(`UPDATE fulfillment_records SET status = 'cancelled' WHERE order_id = $1 AND status = 'pending'`, [pay.order_id]);
  }
  return full ? 'refunded' : 'partially_refunded';
}

export async function applyRefundFailed(q, { providerRefundId }) {
  const r = await q(`UPDATE refunds SET status = 'failed', updated_at = now() WHERE provider_refund_id = $1 AND status <> 'processed' RETURNING id`, [providerRefundId]);
  if (r.rows.length) await discrepancy(q, 'refund_failed', providerRefundId, {});
  return r.rows.length ? 'refund_marked_failed' : 'noop';
}

export async function applyDispute(q, { providerPaymentId, disputeId }) {
  const pay = (await q('SELECT * FROM payments WHERE provider_payment_id = $1 FOR UPDATE', [providerPaymentId])).rows[0];
  if (!pay) { await discrepancy(q, 'dispute_for_unknown_payment', disputeId, { payment: providerPaymentId }); return 'ignored_unknown_payment'; }
  if (!canTransition(pay.status, 'disputed')) return pay.status === 'disputed' ? 'noop_same_state' : 'stale_ignored';
  await q(`UPDATE payments SET status = 'disputed', updated_at = now() WHERE id = $1`, [pay.id]);
  await q(`UPDATE orders SET status = 'disputed' WHERE id = $1 AND status = 'paid'`, [pay.order_id]);
  await discrepancy(q, 'dispute_opened', disputeId, { payment: providerPaymentId });
  return 'disputed';
}
