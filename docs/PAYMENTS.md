# Payments: architecture, API, operations

Scope of this build: **one-time Razorpay payments for a single box (INR)**. Subscriptions ("Every cycle", "Flex") are **not** implemented; the server rejects any plan other than `once`. Facts about Razorpay below were checked against its current docs on 2026-12-21; items marked **UNVERIFIED** were not confirmed against a live sandbox.

## 1. Components and trust boundaries

```
Browser (untrusted) --HTTPS--> Netlify Functions (trusted) --> Postgres (trusted)
        |                            ^   |
        | Razorpay Checkout          |   +--> Razorpay API (authoritative for payment facts)
        +--> Razorpay (hosted UI) ---+ webhooks (HMAC-signed)
```
- Browser: may send only box size, item ids, comfort id, tag text, delivery details, plan=`once`. Never totals, status or ownership.
- Functions: `create-checkout`, `verify-payment`, `order-status`, `razorpay-webhook`, `reconcile` (scheduled, every 15 min).
- Razorpay hosts card/UPI entry (the site never sees card data). PCI scope: expected to be the lightest SAQ tier, **to be confirmed against Razorpay's current guidance by a qualified reviewer**; using Razorpay does not by itself make the site compliant.

**Authority per transition**

| Fact | Authoritative source |
|---|---|
| Price, shipping, order contents | Our server (catalogue + rules), snapshotted at order creation |
| Payment captured / failed / refunded / disputed | Razorpay, learned via signed webhook, or fetched from Razorpay API (verify step, reconciliation) |
| "Paid" for fulfilment | Local `orders.status = paid`, set only by `applyPaymentEvent` from the two sources above |
| Browser success callback | A hint only; it triggers a provider fetch, never a state change by itself |

## 2. Checkout sequence
1. Browser `POST /api/checkout` with `Idempotency-Key` (16-64 chars, random per attempt) and the box choice.
2. Server validates, prices (integer paise), inserts `orders` + `payment_attempts` (unique idempotency key; fingerprint of the request).
3. Under a row lock it looks for an existing Razorpay order with our `receipt`, else creates one, and stores `provider_order_id`.
4. Returns `{order_ref, status_token, razorpay:{key_id, order_id, amount, currency}, breakdown}`. Browser opens Razorpay Checkout with these.
5. On success Razorpay Checkout returns `{order_id, payment_id, signature}`; browser posts them to `/api/verify-payment`; server verifies the HMAC (`order_id|payment_id`, key secret), fetches the payment from Razorpay, applies it. Response is `paid`, `pending_verification`, or an order status. UI must poll `/api/order-status` (bounded) while `pending_verification`.

## 3. Webhook sequence
Razorpay `POST /api/webhooks/razorpay` -> method/size check -> HMAC-SHA256 of the **raw body** with the webhook secret via the official SDK (`validateWebhookSignature`) -> require `x-razorpay-event-id` -> one DB transaction: insert event id (dedupe), apply effects, mark processed -> 200. Any failure throws -> 500 -> Razorpay retries with backoff for up to 24 h; non-2xx counts as failure and a persistently failing webhook can be disabled by Razorpay (so alert on webhook 5xx). Razorpay documents a 5 s response window: keep the handler light (it is: a handful of indexed queries). Events handled: `payment.authorized|captured|failed`, `order.paid`, `refund.processed|failed`, `payment.dispute.created`. Others are stored and acknowledged.

**Dashboard requirement (blocking, see OPEN_QUESTIONS):** auto-capture must be ON, otherwise payments stay `authorized` and nothing is fulfilled.

## 4. Payment state machine (per provider payment)

| From | Allowed to |
|---|---|
| created | failed, authorized, captured |
| failed | authorized, captured (user retried on the same Razorpay order) |
| authorized | captured, failed |
| captured | partially_refunded, refunded, disputed |
| partially_refunded | partially_refunded, refunded, disputed |
| disputed | refunded |
| refunded | (terminal) |

Anything else is ignored as stale (late/out-of-order events cannot move a payment backwards). Order states: `pending_payment -> paid -> refunded | disputed`, `pending_payment -> expired`; a capture on an `expired` order is still honoured (money was taken) and audited. Fulfilment is a separate record (`pending|packed|shipped|delivered|cancelled`); a full refund cancels a still-`pending` fulfilment.

## 5. Refunds
Library only (`lib/refunds.mjs`); **no HTTP endpoint is exposed** because there is no admin authentication in this site yet (BLOCKER for exposing it). Behaviour: row-locks the payment, reserves against the refundable balance, idempotent on key, looks for an existing provider refund (by `notes.refund_key`) before creating one, stores `pending`, and only the verified `refund.processed` webhook marks it `processed`. **UNVERIFIED:** Razorpay's refund-by-note lookup and `orders.all({receipt})` filter should be confirmed in sandbox.

## 6. Reconciliation (`lib/reconcile.mjs`, every 15 min)
Adopts provider orders for attempts that lost their response; fetches payments for pending/expired orders older than 5 min (48 h window) and applies them; scans provider payments for captures with no local order; expires unpaid quotes (1 h grace, never with money in flight); flags paid orders without fulfilment. It **never overwrites**: conflicts go to `discrepancies` (unique per kind+ref). The function logs a `payment_reconciliation_discrepancies` error line when new ones appear; wire that to an alert. Not covered: missing refund records, dispute outcome mismatches.

Manual investigation: `SELECT * FROM discrepancies WHERE resolved_at IS NULL ORDER BY created_at;` then compare with the Razorpay dashboard payment page. Resolve by fixing the cause (e.g. refund a duplicate capture via dashboard; the `refund.processed` webhook will sync local state), then `UPDATE discrepancies SET resolved_at = now() WHERE id = ...` and add an `audit_events` row.

## 7. API
| Endpoint | Method | Auth | Notes |
|---|---|---|---|
| `/api/checkout` | POST JSON | none (guest); same-origin check, `Idempotency-Key`, rate limit | 422 validation, 409 key reuse/not payable, 410 quote expired, 429 too many pending, 503 `payments_disabled` |
| `/api/verify-payment` | POST JSON | `order_ref` + `status_token` | 400 bad signature/reference, 404 unknown |
| `/api/order-status?ref=` | GET | header `x-status-token` | unknown ref and wrong token both 404 |
| `/api/webhooks/razorpay` | POST raw | HMAC signature only | 401 bad signature, 413, 405, 400 |

Guests have no accounts, so "ownership" is a per-order unguessable token (HMAC of the order id with `STATUS_TOKEN_SECRET`).

## 8. Data held (payment-related) and retention (proposal, needs owner decision)
orders: name, WhatsApp, address, pincode, optional due date/note/tag (purpose: fulfil and support); no card data anywhere. webhook_events keep ids/types only (no payload). Proposed: personal fields deleted/anonymised 24 months after delivery; financial records (amounts, provider ids) kept as long as Indian tax/accounting law requires (**needs professional advice**). Not implemented: automated deletion job.

## 9. Environments
`.env.example` lists every variable. `APP_ENV` must match the key type (`rzp_test_` outside production, `rzp_live_` only in production) or functions refuse to start; production also needs `RAZORPAY_ACCOUNT_ID` and the deliberate `PAYMENTS_LIVE_AUTHORIZED` switch. Never reuse the test webhook secret in live. Run `npm run migrate` with a `DATABASE_URL` for that environment; migrations are additive/forward-only (fix forward with a new file; restore from backup for disaster rollback). Use the provider's *pooled* connection string for Functions. Test events must never reach production: the webhook secret differs per environment, so a test-signed event fails signature verification in production.

Local: `npm install`, set `.env`, `netlify dev`, forward webhooks with a tunnel to `/api/webhooks/razorpay` and register that URL + secret in the Razorpay **test** dashboard.

Tests: `npm test` (50 tests; unit + PGlite). `npm run test:pg` (6 concurrency tests on real Postgres; must run as a non-root user because `initdb` refuses root).

## 10. Runbook
- **Webhook failures (alert on 5xx or Razorpay "disabled" email):** check function logs by `provider_event_id`; fix cause (DB down, config); re-enable webhook in dashboard; use dashboard replay for missed events; reconciliation also self-heals within 15 min.
- **Customer paid but order not paid:** look up by Razorpay payment id; check `webhook_events`, `discrepancies`; run reconcile; if the payment is unknown locally treat as `unknown_provider_order`, contact customer, fulfil manually or refund in dashboard.
- **Duplicate charge:** `duplicate_capture` discrepancy; refund the extra payment in the dashboard.
- **Leaked secret:** rotate key secret / webhook secret / `STATUS_TOKEN_SECRET` in Razorpay and Netlify, redeploy, review dashboard activity, run reconcile. (Rotating `STATUS_TOKEN_SECRET` invalidates all outstanding status links.)
- **Provider outage:** checkout returns 5xx, safe to retry with the same key; set `PAYMENTS_ENABLED=false` to stop new checkouts while still processing webhooks.
- **Compromised admin:** no admin surface exists yet; Razorpay dashboard access is the privileged path (enforce 2FA there).
