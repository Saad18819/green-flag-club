# Release checklist (nothing below has been done; `[ ]` = open)

- [ ] Razorpay account approved; live keys created; auto-capture on; webhook added with the correct events and a live-only secret
- [ ] Live secrets only in Netlify production context (not in repo, not in deploy previews); `PAYMENTS_LIVE_AUTHORIZED` set deliberately by the release owner
- [ ] `RAZORPAY_ACCOUNT_ID` set in production
- [ ] HTTPS only; HSTS present (already in `netlify.toml`)
- [ ] Database backups enabled and a restore actually tested; migrations reviewed; `npm run migrate` run against staging first
- [ ] CSP / Permissions-Policy updated for Razorpay Checkout and verified in a real browser on staging
- [ ] Netlify `rateLimit` config verified on a deploy preview
- [ ] Front end wired: Pay button disabled while pending, pending/failed/cancelled/expired/success states, bounded polling, no offline replay, no caching of checkout responses
- [ ] Full sandbox run on staging: success, decline, cancel, 3-D Secure/authentication, pending UPI, refresh after paying, forged return data, refund (sandbox only)
- [ ] Webhook delivered from Razorpay test mode and observed end to end
- [ ] Reconciliation scheduled and its alert line wired to a pager/email with a named owner
- [ ] Alerts: webhook 5xx, queue/outbox backlog, `discrepancies` unresolved, stuck payments
- [ ] Outbox worker implemented (confirmation message/email sending is NOT built; jobs are only queued)
- [ ] CI: lint, tests (`npm run test:all`), dependency scan, secret scan; PR review required for payment code; production deploy permission separated
- [ ] Privacy notice, refund/cancellation terms and tax/invoice approach reviewed by qualified people
- [ ] Rollback plan: disable `PAYMENTS_ENABLED`, redeploy previous build; schema is additive so no schema rollback needed
- [ ] Explicit written release authorization. No real charge to be made for testing without separate approval.
