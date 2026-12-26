// Checkout UI for the quiz and build-your-own order forms. The browser sends only choices (size, item ids, address).
// The server prices the order; this file never decides an amount or a payment status.
// Mode: live by default. A page with <meta name="gfc-pay-mode" content="demo"> runs a clearly labelled simulation (no network, no money).
(() => {
  const DEMO = document.querySelector('meta[name="gfc-pay-mode"]')?.content === 'demo';
  const TIER_BY_NAME = { Classic: 'TIER_5', Signature: 'TIER_7', Ultimate: 'TIER_9' };
  const inr = (paise) => '₹' + (paise / 100).toLocaleString('en-IN');
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); } n.append(...kids.filter((x) => x != null)); return n; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const safe = { get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* storage may be unavailable */ } }, del(k) { try { sessionStorage.removeItem(k); } catch { /* ignore */ } } };
  const newKey = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));

  // ---------- collect what the customer chose (ids only) ----------
  function collect(f) {
    const v = (n) => f.elements[n]?.value ?? '';
    const byName = new Map(window.GFC.items.map((i) => [i.n, i.id]));
    const ids = v('items').split('; ').filter(Boolean).map((n) => byName.get(n));
    return {
      size: TIER_BY_NAME[v('box')], plan: 'once', items: ids, comfort: ids[ids.length - 1],
      your_name: v('your_name').trim(), whatsapp: v('whatsapp').trim(), address: v('address').trim(), pincode: v('pincode').trim(),
      period_due: v('period_due') || undefined, note: v('note').trim() || undefined, name_tag: v('name_tag').trim() || undefined, consent: !!f.elements.consent?.checked,
    };
  }

  // ---------- network (live) ----------
  async function api(path, { method = 'GET', body, headers = {}, withSession = false } = {}) {
    // The session cookie goes only to /api/checkout, so a signed-in customer's order is linked to their account.
    const res = await fetch(path, { method, credentials: withSession ? 'same-origin' : 'omit', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) throw Object.assign(new Error(data?.error || 'request_failed'), { status: res.status, code: data?.error });
    return data;
  }
  const loadRazorpay = () => (window.Razorpay ? Promise.resolve() : new Promise((ok, no) => { const s = el('script', { src: 'https://checkout.razorpay.com/v1/checkout.js' }); s.onload = ok; s.onerror = () => no(new Error('checkout_script_blocked')); document.head.append(s); }));

  // ---------- demo backend (simulation only) ----------
  const hub = (p) => /^400\d{3}$/.test(p);
  function demoCreate(p) {
    const it = new Map(window.GFC.items.map((i) => [i.id, i]));
    const subtotal = TIERS[p.size].price * 100 + p.items.reduce((s, id) => s + (it.get(id)?.p || 0) * 100, 0);
    const tag = p.name_tag ? 9900 : 0, shipping = hub(p.pincode) ? 0 : 7900;
    return { order_ref: 'GFC-DEMO' + Math.random().toString(16).slice(2, 7).toUpperCase(), status_token: 'demo', breakdown: { subtotal_paise: subtotal, name_tag_paise: tag, shipping_paise: shipping, discount_paise: 0, total_paise: subtotal + tag + shipping } };
  }
  function demoDialog(total) {
    return new Promise((resolve) => {
      const d = el('dialog', { class: 'pay-dialog', 'aria-labelledby': 'pay-dlg-t' });
      const done = (v) => { d.close(); d.remove(); resolve(v); };
      d.append(
        el('p', { class: 'pay-demo-tag' }, 'DEMO: no real payment'),
        el('h3', { id: 'pay-dlg-t' }, `Pay ${inr(total)}`),
        el('p', { class: 'hint' }, 'This stands in for the Razorpay window. Pick what should happen so you can review each screen.'),
        el('div', { class: 'pay-dlg-actions' },
          el('button', { type: 'button', class: 'btn btn--primary', onclick: () => done('success') }, 'Pay successfully'),
          el('button', { type: 'button', class: 'btn', onclick: () => done('pending') }, 'Bank is slow (pending)'),
          el('button', { type: 'button', class: 'btn', onclick: () => done('declined') }, 'Card declined'),
          el('button', { type: 'button', class: 'btn', onclick: () => done('expired') }, 'Quote expired'),
          el('button', { type: 'button', class: 'btn', onclick: () => done('cancel') }, 'Close the window')));
      d.addEventListener('cancel', (e) => { e.preventDefault(); done('cancel'); });
      document.body.append(d); d.showModal();
    });
  }

  // ---------- per-form controller ----------
  function mount(form) {
    const btn = el('button', { type: 'button', class: 'btn btn--primary pay-go' }, DEMO ? 'Pay now (demo)' : 'Pay now');
    const panel = el('div', { class: 'pay-panel', role: 'status', 'aria-live': 'polite', tabindex: '-1' });
    const submit = form.querySelector('[type="submit"]');
    const row = el('div', { class: 'pay-row' }, btn, el('p', { class: 'hint' }, DEMO ? 'Beta preview: a simulated payment so you can review every screen. No money moves and nothing is sent.' : 'Pay online by UPI, card or netbanking. One box, charged once. Or use “Send my order” and we will send a payment link on WhatsApp.'));
    submit.parentElement.before(row, panel);
    if (DEMO) form.before(el('p', { class: 'pay-banner' }, 'BETA PREVIEW: payments here are simulated.'));

    let busy = false, session = null; // session = { key, fp }
    let ctx = null; // what was ordered, kept only to print the bill
    const show = (state, title, text, extra) => {
      panel.className = `pay-panel is-${state}`;
      panel.replaceChildren(...[el('p', { class: 'pay-title' }, title), text ? el('p', {}, text) : null, extra].filter(Boolean));
      panel.hidden = false;
    };
    const setBusy = (v) => { busy = v; btn.disabled = v; btn.setAttribute('aria-busy', String(v)); };
    const retry = (label = 'Try again') => el('button', { type: 'button', class: 'btn', onclick: () => { panel.hidden = true; btn.focus(); } }, label);
    const breakdownView = (b) => {
      const rows = [['Box', b.subtotal_paise], b.name_tag_paise ? ['Name tag', b.name_tag_paise] : null, ['Delivery', b.shipping_paise, b.shipping_paise === 0 ? 'Free' : null], b.discount_paise ? ['Discount', -b.discount_paise] : null].filter(Boolean);
      const dl = el('dl', { class: 'pay-lines' });
      for (const [k, v, label] of rows) dl.append(el('div', {}, el('dt', {}, k), el('dd', {}, label || inr(v))));
      dl.append(el('div', { class: 'pay-total' }, el('dt', {}, 'Total'), el('dd', {}, inr(b.total_paise))));
      return dl;
    };

    function receipt(ref) {
      const names = new Map(window.GFC.items.map((i) => [i.id, i.n]));
      const { order, payload, boxName } = ctx;
      const b = order.breakdown, when = new Date();
      const row = (k, v) => el('div', {}, el('dt', {}, k), el('dd', {}, v));
      const lines = el('dl', { class: 'pay-lines' }, row(`${boxName} box`, inr(b.subtotal_paise)));
      if (b.name_tag_paise) lines.append(row(`Name tag (${payload.name_tag})`, inr(b.name_tag_paise)));
      lines.append(row('Delivery', b.shipping_paise === 0 ? 'Free' : inr(b.shipping_paise)));
      if (b.discount_paise) lines.append(row('Discount', '-' + inr(b.discount_paise)));
      lines.append(el('div', { class: 'pay-total' }, el('dt', {}, 'Total paid'), el('dd', {}, inr(b.total_paise))));
      return el('section', { class: 'pay-receipt', 'aria-label': 'Your bill' },
        DEMO ? el('p', { class: 'pay-demo-tag' }, 'DEMO BILL: no real payment was made') : null,
        el('h3', {}, 'Green Flag Society'),
        el('p', { class: 'hint' }, 'Bill / payment receipt'),
        el('dl', { class: 'pay-lines' }, row('Order', ref), row('Date', when.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })), row('Paid by', DEMO ? 'Simulated payment' : (ctx.paymentId ? `Razorpay ${ctx.paymentId}` : 'Razorpay'))),
        el('p', { class: 'pay-title' }, "What's in the box"),
        el('ul', {}, ...payload.items.map((id) => el('li', {}, names.get(id) || id))),
        lines,
        el('p', { class: 'pay-title' }, 'Deliver to'),
        el('p', {}, `${payload.your_name}, ${payload.address}, ${payload.pincode}`),
        el('p', { class: 'hint' }, DEMO ? 'Sample bill for the beta preview. Not a tax invoice.' : 'This is your payment receipt. A GST tax invoice, if applicable, is issued separately.'),
        el('button', { type: 'button', class: 'btn btn--primary pay-print', onclick: () => window.print() }, 'Print / save bill as PDF'));
    }
    async function pollStatus(ref, token, started) {
      show('pending', 'Waiting for your bank', 'This can take a minute. Please keep this page open and do not pay again.');
      for (let i = 0; i < 10; i++) {
        await wait(DEMO ? 1200 : 3000);
        const s = DEMO ? { status: i >= 2 ? 'paid' : 'pending_payment' } : await api(`/api/order-status?ref=${encodeURIComponent(ref)}`, { headers: { 'x-status-token': token } }).catch(() => null);
        if (s?.status === 'paid') return finish('paid', ref);
        if (s && ['refunded', 'expired', 'cancelled'].includes(s.status)) return finish(s.status, ref);
      }
      show('pending', 'Still confirming', `We have not heard back yet. Your order ${ref} is safe and you will not be charged twice. We will confirm on WhatsApp once the payment lands.`, retry('Close'));
      setBusy(false);
    }
    function finish(status, ref) {
      if (status === 'paid' && DEMO && ctx) window.GFCAccount?.demoRecord?.({ order: ctx.order, payload: ctx.payload, boxName: ctx.boxName, ref });
      if (status === 'paid') { safe.del('gfc-last-order'); show('success', 'Payment received', `Order ${ref} is confirmed. We will message you on WhatsApp with delivery timing.`, ctx ? receipt(ref) : null); setBusy(true); btn.textContent = 'Paid'; }
      else { show('failed', 'This order is closed', `Order ${ref} is ${status}. If money left your account it will be returned. Start a new order to try again.`, retry('OK')); setBusy(false); }
      panel.focus();
    }

    btn.addEventListener('click', async () => {
      if (busy) return;
      if (!form.reportValidity()) return;
      setBusy(true);
      const payload = collect(form);
      if (!payload.size || payload.items.some((x) => !x) || !payload.comfort) { show('failed', 'Your box is not ready', 'Finish the quiz or pick all your items first, then try again.', retry('OK')); setBusy(false); return; }
      const fp = JSON.stringify(payload);
      if (!session || session.fp !== fp) session = { key: newKey(), fp };
      show('working', 'Preparing your order', 'Checking the price with our server.');
      let order;
      try { order = DEMO ? (await wait(500), demoCreate(payload)) : await api('/api/checkout', { method: 'POST', body: payload, headers: { 'idempotency-key': session.key }, withSession: true }); }
      catch (e) {
        const msg = { 422: 'Something in the form needs another look. Check the details and try again.', 429: 'There are a few unpaid orders on this number already. Please try again in a while, or use “Send my order”.', 503: 'Online payment is not switched on yet. Please use “Send my order” and we will send a payment link.', 410: 'This quote expired. Press Pay now again for a fresh price.' }[e.status] || 'We could not reach the payment service. Nothing was charged. Please try again.';
        if (e.status === 410) session = null;
        show('failed', 'Could not start payment', msg, retry()); setBusy(false); return;
      }
      safe.set('gfc-last-order', { ref: order.order_ref, token: order.status_token });
      ctx = { order, payload, boxName: form.elements.box.value };
      const goBtn = el('button', { type: 'button', class: 'btn btn--primary', onclick: () => pay(order, payload) }, `Pay ${inr(order.breakdown.total_paise)}`);
      show('ready', `Total ${inr(order.breakdown.total_paise)}`, 'Check the price, then continue. The price was set by our server, not this page.', el('div', {}, breakdownView(order.breakdown), el('div', { class: 'pay-actions' }, goBtn, el('button', { type: 'button', class: 'btn', onclick: () => { panel.hidden = true; setBusy(false); } }, 'Change my box'))));
      goBtn.focus(); // payment is opened only by this deliberate second click
    });

    async function pay(order, payload) {
      const ref = order.order_ref;
      if (DEMO) {
        const outcome = await demoDialog(order.breakdown.total_paise);
        if (outcome === 'success') { show('working', 'Confirming your payment', 'Do not close this page.'); await wait(900); return finish('paid', ref); }
        if (outcome === 'pending') return pollStatus(ref, 'demo', Date.now());
        if (outcome === 'declined') { show('failed', 'Payment did not go through', 'Your bank declined it. No money was taken. Try another card or UPI app.', retry()); return setBusy(false); }
        if (outcome === 'expired') { show('failed', 'This quote expired', 'Prices are held for a short time. Press Pay now again for a fresh quote.', retry()); session = null; return setBusy(false); }
        show('cancelled', 'Payment cancelled', 'No money was taken. Your answers are still here.', retry('Back to my order')); return setBusy(false);
      }
      show('working', 'Opening secure payment', 'A Razorpay window will open.');
      try { await loadRazorpay(); } catch { show('failed', 'Secure payment could not load', 'Your browser or network blocked it. Nothing was charged. Try again, or use “Send my order”.', retry()); return setBusy(false); }
      const rz = new window.Razorpay({
        key: order.razorpay.key_id, order_id: order.razorpay.order_id, amount: order.razorpay.amount, currency: order.razorpay.currency,
        name: 'Green Flag Society', description: 'Period care box', theme: { color: '#0b5233' },
        handler: async (r) => {
          if (ctx) ctx.paymentId = r.razorpay_payment_id;
          show('working', 'Confirming your payment', 'Do not close this page or pay again.');
          try {
            const v = await api('/api/verify-payment', { method: 'POST', body: { order_ref: ref, status_token: order.status_token, razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature } });
            if (v.status === 'paid') finish('paid', ref); else if (v.status === 'pending_verification') pollStatus(ref, order.status_token, Date.now()); else finish(v.status, ref);
          } catch { pollStatus(ref, order.status_token, Date.now()); } // network blip: the webhook may still settle it
        },
        modal: { ondismiss: () => { if (busy && !panel.classList.contains('is-success') && !panel.classList.contains('is-pending')) { show('cancelled', 'Payment cancelled', 'No money was taken unless your bank says otherwise. You can pay again from this page.', retry('Back to my order')); setBusy(false); } } },
      });
      rz.on('payment.failed', () => show('failed', 'Payment did not go through', 'You can try again in the payment window with another method.'));
      rz.open();
    }

    // Refresh recovery: if this tab remembers an unpaid order, offer a status check (never a second payment by itself).
    const last = safe.get('gfc-last-order');
    if (last?.ref && !DEMO) {
      show('pending', `Order ${last.ref} was started`, 'If you already paid, check its status here before paying again.',
        el('div', { class: 'pay-actions' }, el('button', { type: 'button', class: 'btn', onclick: () => { setBusy(true); pollStatus(last.ref, last.token, Date.now()); } }, 'Check payment status'), el('button', { type: 'button', class: 'btn', onclick: () => { safe.del('gfc-last-order'); panel.hidden = true; } }, 'Dismiss')));
    } else panel.hidden = true;
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!window.GFC) return;
    document.querySelectorAll('form[name="quiz-order"], form[name="byo-order"]').forEach(mount);
  });
})();
