# Open questions

## Blocks implementation or release
1. **Razorpay account and sandbox keys** (test key id/secret, webhook secret, account id) and confirmation that **auto-capture is ON**. Without keys nothing can be run end to end.
2. **Managed Postgres choice** and a connection string (pooled) for staging and production.
3. **Refund/admin access**: who can refund, with what authentication (needed before any refund endpoint exists).
4. **Subscriptions**: confirm one-time-only for launch. The site currently advertises repeating plans and 10%/5% discounts; those cannot be charged online yet.
5. **Hot-water-bag ₹79 and other premiums**: charged or included on the BYO page? (Quiz charges them; BYO UI does not.)
6. **Legal/tax review**: GST on goods (rate, invoice format, whether prices are tax-inclusive), consumer-protection and refund policy wording, DPDP Act privacy notice for the personal data collected, RBI rules that Razorpay handles vs. what the merchant must display. Not answered here and not assumed.

## Dev-only defaults used (replace with real values)
- Free hub delivery for pincodes starting `400` (Mumbai) and `4006xx`/`4007xx`; courier ₹79 elsewhere (`lib/catalog.mjs`).
- Max order ₹50,000; quote valid 30 min; at most 5 pending orders per number per hour.
- No coupons, no plan discounts, no tax line (prices treated as final).
- Name tag ₹99 as on the site; box prices ₹899/₹1299/₹1799.
- Personal-data retention proposal in PAYMENTS.md section 8.

## Policy choices to make
- Should an expired quote's Razorpay order stay payable? (Currently yes; capture is honoured.)
- Should a refunded order's box be cancelled automatically if already packed? (Currently only `pending` fulfilment is cancelled.)
