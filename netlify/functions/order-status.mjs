import { getCtx, json, errorResponse } from '../../lib/app.mjs';
import { orderStatus, HttpError } from '../../lib/orders.mjs';

export default async (req) => {
  try {
    if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
    const u = new URL(req.url);
    return json(200, await orderStatus(getCtx(), u.searchParams.get('ref'), req.headers.get('x-status-token')));
  } catch (e) { return errorResponse(e); }
};
export const config = { path: '/api/order-status', rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
