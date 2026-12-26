import { getCtx, json, errorResponse, readJson } from '../../lib/app.mjs';
import { createCheckout, HttpError } from '../../lib/orders.mjs';
import { userFromToken } from '../../lib/account.mjs';
import { readSessionToken } from '../../lib/auth.mjs';

export default async (req) => {
  try {
    const ctx = getCtx();
    if (!ctx.config.paymentsEnabled) throw new HttpError(503, 'payments_disabled');
    const body = await readJson(req, ctx.config);
    // Signed-in customers get the order linked to their account; guests check out exactly as before.
    let userId = null;
    try { userId = (await userFromToken(ctx, readSessionToken(req, ctx.config)))?.id ?? null; } catch { userId = null; }
    return json(200, await createCheckout(ctx, body, req.headers.get('idempotency-key'), userId));
  } catch (e) { return errorResponse(e); }
};
export const config = { path: '/api/checkout', rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
