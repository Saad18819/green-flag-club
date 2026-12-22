// Scheduled reconciliation. Reads provider truth, applies it through the same idempotent path as webhooks,
// records (never silently overwrites) anything that does not add up, and returns a report for alerting.
import { applyPaymentEvent, discrepancy } from './payments.mjs';

export async function reconcile({ db, provider }, { stuckMinutes = 5, lookbackHours = 48, now = new Date() } = {}) {
  const report = { checkedOrders: 0, repaired: 0, expired: 0, newDiscrepancies: 0 };
  const before = (await db.query('SELECT count(*)::int AS n FROM discrepancies')).rows[0].n;

  // 1. Attempts that never got a provider order (window A): adopt it if the provider has it.
  const orphans = (await db.query(`SELECT a.id, o.ref FROM payment_attempts a JOIN orders o ON o.id = a.order_id WHERE a.provider_order_id IS NULL AND o.status = 'pending_payment' AND o.created_at < now() - ($1 || ' minutes')::interval`, [String(stuckMinutes)])).rows;
  for (const r of orphans) {
    const po = await provider.findOrderByReceipt(r.ref);
    if (po) { await db.query(`UPDATE payment_attempts SET provider_order_id = $2, status = 'provider_order_created' WHERE id = $1 AND provider_order_id IS NULL`, [r.id, po.id]); report.repaired++; }
  }

  // 2. Pending orders: ask the provider what really happened and apply it.
  const pending = (await db.query(`SELECT a.provider_order_id FROM payment_attempts a JOIN orders o ON o.id = a.order_id WHERE a.provider_order_id IS NOT NULL AND o.status IN ('pending_payment','expired') AND o.created_at < now() - ($1 || ' minutes')::interval AND o.created_at > now() - ($2 || ' hours')::interval`, [String(stuckMinutes), String(lookbackHours)])).rows;
  for (const { provider_order_id: oid } of pending) {
    report.checkedOrders++;
    for (const p of await provider.fetchOrderPayments(oid)) {
      const status = { authorized: 'authorized', captured: 'captured', failed: 'failed' }[p.status];
      if (!status) continue;
      const res = await db.tx((q) => applyPaymentEvent(q, { providerOrderId: oid, providerPaymentId: p.id, status, amountPaise: p.amount, currency: p.currency }));
      if (res === 'paid') report.repaired++;
    }
  }

  // 3. Provider payments we have no local order for (e.g. payment captured while we were offline AND order lost).
  const to = Math.floor(now.getTime() / 1000), from = to - lookbackHours * 3600;
  for (let skip = 0; ; skip += 100) {
    const page = await provider.listPayments({ from, to, count: 100, skip });
    for (const p of page) {
      if (p.status !== 'captured') continue;
      const known = (await db.query('SELECT 1 FROM payment_attempts WHERE provider_order_id = $1', [p.order_id])).rows.length;
      if (!known) await db.tx((q) => discrepancy(q, 'unknown_provider_order', p.order_id ?? p.id, { payment: p.id }));
    }
    if (page.length < 100) break;
  }

  // 4. Expire unpaid quotes that have no money in flight.
  const ex = await db.query(`UPDATE orders SET status = 'expired' WHERE status = 'pending_payment' AND expires_at < now() - interval '1 hour' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = orders.id AND p.status IN ('authorized','captured')) RETURNING id`);
  report.expired = ex.rows.length;

  // 5. Local-only consistency: paid orders without fulfillment; captured payments on non-paid orders.
  await db.tx(async (q) => {
    for (const r of (await q(`SELECT o.ref FROM orders o LEFT JOIN fulfillment_records f ON f.order_id = o.id WHERE o.status = 'paid' AND f.id IS NULL`)).rows) await discrepancy(q, 'paid_without_fulfillment', r.ref);
    for (const r of (await q(`SELECT p.provider_payment_id AS pid, o.ref FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status = 'captured' AND o.status IN ('pending_payment','expired')`)).rows) await discrepancy(q, 'captured_but_unpaid', r.pid, { order: r.ref });
  });

  report.newDiscrepancies = (await db.query('SELECT count(*)::int AS n FROM discrepancies')).rows[0].n - before;
  return report;
}
