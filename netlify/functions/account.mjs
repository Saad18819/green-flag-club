import { getCtx, json, errorResponse, readJson } from '../../lib/app.mjs';
import { HttpError } from '../../lib/orders.mjs';
import { signup, login, logout, userFromToken, updateProfile, changePassword, deleteAccount, listOrders, publicUser } from '../../lib/account.mjs';
import { readSessionToken, sessionCookie } from '../../lib/auth.mjs';

const withCookie = (res, cookie) => { res.headers.append('set-cookie', cookie); return res; };

export default async (req, context) => {
  try {
    const ctx = getCtx();
    const route = new URL(req.url).pathname.replace(/^\/api\/account\/?/, '').replace(/\/$/, '');
    const ip = context?.ip ?? req.headers.get('x-nf-client-connection-ip') ?? 'unknown';
    const token = readSessionToken(req, ctx.config);

    if (req.method === 'GET') {
      if (route === 'me') { const u = await userFromToken(ctx, token); return json(200, { user: u ? publicUser(u) : null }); }
      if (route === 'orders') { const u = await userFromToken(ctx, token); if (!u) throw new HttpError(401, 'not_signed_in'); return json(200, { orders: await listOrders(ctx, u) }); }
      throw new HttpError(404, 'not_found');
    }
    const body = await readJson(req, ctx.config, 4096);
    if (route === 'signup') { const r = await signup(ctx, body, ip); return withCookie(json(200, { user: r.user }), sessionCookie(ctx.config, r.token)); }
    if (route === 'login') { const r = await login(ctx, body, ip); return withCookie(json(200, { user: r.user }), sessionCookie(ctx.config, r.token)); }
    if (route === 'logout') { await logout(ctx, token); return withCookie(json(200, { ok: true }), sessionCookie(ctx.config, '', { clear: true })); }
    const u = await userFromToken(ctx, token);
    if (!u) throw new HttpError(401, 'not_signed_in');
    if (route === 'profile') return json(200, { user: await updateProfile(ctx, u, body) });
    if (route === 'password') { await changePassword(ctx, u, token, body); return json(200, { ok: true }); }
    if (route === 'delete') { await deleteAccount(ctx, u, body); return withCookie(json(200, { ok: true }), sessionCookie(ctx.config, '', { clear: true })); }
    throw new HttpError(404, 'not_found');
  } catch (e) { return errorResponse(e); }
};
export const config = { path: '/api/account/*', rateLimit: { windowLimit: 40, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
