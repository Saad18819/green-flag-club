# Customer accounts

Email + password. No third-party service. Built on the same Neon Postgres as payments.

**Turn it on (once):** run `db/migrations/002_accounts.sql` in the Neon SQL Editor, then
`INSERT INTO schema_migrations(name) VALUES ('002_accounts.sql');`. No new environment variables.
Until the migration is run, `/api/account/*` returns an error and checkout still works as a guest
(checkout only looks up the session if a cookie is present; a failed lookup is treated as "guest").

## How it works
- Passwords: salted scrypt (N=16384). Only the hash is stored. 10 to 128 characters, common passwords refused.
- Sessions: random 32-byte token in an HttpOnly, SameSite=Lax cookie (`__Host-gfs`, Secure on https), 30 days.
  The database stores only the SHA-256 of the token. Logout and password change delete sessions.
- Login limits: 8 wrong tries per email or 40 per IP in 15 minutes locks that key for the window; 10 sign-ups per IP per hour.
  Plus Netlify's per-IP rate limit on `/api/account/*`.
- CSRF: every change is a JSON POST with an Origin check, plus SameSite=Lax.
- Orders placed while signed in are linked to the account (`orders.user_id`). History is always filtered by the signed-in user.
- Deleting an account removes the login and saved details; orders stay (financial records) but are detached.

## Known gaps (decide before launch)
- **No password reset and no email verification**: there is no email sender yet. Add Resend/Postmark/SES, then a reset-token flow.
  Until then a locked-out customer has to ask the founder.
- Sign-up says "account already exists" for a taken email (a small enumeration leak, limited by rate limits).
- Saved details are personal data (name, phone, address, her name and notes): add them to the privacy page and the deletion process.
- Refund and dispute statuses appear in history, but the founder has no admin view yet.
