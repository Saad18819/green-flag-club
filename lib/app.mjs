// Lazy singletons + HTTP helpers shared by the Netlify Functions. Config problems throw at first use (fail fast).
import { loadConfig } from './config.mjs';
import { pgDb } from './db.mjs';
import { razorpayProvider } from './provider.mjs';
import { HttpError } from './orders.mjs';
import { ValidationError } from './pricing.mjs';
import { log } from './log.mjs';

let ctx;
export function getCtx() {
  if (!ctx) { const config = loadConfig(); ctx = { config, db: pgDb(config.databaseUrl), provider: razorpayProvider(config) }; }
  return ctx;
}
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: HEADERS });

export function errorResponse(e) {
  if (e instanceof HttpError || e instanceof ValidationError) return json(e.status, { error: e.code, message: e.status < 500 ? e.message : undefined });
  log('unhandled_error', { code: e?.code ?? e?.name ?? 'unknown' }); // never log message/stack contents that could carry payload data
  return json(500, { error: 'internal_error' });
}

// Browser-facing JSON endpoints: JSON content type (forces CORS preflight cross-origin), same-origin Origin check, small body.
export async function readJson(req, config, maxBytes = 8192) {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const origin = req.headers.get('origin');
  if (origin && origin !== config.siteUrl) throw new HttpError(403, 'bad_origin');
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type');
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) throw new HttpError(413, 'too_large');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'bad_json'); }
}
