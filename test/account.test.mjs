import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, fakeProvider, CONFIG, validBody, idem } from './helpers.mjs';
import { signup, login, userFromToken, logout, updateProfile, changePassword, deleteAccount, listOrders } from '../lib/account.mjs';
import { hashPassword, verifyPassword, readSessionToken, sessionCookie, tokenHash } from '../lib/auth.mjs';
import { createCheckout } from '../lib/orders.mjs';

const mk = async () => ({ db: await freshDb(), provider: fakeProvider(), config: CONFIG });
const code = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code ?? e.message; } };
const PW = 'correct horse battery';

test('password hashing: salted scrypt, verifies, rejects wrong, never stores plain text', async () => {
  const a = await hashPassword(PW), b = await hashPassword(PW);
  assert.notEqual(a, b); assert.ok(a.startsWith('scrypt$')); assert.ok(!a.includes(PW));
  assert.equal(await verifyPassword(PW, a), true); assert.equal(await verifyPassword('wrong password!', a), false);
  assert.equal(await verifyPassword(PW, 'garbage'), false);
});

test('signup: creates user + session; token stored only as a hash; duplicates and weak passwords rejected', async () => {
  const ctx = await mk();
  const r = await signup(ctx, { email: 'Saad@Example.com ', password: PW, name: 'Saad', whatsapp: '9876543210' }, '1.1.1.1');
  assert.equal(r.user.email, 'Saad@Example.com'); assert.ok(r.token.length === 43);
  const rows = (await ctx.db.query('SELECT token_hash FROM user_sessions')).rows;
  assert.equal(rows[0].token_hash, tokenHash(r.token)); assert.notEqual(rows[0].token_hash, r.token);
  assert.equal((await userFromToken(ctx, r.token)).email_norm, 'saad@example.com');
  assert.equal(await code(signup(ctx, { email: 'saad@example.com', password: PW, name: 'X' }, '1.1.1.1')), 'account_exists');
  assert.equal(await code(signup(ctx, { email: 'b@example.com', password: 'short', name: 'X' }, '1.1.1.1')), 'weak_password');
  assert.equal(await code(signup(ctx, { email: 'b@example.com', password: 'password123', name: 'X' }, '1.1.1.1')), 'weak_password');
  assert.equal(await code(signup(ctx, { email: 'not-an-email', password: PW, name: 'X' }, '1.1.1.1')), 'invalid_email');
  assert.equal(await code(signup(ctx, { email: 'c@example.com', password: PW, name: '' }, '1.1.1.1')), 'invalid_field');
  assert.equal(await code(signup(ctx, { email: 'c@example.com', password: PW, name: 'X', whatsapp: '12345' }, '1.1.1.1')), 'invalid_whatsapp');
});

test('login: right password works, wrong/unknown give the same error, 8 failures lock that email for 15 minutes', async () => {
  const ctx = await mk(); await signup(ctx, { email: 'a@example.com', password: PW, name: 'A' }, '2.2.2.2');
  assert.ok((await login(ctx, { email: 'A@example.com', password: PW }, '2.2.2.2')).token);
  assert.equal(await code(login(ctx, { email: 'a@example.com', password: 'wrong wrong wrong' }, '3.3.3.3')), 'invalid_credentials');
  assert.equal(await code(login(ctx, { email: 'nobody@example.com', password: 'wrong wrong wrong' }, '3.3.3.3')), 'invalid_credentials');
  for (let i = 0; i < 7; i++) await code(login(ctx, { email: 'a@example.com', password: 'wrong wrong wrong' }, `9.9.9.${i}`));
  assert.equal(await code(login(ctx, { email: 'a@example.com', password: PW }, '4.4.4.4')), 'too_many_attempts', 'even the right password is refused while locked');
});

test('signup is rate limited per IP', async () => {
  const ctx = await mk();
  for (let i = 0; i < 10; i++) await signup(ctx, { email: `u${i}@example.com`, password: PW, name: 'U' }, '5.5.5.5');
  assert.equal(await code(signup(ctx, { email: 'u99@example.com', password: PW, name: 'U' }, '5.5.5.5')), 'too_many_attempts');
});

test('logout and expiry end the session; expired sessions are refused', async () => {
  const ctx = await mk(); const r = await signup(ctx, { email: 'a@example.com', password: PW, name: 'A' }, '1.1.1.1');
  await logout(ctx, r.token); assert.equal(await userFromToken(ctx, r.token), null);
  const r2 = await login(ctx, { email: 'a@example.com', password: PW }, '1.1.1.1');
  await ctx.db.query(`UPDATE user_sessions SET expires_at = now() - interval '1 minute'`);
  assert.equal(await userFromToken(ctx, r2.token), null);
  assert.equal(await userFromToken(ctx, 'x'.repeat(43)), null); assert.equal(await userFromToken(ctx, null), null);
});

test('cookie: HttpOnly, SameSite, Secure + __Host- prefix on https; parser ignores junk', () => {
  const prod = { siteUrl: 'https://example.netlify.app' };
  const c = sessionCookie(prod, 'a'.repeat(43));
  assert.match(c, /^__Host-gfs=a{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  assert.match(sessionCookie(prod, '', { clear: true }), /Max-Age=0/);
  const req = new Request('http://x', { headers: { cookie: `other=1; __Host-gfs=${'b'.repeat(43)}` } });
  assert.equal(readSessionToken(req, prod), 'b'.repeat(43));
  assert.equal(readSessionToken(new Request('http://x', { headers: { cookie: '__Host-gfs=short' } }), prod), null);
  assert.ok(!sessionCookie(CONFIG, 'a'.repeat(43)).includes('Secure'), 'plain http dev has no Secure flag');
});

test('profile saves; change password signs out other sessions; delete account detaches orders but keeps them', async () => {
  const ctx = await mk(); const r = await signup(ctx, { email: 'a@example.com', password: PW, name: 'A' }, '1.1.1.1');
  const other = await login(ctx, { email: 'a@example.com', password: PW }, '1.1.1.1');
  let u = await userFromToken(ctx, r.token);
  const p = await updateProfile(ctx, u, { name: 'Saad K', whatsapp: '9876543210', address: '1 Test Road', pincode: '400001', her_name: 'Ananya', her_notes: 'loves mango' });
  assert.equal(p.her_name, 'Ananya'); assert.equal(p.pincode, '400001');
  assert.equal(await code(updateProfile(ctx, u, { name: 'S', pincode: '12' })), 'invalid_pincode');
  assert.equal(await code(changePassword(ctx, u, r.token, { current: 'nope nope nope', next: 'another long pass' })), 'invalid_credentials');
  await changePassword(ctx, u, r.token, { current: PW, next: 'another long pass' });
  assert.ok(await userFromToken(ctx, r.token)); assert.equal(await userFromToken(ctx, other.token), null);
  assert.equal(await code(login(ctx, { email: 'a@example.com', password: PW }, '1.1.1.1')), 'invalid_credentials');
  // order linked to the account, then account deleted
  const o = await createCheckout(ctx, validBody(), idem(), u.id);
  u = await userFromToken(ctx, r.token);
  assert.equal(await code(deleteAccount(ctx, u, { password: 'wrong wrong wrong' })), 'invalid_credentials');
  await deleteAccount(ctx, u, { password: 'another long pass' });
  assert.equal(await userFromToken(ctx, r.token), null);
  const kept = (await ctx.db.query('SELECT ref, user_id FROM orders WHERE ref = $1', [o.order_ref])).rows[0];
  assert.ok(kept); assert.equal(kept.user_id, null);
});

test('order history: linked at checkout, isolated per customer, guests unaffected, reorder data present', async () => {
  const ctx = await mk();
  const a = await signup(ctx, { email: 'a@example.com', password: PW, name: 'A' }, '1.1.1.1'), b = await signup(ctx, { email: 'b@example.com', password: PW, name: 'B' }, '1.1.1.2');
  const ua = await userFromToken(ctx, a.token), ub = await userFromToken(ctx, b.token);
  const body = validBody();
  const oa = await createCheckout(ctx, body, idem(), ua.id);
  await createCheckout(ctx, validBody({ whatsapp: '9123456780' }), idem(), null); // guest
  const la = await listOrders(ctx, ua), lb = await listOrders(ctx, ub);
  assert.equal(la.length, 1); assert.equal(la[0].ref, oa.order_ref); assert.equal(lb.length, 0);
  assert.equal(la[0].status, 'pending_payment'); assert.equal(la[0].tier, 'TIER_5');
  assert.deepEqual(la[0].items.map((i) => i.id).sort(), [...body.items].sort()); assert.equal(la[0].comfort, 'patch');
  assert.equal(la[0].breakdown.total_paise, oa.breakdown.total_paise); assert.equal(la[0].delivery.pincode, '400001');
  assert.ok(!JSON.stringify(la).includes('idempotency') && !JSON.stringify(la).includes('fingerprint'));
  await ctx.db.query(`UPDATE orders SET expires_at = now() - interval '1 minute'`);
  assert.equal((await listOrders(ctx, ua))[0].status, 'expired');
});

test('guest checkout still works if the accounts migration has not been applied yet', async () => {
  const { PGlite } = await import('@electric-sql/pglite'); const { readFileSync } = await import('node:fs'); const { pgliteDb } = await import('../lib/db.mjs');
  const lite = new PGlite(); await lite.exec(readFileSync(new URL('../db/migrations/001_payments.sql', import.meta.url), 'utf8'));
  const ctx = { db: pgliteDb(lite), provider: fakeProvider(), config: CONFIG };
  const o = await createCheckout(ctx, validBody(), idem(), null);
  assert.ok(o.order_ref.startsWith('GFC-'));
});
