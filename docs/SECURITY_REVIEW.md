# Independent review (self-review: same author, so treat as a first pass, not a substitute for a second human reviewer)

Method: traced browser -> create-checkout -> Razorpay order -> verify/webhook -> persistence -> fulfilment -> refund -> reconciliation; then mutation-tested the controls (deliberately broke each guard and checked the suite failed).

## Mutation results (a test that cannot fail proves nothing)
Broken on purpose -> caught? signature check (yes), state transitions (yes), amount check (yes), refund balance check (yes), event dedupe (yes), client-verify provider cross-check (**no, test added, now yes**), idempotency fingerprint (yes), status-token check (yes), client signature check (yes), receipt lookup (yes), refund row lock (yes, real PG), order row lock (**not caught on PGlite because it serialises transactions; real-PG test added, now yes**), attempt row lock (**same; now yes on real PG**). Two mutations still do not change observable outcomes: removing the *webhook event-id dedupe* alone is harmless because all effects are idempotent (defence in depth), which is why it is not a test gap.

## Findings

| # | Sev | Where | Finding | Status |
|---|---|---|---|---|
| 1 | Medium | `lib/orders.mjs` createCheckout | Per-WhatsApp pending cap is keyed on attacker-supplied data: someone can submit a victim's number 5 times and block that customer's checkouts for an hour. | OPEN. Mitigate with an IP-keyed cap (needs the Netlify rate limit confirmed) or CAPTCHA; regression test: 6th request from a different IP/number set still succeeds. |
| 2 | Medium | create-checkout / verify / status `config` | The Netlify `rateLimit` function config is written from memory of Netlify's docs and was **not run**. If the key is wrong it is silently inert. | OPEN, UNVERIFIED. Verify on a deploy preview. |
| 3 | Medium | Missing feature | No HTTP-level refund/admin endpoint and no admin authentication exist. Refunds work only as a library. | By design for now; BLOCKS operational refunds through the app. |
| 4 | Medium | `netlify.toml` | CSP (`script-src 'self'`, `connect-src 'self'`, no frames) and `Permissions-Policy: payment=()` would block Razorpay Checkout. Not changed because the front end is not wired and the exact required origins were not verified. | OPEN. Must be updated and tested in a browser before staging. |
| 5 | Medium | Front end | No checkout UI, polling UI or states exist yet; pages still say "Nothing is charged yet. We confirm on WhatsApp". The quiz default plan is "Every cycle", which the server rejects. | OPEN. Phase 6/UX work not done. |
| 6 | Low | `createCheckout` | Quote expiry (30 min) is enforced only when a *new* Razorpay order is created. An existing Razorpay order stays payable after expiry; the capture is honoured and audited. Inconsistent but safe for money. | Decide policy (see OPEN_QUESTIONS). |
| 7 | Low | `payments.applyDispute` | Only `payment.dispute.created` is handled. Won/lost/closed leave the payment and order in `disputed` until a human acts. | OPEN. Add events once outcomes are defined. |
| 8 | Low | `reconcile` | Does not detect missing refund records or dispute mismatches; the amount-mismatch case relies on the first successful apply path. | OPEN, documented. |
| 9 | Low | Status token | Deterministic per order, never expires; anyone holding it can read that order's status/total. Low sensitivity, no PII returned. | Accepted. |
| 10 | Low | Free text | Name, address, note, tag are stored raw (parameterised SQL protects the DB). Anything that displays them (admin screens, emails, packing slips) must encode output. | Standing requirement. |
| 11 | Low | Webhook | Body size is checked after the body is read. Netlify's own request cap bounds this. | Accepted. |
| 12 | Info | Pre-existing | BYO page does not add the ₹79 hot-water-bag surcharge (`hwb`, premium in `data.js`) but the quiz does. The server charges the catalogue premium, so the server total can exceed what the BYO page shows. | OPEN business/UX decision; must be reconciled before launch. |
| 13 | Info | Process | Same-author review; no CI, secret scanning or dependency scanning configured yet; `npm audit` showed 0 vulnerabilities on 2026-12-21 for the installed set. | OPEN. |
| 14 | Fixed | `lib/config.mjs` | Webhook account check was optional in production. Now `RAZORPAY_ACCOUNT_ID` is required in production. | FIXED, tested. |

No critical or high findings are known, but "none known" is not "none": the code has never run against the real Razorpay sandbox or a deployed Netlify environment.
