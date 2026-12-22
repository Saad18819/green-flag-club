import { getCtx, json, errorResponse } from '../../lib/app.mjs';
import { handleWebhook } from '../../lib/webhook.mjs';

// Raw body is read as text and passed unparsed to signature verification. No CSRF/cookies apply to this endpoint;
// authenticity comes only from the HMAC signature (IP allow-listing is deliberately not relied on).
export default async (req) => {
  try {
    const { db, config } = getCtx();
    const rawBody = await req.text();
    const r = await handleWebhook({ db, config }, { method: req.method, rawBody, headers: req.headers });
    return json(r.status, r.body);
  } catch (e) { return errorResponse(e); } // 500 => Razorpay retries (backoff up to 24h)
};
export const config = { path: '/api/webhooks/razorpay' };
