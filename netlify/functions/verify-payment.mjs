import { getCtx, json, errorResponse, readJson } from '../../lib/app.mjs';
import { verifyClientPayment } from '../../lib/orders.mjs';

export default async (req) => {
  try {
    const ctx = getCtx();
    return json(200, await verifyClientPayment(ctx, await readJson(req, ctx.config)));
  } catch (e) { return errorResponse(e); }
};
export const config = { path: '/api/verify-payment', rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
