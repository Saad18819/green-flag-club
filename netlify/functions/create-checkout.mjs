import { getCtx, json, errorResponse, readJson } from '../../lib/app.mjs';
import { createCheckout, HttpError } from '../../lib/orders.mjs';

export default async (req) => {
  try {
    const ctx = getCtx();
    if (!ctx.config.paymentsEnabled) throw new HttpError(503, 'payments_disabled');
    const body = await readJson(req, ctx.config);
    return json(200, await createCheckout(ctx, body, req.headers.get('idempotency-key')));
  } catch (e) { return errorResponse(e); }
};
export const config = { path: '/api/checkout', rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
