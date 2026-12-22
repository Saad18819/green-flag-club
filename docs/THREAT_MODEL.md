# Threat model and the test that verifies each

Tests live in `test/*.test.mjs` (PGlite = real Postgres engine, single connection) and `test/pg-real.spec.mjs` (real multi-connection Postgres). "Gap" means no automated test exists.

| Threat | Mitigation | Test |
|---|---|---|
| Price changed in dev tools | Totals never read from request; server re-prices from catalogue | pricing: "client-supplied money fields are ignored"; payments: "server prices the order..." |
| Quantity / product id changed; negative, zero, huge, fractional quantity | No quantity field: box size is an enum and item list must match the tier exactly; ids checked against catalogue; duplicates rejected; `__proto__` safe | pricing: "tampering with size, plan, items, comfort, quantity is rejected" |
| Currency changed | Currency fixed to INR server-side and by DB CHECK; provider events with other currency rejected | payments: "amount or currency mismatch is recorded and NOT treated as paid" |
| Coupon reuse | **N/A: no coupons or discounts in this build** (open business decision) | - |
| Access another user's order | Per-order HMAC token; unknown ref and wrong token are identical 404 | payments: "order status: owner sees status; other user..." |
| Checkout without authentication | Guest checkout by design (no accounts). Abuse limited by rate limit (**UNVERIFIED config**), per-number pending cap, validation | payments: "too many pending orders are throttled". Gap: HTTP-level rate limit |
| Visit success URL without paying | Success page grants nothing; status comes from DB | payments: "success redirect with a valid signature but unpaid at provider does NOT mark paid" |
| Fake payment id | Client signature verified, then payment fetched from Razorpay and bound to the order | payments: "fake payment id...", "forged signature, wrong order id and bad token", "defence in depth..." |
| Forged webhook | HMAC on raw body, SDK verification | payments: "missing, invalid, wrong-secret and tampered-body signatures are rejected" |
| Replayed webhook / duplicate delivery | Event-id unique key, idempotent effects | payments: "replay / duplicate delivery..."; pg-real: "10 parallel deliveries" |
| Out-of-order events | Monotonic state machine | pricing: "state machine..."; payments: "out-of-order: late authorized/failed events never downgrade" |
| Concurrent requests / double-click Pay | Unique idempotency key, row locks | pg-real: "8 parallel same-key checkouts"; payments: concurrency test |
| Browser retry after timeout | Same key returns same order and provider order | payments: "same key returns same order..." |
| Provider created order, response lost (A) | Look up by receipt before create | payments: "failure window A" |
| DB fails after provider accepts payment (B, I) | Webhook returns 500 so provider retries; reconciliation | payments: "failure window B/I" ; "reconcile: captured at provider but webhook never arrived" |
| Crash mid-processing (C, D, E) | Event insert + effects + processed mark in one transaction | payments: "failure window C/D/E" |
| Two workers same order (F) | `FOR UPDATE` on order/payment rows; unique fulfilment | pg-real: "capture arriving as two different events", "two DIFFERENT payments captured at the same moment" |
| Refund succeeded, local timeout (G) | Look up refund by key before creating | payments: "failure window G" |
| Refund and fulfilment concurrently | Full refund cancels only still-`pending` fulfilment | payments: "refund is not complete until the provider confirms..." . Gap: refund racing an already-packed box needs a human |
| Concurrent refunds exceed amount | Row lock + reserved-balance check | payments + pg-real "parallel refunds can never exceed" |
| Subscription cancelled during invoice | **N/A: subscriptions not built** | - |
| Dispute / reversal | `payment.dispute.created` -> disputed + discrepancy | payments: "dispute opens a discrepancy..." . Gap: dispute won/lost/closed events not handled |
| Coupon / checkout / refund / billing abuse | No refund endpoint exposed; checkout rate-limited and capped | Gap: no HTTP-level abuse test |
| Secret leaked / dependency compromised | Env-only secrets, fail-fast config, log allow-list; `npm audit` clean on 2026-12-21; lockfile | pricing: "config fails fast", "logger drops anything not allow-listed". Gap: secret scanning and dependency scanning not wired into CI |
| Admin account compromised | No admin surface; Razorpay dashboard 2FA (manual) | Gap: manual |
| Injection / XSS | Parameterised SQL everywhere; free text stored raw, must be output-encoded by whatever displays it | payments: "injection attempts... stored inertly". Gap: no UI yet |
| Open redirect | No redirect parameters accepted | Gap: no test needed until a UI adds return URLs |
| CSRF | No cookies/sessions; JSON content-type + Origin check; webhook exempt by design (signature) | test/http.test.mjs: "threat CSRF: cross-origin, wrong content-type, wrong method, oversized, bad JSON are rejected" |
| Test/live mixing | Key prefix vs `APP_ENV`, production switch | pricing: "config fails fast..." |
