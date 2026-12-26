// Account service: sign up, sign in, sessions, profile, order history. Every query is parameterised; every read of an
// order is scoped by user_id so one customer can never see another's orders.
import { HttpError } from './orders.mjs';
import { hashPassword, verifyPassword, burnPasswordCheck, normEmail, checkPassword, newToken, tokenHash, keyHash, cleanProfile, SESSION_DAYS } from './auth.mjs';

const LOGIN_FAILS_PER_EMAIL = 8, LOGIN_FAILS_PER_IP = 40, SIGNUPS_PER_IP = 10;
export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, whatsapp: u.whatsapp ?? '', address: u.address ?? '', pincode: (u.pincode ?? '').trim(), her_name: u.her_name ?? '', her_notes: u.her_notes ?? '' });

async function tooMany(db, kind, key, limit, minutes, onlyFails = true) {
  const n = (await db.query(`SELECT count(*)::int AS n FROM auth_attempts WHERE kind = $1 AND key_hash = $2 AND created_at > now() - ($3 || ' minutes')::interval ${onlyFails ? 'AND ok = false' : ''}`, [kind, keyHash(key), String(minutes)])).rows[0].n;
  return n >= limit;
}
const note = (db, kind, key, ok) => db.query('INSERT INTO auth_attempts (kind, key_hash, ok) VALUES ($1,$2,$3)', [kind, keyHash(key), ok]);

async function startSession(db, userId) {
  const token = newToken();
  await db.query(`INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES ($1,$2, now() + ($3 || ' days')::interval)`, [userId, tokenHash(token), String(SESSION_DAYS)]);
  db.query(`DELETE FROM user_sessions WHERE expires_at < now() - interval '1 day'`).catch(() => {}); // housekeeping, best effort
  db.query(`DELETE FROM auth_attempts WHERE created_at < now() - interval '2 days'`).catch(() => {});
  return token;
}

export async function signup({ db }, body, ip) {
  const { email, norm } = normEmail(body?.email);
  checkPassword(body?.password, norm);
  const prof = cleanProfile({ name: body?.name, whatsapp: body?.whatsapp });
  if (await tooMany(db, 'signup', ip, SIGNUPS_PER_IP, 60, false)) throw new HttpError(429, 'too_many_attempts', 'Too many sign-ups from here. Try again in an hour.');
  await note(db, 'signup', ip, true);
  const hash = await hashPassword(body.password);
  let user;
  try {
    user = (await db.query(`INSERT INTO users (email, email_norm, password_hash, name, whatsapp) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [email, norm, hash, prof.name, prof.whatsapp])).rows[0];
  } catch (e) { if (e?.code === '23505') throw new HttpError(409, 'account_exists', 'There is already an account with this email. Sign in instead.'); throw e; }
  return { user: publicUser(user), token: await startSession(db, user.id) };
}

export async function login({ db }, body, ip) {
  const { norm } = normEmail(body?.email);
  const pw = typeof body?.password === 'string' ? body.password.slice(0, 128) : '';
  if (await tooMany(db, 'login', norm, LOGIN_FAILS_PER_EMAIL, 15) || await tooMany(db, 'login', ip, LOGIN_FAILS_PER_IP, 15)) throw new HttpError(429, 'too_many_attempts', 'Too many tries. Wait 15 minutes and try again.');
  const u = (await db.query('SELECT * FROM users WHERE email_norm = $1', [norm])).rows[0];
  const ok = u ? await verifyPassword(pw, u.password_hash) : (await burnPasswordCheck(pw), false);
  if (!ok) { await note(db, 'login', norm, false); await note(db, 'login', ip, false); throw new HttpError(401, 'invalid_credentials', 'Email or password is not right'); }
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]);
  return { user: publicUser(u), token: await startSession(db, u.id) };
}

export async function userFromToken({ db }, token) {
  if (!token) return null;
  const r = (await db.query(`SELECT u.* FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, [tokenHash(token)])).rows[0];
  return r ?? null;
}
export const logout = ({ db }, token) => token ? db.query('DELETE FROM user_sessions WHERE token_hash = $1', [tokenHash(token)]) : null;

export async function updateProfile({ db }, user, body) {
  const p = cleanProfile(body ?? {});
  const r = (await db.query(`UPDATE users SET name=$2, whatsapp=$3, address=$4, pincode=$5, her_name=$6, her_notes=$7, updated_at=now() WHERE id=$1 RETURNING *`, [user.id, p.name, p.whatsapp, p.address, p.pincode, p.her_name, p.her_notes])).rows[0];
  return publicUser(r);
}

export async function changePassword({ db }, user, token, body) {
  if (!(await verifyPassword(String(body?.current ?? '').slice(0, 128), user.password_hash))) throw new HttpError(401, 'invalid_credentials', 'Your current password is not right');
  checkPassword(body?.next, user.email_norm);
  const hash = await hashPassword(body.next);
  await db.tx(async (q) => {
    await q('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [user.id, hash]);
    await q('DELETE FROM user_sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, tokenHash(token)]); // sign out everywhere else
  });
}

export async function deleteAccount({ db }, user, body) {
  if (!(await verifyPassword(String(body?.password ?? '').slice(0, 128), user.password_hash))) throw new HttpError(401, 'invalid_credentials', 'Your password is not right');
  await db.query('DELETE FROM users WHERE id = $1', [user.id]); // sessions cascade; orders stay, detached (SET NULL)
}

// Order history. Only this user's orders; includes what the bill and the "order again" button need.
export async function listOrders({ db }, user) {
  const rows = (await db.query(`SELECT ref, status, created_at, paid_at, expires_at, subtotal_paise, tag_paise, shipping_paise, discount_paise, total_paise, snapshot, customer_name, address, pincode, note, name_tag, whatsapp
    FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [user.id])).rows;
  return rows.map((o) => {
    const snap = typeof o.snapshot === 'string' ? JSON.parse(o.snapshot) : o.snapshot;
    const expired = o.status === 'pending_payment' && new Date(o.expires_at) < new Date();
    return {
      ref: o.ref, status: expired ? 'expired' : o.status, created_at: o.created_at, paid_at: o.paid_at,
      box: snap.tier.name, tier: snap.tier.code, items: snap.lines.map((l) => ({ id: l.id, name: l.name })), comfort: snap.comfort,
      breakdown: { subtotal_paise: o.subtotal_paise, name_tag_paise: o.tag_paise, shipping_paise: o.shipping_paise, discount_paise: o.discount_paise, total_paise: o.total_paise },
      delivery: { name: o.customer_name, address: o.address, pincode: String(o.pincode).trim(), whatsapp: o.whatsapp }, note: o.note, name_tag: o.name_tag,
    };
  });
}
