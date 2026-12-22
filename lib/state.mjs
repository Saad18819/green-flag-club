// Payment state machine. Provider events are at-least-once and may arrive out of order,
// so transitions are monotonic by rank: a late, lower-ranked event can never move a payment backwards.
export const PAYMENT_STATES = ['created', 'failed', 'authorized', 'captured', 'partially_refunded', 'refunded', 'disputed'];
const RANK = { created: 0, failed: 1, authorized: 2, captured: 3, partially_refunded: 4, refunded: 5, disputed: 6 };
// Explicit legal transitions. Anything not listed is rejected (and the event is recorded as stale, not applied).
const LEGAL = {
  created: ['failed', 'authorized', 'captured'],
  failed: ['authorized', 'captured'],            // user retries on the same provider order; late success still counts
  authorized: ['captured', 'failed'],            // auth can lapse/fail to capture
  captured: ['partially_refunded', 'refunded', 'disputed'],
  partially_refunded: ['partially_refunded', 'refunded', 'disputed'],
  refunded: [],
  disputed: ['refunded'],
};
export const canTransition = (from, to) => (LEGAL[from] ?? []).includes(to);
export const rank = (s) => RANK[s] ?? -1;
export const isPaidState = (s) => ['captured', 'partially_refunded', 'disputed'].includes(s);
