// Money is always an integer number of paise. Never floats.
export const MAX_ORDER_PAISE = 5_000_000; // ₹50,000: sanity ceiling per order (dev default, confirm with business)
export function rupeesToPaise(r) {
  if (!Number.isInteger(r) || r < 0) throw new RangeError('rupees must be a non-negative integer');
  return r * 100;
}
export function assertPaise(n, label = 'amount') {
  if (!Number.isSafeInteger(n) || n <= 0) throw new RangeError(`${label} must be a positive integer paise`);
  return n;
}
export const formatInr = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 });
