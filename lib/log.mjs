// Structured logs with an allowlist of safe fields. Never pass payloads, signatures, tokens or customer data.
const SAFE = new Set(['evt', 'order_ref', 'provider_order_id', 'provider_payment_id', 'provider_event_id', 'event_type', 'outcome', 'status', 'code', 'ms', 'count']);
export function log(evt, fields = {}) {
  const out = { t: new Date().toISOString(), evt };
  for (const [k, v] of Object.entries(fields)) if (SAFE.has(k)) out[k] = typeof v === 'string' ? v.slice(0, 80) : v;
  console.log(JSON.stringify(out));
}
