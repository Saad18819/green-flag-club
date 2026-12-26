// Password hashing, session tokens, cookies and input rules for customer accounts. No third-party services.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './orders.mjs';

const scryptAsync = promisify(scrypt);
const N = 16384, R = 8, P = 1, KEYLEN = 64;
export const SESSION_DAYS = 30;
const COMMON = new Set(['password', 'password1', 'password12', 'password123', 'passw0rd123', '1234567890', '12345678910', 'qwertyuiop', 'qwerty12345', 'iloveyou123', 'welcome123', 'abcdefghij', 'letmein1234', 'admin12345', '0123456789', 'greenflag123', 'greenflagsociety']);

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pw, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export async function verifyPassword(pw, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return got.length === want.length && timingSafeEqual(got, want);
}
let dummy; // verifying against this when an email is unknown keeps login timing the same either way
export async function burnPasswordCheck(pw) { dummy ??= await hashPassword('not-a-real-password'); await verifyPassword(pw, dummy); }

export function normEmail(raw) {
  const e = typeof raw === 'string' ? raw.trim() : '';
  if (e.length < 5 || e.length > 254 || !/^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/.test(e)) throw new HttpError(400, 'invalid_email', 'Enter a valid email address');
  return { email: e, norm: e.toLowerCase() };
}
export function checkPassword(pw, emailNorm) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'weak_password', 'Use at least 10 characters');
  if (pw.length > 128) throw new HttpError(400, 'weak_password', 'Use at most 128 characters');
  if (COMMON.has(pw.toLowerCase()) || pw.toLowerCase() === emailNorm || /^(.)\1+$/.test(pw)) throw new HttpError(400, 'weak_password', 'That password is too easy to guess');
}

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (t) => createHash('sha256').update(String(t)).digest('hex');
export const keyHash = (v) => createHash('sha256').update(`attempt:${String(v).toLowerCase()}`).digest('hex');

const cookieName = (config) => (config.siteUrl.startsWith('https://') ? '__Host-gfs' : 'gfs');
export function sessionCookie(config, token, { clear = false } = {}) {
  const secure = config.siteUrl.startsWith('https://');
  const maxAge = clear ? 0 : SESSION_DAYS * 86400;
  return `${cookieName(config)}=${clear ? '' : token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export function readSessionToken(req, config) {
  const raw = req.headers.get('cookie') ?? '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    if (part.slice(0, i).trim() === cookieName(config)) { const v = part.slice(i + 1).trim(); return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null; }
  }
  return null;
}

const clean = (v, max, { required = false, label = 'field' } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw new HttpError(400, 'invalid_field', `${label} is required`); return null; }
  if (typeof v !== 'string') throw new HttpError(400, 'invalid_field', `${label} must be text`);
  const t = v.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (!t) { if (required) throw new HttpError(400, 'invalid_field', `${label} is required`); return null; }
  if (t.length > max) throw new HttpError(400, 'invalid_field', `${label} is too long`);
  return t;
};
export function cleanProfile(b, { nameRequired = true } = {}) {
  const whatsapp = clean(b.whatsapp, 10, { label: 'WhatsApp number' });
  if (whatsapp && !/^[6-9][0-9]{9}$/.test(whatsapp)) throw new HttpError(400, 'invalid_whatsapp', 'Enter a 10 digit Indian mobile number');
  const pincode = clean(b.pincode, 6, { label: 'Pincode' });
  if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) throw new HttpError(400, 'invalid_pincode', 'Enter a 6 digit pincode');
  return { name: clean(b.name, 80, { required: nameRequired, label: 'Name' }), whatsapp, address: clean(b.address, 400, { label: 'Address' }), pincode, her_name: clean(b.her_name, 60, { label: 'Her name' }), her_notes: clean(b.her_notes, 500, { label: 'Notes about her' }) };
}
