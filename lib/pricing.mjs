// Server-side pricing. The client may send only: size, item ids, comfort id, tag text, delivery pincode, plan.
// Totals, discounts, tax, shipping and status are never read from the request.
import { TIERS, NAME_TAG_PAISE, COURIER_PAISE, isHubPincode, loadItems } from './catalog.mjs';
import { MAX_ORDER_PAISE } from './money.mjs';

export class ValidationError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = 422; }
}
const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
const str = (v, field, max, { required = true } = {}) => {
  if (v == null || v === '') { if (required) throw new ValidationError('invalid_field', `${field} is required`); return ''; }
  if (typeof v !== 'string') throw new ValidationError('invalid_field', `${field} must be text`);
  const s = clean(v);
  if (required && !s) throw new ValidationError('invalid_field', `${field} is required`);
  if (s.length > max) throw new ValidationError('invalid_field', `${field} is too long`);
  return s;
};

export function validateOrderInput(body, catalog = loadItems()) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('invalid_body', 'Body must be a JSON object');
  const tier = TIERS[body.size];
  if (!Object.hasOwn(TIERS, body.size ?? '') || !tier) throw new ValidationError('invalid_size', 'Unknown box size');
  // Subscriptions are out of scope in this build: only a single box can be paid for online.
  if (body.plan !== 'once') throw new ValidationError('plan_not_supported', 'Online payment supports single boxes only');
  if (!Array.isArray(body.items) || body.items.length !== tier.n) throw new ValidationError('invalid_items', `A ${tier.name} box has exactly ${tier.n} items`);
  const ids = body.items.map((i) => { if (typeof i !== 'string') throw new ValidationError('invalid_items', 'Item ids must be text'); return i; });
  if (new Set(ids).size !== ids.length) throw new ValidationError('invalid_items', 'Duplicate items');
  for (const id of ids) if (!catalog.has(id)) throw new ValidationError('invalid_items', 'Unknown item');
  if (typeof body.comfort !== 'string' || !ids.includes(body.comfort)) {
    throw new ValidationError('invalid_comfort', 'A comfort item must be included');
  }
  const pincode = str(body.pincode, 'pincode', 6);
  if (!/^[1-9][0-9]{5}$/.test(pincode)) throw new ValidationError('invalid_pincode', 'Invalid pincode');
  const whatsapp = str(body.whatsapp, 'whatsapp', 10);
  if (!/^[6-9][0-9]{9}$/.test(whatsapp)) throw new ValidationError('invalid_whatsapp', 'Invalid WhatsApp number');
  if (body.consent !== true) throw new ValidationError('consent_required', 'Consent is required');
  const nameTag = str(body.name_tag, 'name_tag', 20, { required: false });
  const periodDue = body.period_due ? str(body.period_due, 'period_due', 10) : null;
  if (periodDue && !/^\d{4}-\d{2}-\d{2}$/.test(periodDue)) throw new ValidationError('invalid_field', 'Invalid date');
  return {
    size: body.size, plan: 'once', items: ids, comfort: body.comfort, pincode, whatsapp,
    customerName: str(body.your_name, 'your_name', 80), address: str(body.address, 'address', 400),
    note: str(body.note, 'note', 280, { required: false }), nameTag, periodDue,
  };
}

export function priceOrder(input, catalog = loadItems()) {
  const tier = TIERS[input.size];
  const lines = input.items.map((id) => { const it = catalog.get(id); return { id, name: it.name, premiumPaise: it.premiumPaise }; });
  const premium = lines.reduce((s, l) => s + l.premiumPaise, 0);
  const subtotal = tier.price + premium;
  const tag = input.nameTag ? NAME_TAG_PAISE : 0;
  const shipping = isHubPincode(input.pincode) ? 0 : COURIER_PAISE;
  const discount = 0; // no discounts in one-time checkout (coupons and plan discounts are an open business decision)
  const total = subtotal + tag + shipping - discount;
  if (total <= 0 || total > MAX_ORDER_PAISE) throw new ValidationError('amount_out_of_range', 'Order total is outside allowed limits');
  return {
    currency: 'INR', subtotalPaise: subtotal, tagPaise: tag, shippingPaise: shipping, discountPaise: discount, totalPaise: total,
    snapshot: { tier: { code: input.size, name: tier.name, n: tier.n, pricePaise: tier.price }, lines, premiumPaise: premium, tagPaise: tag, shippingPaise: shipping, comfort: input.comfort, rules: { hubDelivery: isHubPincode(input.pincode), version: 1 } },
  };
}
