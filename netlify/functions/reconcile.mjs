import { getCtx } from '../../lib/app.mjs';
import { reconcile } from '../../lib/reconcile.mjs';
import { log } from '../../lib/log.mjs';

export default async () => {
  const { db, provider } = getCtx();
  const r = await reconcile({ db, provider });
  log('reconcile_done', { count: r.newDiscrepancies });
  if (r.newDiscrepancies > 0) console.error(JSON.stringify({ alert: 'payment_reconciliation_discrepancies', ...r })); // wire to your alerting
  return new Response('ok');
};
export const config = { schedule: '*/15 * * * *' };
