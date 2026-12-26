// Customer accounts: the Account page, plus saved-details prefill on the quiz and build forms.
// Live mode talks to /api/account/*. Demo mode (meta gfc-pay-mode=demo) keeps a simulated account in this browser only.
(() => {
  const DEMO = document.querySelector('meta[name="gfc-pay-mode"]')?.content === 'demo';
  const FLAG = 'gfc-signed-in';
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v === false || v == null) continue; if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); } n.append(...kids.flat().filter((x) => x != null && x !== false)); return n; };
  const inr = (paise) => '₹' + (paise / 100).toLocaleString('en-IN');
  const flag = (on) => { document.querySelectorAll('[data-acct-link]').forEach((a) => { a.textContent = on ? 'My account' : 'Account'; }); try { on ? localStorage.setItem(FLAG, '1') : localStorage.removeItem(FLAG); } catch { /* storage may be blocked */ } };
  const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } } };
  const err = (code, message, status = 400) => Object.assign(new Error(code), { code, message, status });
  const EMAIL = /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/;

  // ---------- live backend ----------
  async function call(path, body) {
    const res = await fetch(`/api/account/${path}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) throw Object.assign(new Error(data?.error || 'request_failed'), { code: data?.error, message: data?.message || 'Something went wrong. Please try again.', status: res.status });
    return data;
  }
  const live = { me: async () => (await call('me')).user, signup: async (b) => (await call('signup', b)).user, login: async (b) => (await call('login', b)).user, logout: () => call('logout', {}), profile: async (b) => (await call('profile', b)).user, password: (b) => call('password', b), del: (b) => call('delete', b), orders: async () => (await call('orders')).orders };

  // ---------- demo backend (simulation only; nothing leaves this browser) ----------
  const sha = async (t) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, '0')).join('');
  const D = { users: () => ls.get('gfc-demo-users', {}), save: (u) => ls.set('gfc-demo-users', u), who: () => ls.get('gfc-demo-session', null), orders: () => ls.get('gfc-demo-orders', {}) };
  const pub = (e, u) => ({ email: u.email, name: u.name, whatsapp: u.whatsapp || '', address: u.address || '', pincode: u.pincode || '', her_name: u.her_name || '', her_notes: u.her_notes || '' });
  const need = () => { const e = D.who(), u = D.users()[e]; if (!u) throw err('not_signed_in', 'Please sign in.', 401); return [e, u]; };
  const demo = {
    me: async () => { const e = D.who(), u = D.users()[e]; return u ? pub(e, u) : null; },
    signup: async (b) => {
      if (!EMAIL.test(String(b.email || '').trim())) throw err('invalid_email', 'Enter a valid email address');
      if (String(b.password || '').length < 10) throw err('weak_password', 'Use at least 10 characters');
      const e = b.email.trim().toLowerCase(), users = D.users();
      if (users[e]) throw err('account_exists', 'There is already an account with this email. Sign in instead.', 409);
      const salt = crypto.randomUUID(); users[e] = { email: b.email.trim(), name: b.name, whatsapp: b.whatsapp || '', salt, hash: await sha(salt + b.password) };
      D.save(users); ls.set('gfc-demo-session', e); return pub(e, users[e]);
    },
    login: async (b) => {
      const e = String(b.email || '').trim().toLowerCase(), u = D.users()[e];
      if (!u || u.hash !== await sha(u.salt + String(b.password || ''))) throw err('invalid_credentials', 'Email or password is not right', 401);
      ls.set('gfc-demo-session', e); return pub(e, u);
    },
    logout: async () => { ls.set('gfc-demo-session', null); },
    profile: async (b) => { const [e, u] = need(); if (!String(b.name || '').trim()) throw err('invalid_field', 'Name is required'); const users = D.users(); Object.assign(users[e], { name: b.name.trim(), whatsapp: b.whatsapp || '', address: b.address || '', pincode: b.pincode || '', her_name: b.her_name || '', her_notes: b.her_notes || '' }); D.save(users); return pub(e, users[e]); },
    password: async (b) => { const [e, u] = need(); if (u.hash !== await sha(u.salt + String(b.current || ''))) throw err('invalid_credentials', 'Your current password is not right', 401); if (String(b.next || '').length < 10) throw err('weak_password', 'Use at least 10 characters'); const users = D.users(); users[e].salt = crypto.randomUUID(); users[e].hash = await sha(users[e].salt + b.next); D.save(users); },
    del: async (b) => { const [e, u] = need(); if (u.hash !== await sha(u.salt + String(b.password || ''))) throw err('invalid_credentials', 'Your password is not right', 401); const users = D.users(); delete users[e]; D.save(users); ls.set('gfc-demo-session', null); },
    orders: async () => { const [e] = need(); return D.orders()[e] || []; },
  };
  const api = DEMO ? demo : live;

  // Called by pay.js when a DEMO payment succeeds, so the demo account shows the order and bill.
  function demoRecord({ order, payload, boxName, ref }) {
    const e = D.who(); if (!e || !D.users()[e]) return;
    const names = new Map(window.GFC.items.map((i) => [i.id, i.n]));
    const all = D.orders(); const list = all[e] || [];
    list.unshift({ ref, status: 'paid', created_at: new Date().toISOString(), paid_at: new Date().toISOString(), box: boxName, tier: payload.size, items: payload.items.map((id) => ({ id, name: names.get(id) || id })), comfort: payload.comfort, breakdown: order.breakdown, delivery: { name: payload.your_name, address: payload.address, pincode: payload.pincode, whatsapp: payload.whatsapp }, note: payload.note || null, name_tag: payload.name_tag || null, demo: true });
    all[e] = list.slice(0, 50); ls.set('gfc-demo-orders', all);
  }

  // ---------- prefill on quiz / build ----------
  async function prefill() {
    const form = document.querySelector('form[name="quiz-order"], form[name="byo-order"]'); if (!form) return;
    let u = null; try { u = await api.me(); } catch { u = null; }
    flag(!!u);
    const slot = el('p', { class: 'acct-note' });
    if (u) {
      const set = (n, v) => { const f = form.elements[n]; if (f && v && !f.value) f.value = v; };
      set('your_name', u.name); set('whatsapp', u.whatsapp); set('address', u.address); set('pincode', u.pincode);
      const tag = form.elements.name_tag; if (tag && u.her_name && !tag.placeholder) tag.placeholder = `e.g. ${u.her_name}`;
      slot.append(`Signed in as ${u.email}. Your saved details are filled in below. `, el('a', { class: 'link', href: 'account.html' }, 'Edit them'));
    } else slot.append('Have an account? ', el('a', { class: 'link', href: 'account.html' }, 'Sign in'), ' to fill in your details and see your orders later. You can also check out as a guest.');
    form.before(slot);
  }

  // ---------- Account page ----------
  const field = (id, label, attrs = {}, hint) => el('div', {}, el('label', { for: id }, label), attrs.tag === 'textarea' ? el('textarea', { id, name: attrs.name, maxlength: attrs.maxlength, rows: 3 }) : el('input', { id, type: 'text', ...attrs }), hint ? el('p', { class: 'hint' }, hint) : null);
  const say = (box, text, bad) => { box.textContent = text; box.className = `acct-msg ${bad ? 'is-bad' : 'is-ok'}`; box.hidden = !text; };
  function formCard(title, intro, fields, submitLabel, onSubmit, extra) {
    const msg = el('p', { class: 'acct-msg', role: 'status', hidden: true });
    const btn = el('button', { type: 'submit', class: 'btn btn--primary' }, submitLabel);
    const form = el('form', { class: 'form acct-form', novalidate: true }, ...fields, msg, el('div', { class: 'acct-actions' }, btn, extra));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); if (btn.disabled) return;
      if (!form.reportValidity()) return;
      btn.disabled = true; say(msg, '');
      try { await onSubmit(Object.fromEntries(new FormData(form)), msg, form); } catch (x) { say(msg, x.message || 'Something went wrong.', true); } finally { btn.disabled = false; }
    });
    return el('section', { class: 'card acct-card' }, el('h2', { class: 'form-title' }, title), intro ? el('p', { class: 'hint acct-intro' }, intro) : null, form);
  }

  function billView(o) {
    const b = o.breakdown, d = o.delivery;
    const row = (k, v) => el('div', {}, el('dt', {}, k), el('dd', {}, v));
    const lines = el('dl', { class: 'pay-lines' }, row(`${o.box} box`, inr(b.subtotal_paise)));
    if (b.name_tag_paise) lines.append(row('Name tag', inr(b.name_tag_paise)));
    lines.append(row('Delivery', b.shipping_paise === 0 ? 'Free' : inr(b.shipping_paise)));
    if (b.discount_paise) lines.append(row('Discount', '-' + inr(b.discount_paise)));
    lines.append(el('div', { class: 'pay-total' }, el('dt', {}, 'Total'), el('dd', {}, inr(b.total_paise))));
    const when = new Date(o.paid_at || o.created_at);
    return el('div', { class: 'pay-receipt' },
      o.demo ? el('p', { class: 'pay-demo-tag' }, 'DEMO BILL: no real payment was made') : null,
      el('h3', {}, 'Green Flag Society'), el('p', { class: 'hint' }, 'Bill / payment receipt. This is not a tax invoice.'),
      el('dl', { class: 'pay-lines' }, row('Order', o.ref), row('Date', when.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })), row('Status', o.status)),
      el('h4', {}, "What's in the box"), el('ul', {}, o.items.map((i) => el('li', {}, i.name))),
      lines,
      el('p', {}, el('strong', {}, 'Delivering to: '), `${d.name}, ${d.address}, ${d.pincode}`),
      el('button', { type: 'button', class: 'btn', onclick: () => window.print() }, 'Print / save bill as PDF'));
  }
  const STATUS = { paid: 'Paid', pending_payment: 'Awaiting payment', expired: 'Expired', cancelled: 'Cancelled', refunded: 'Refunded', disputed: 'Under review' };
  function orderCard(o) {
    const bill = el('div', { hidden: true }); let shown = false;
    const hasBill = ['paid', 'refunded', 'disputed'].includes(o.status);
    const again = () => { try { sessionStorage.setItem('gfc-reorder', JSON.stringify({ tier: o.tier, picks: o.items.filter((i) => i.id !== o.comfort).map((i) => i.name), comfort: o.items.find((i) => i.id === o.comfort)?.name })); } catch { /* ignore */ } location.href = 'build.html?reorder=1'; };
    return el('li', { class: 'acct-order' },
      el('div', { class: 'acct-order-top' }, el('div', {}, el('p', { class: 'acct-ref' }, o.ref), el('p', { class: 'hint' }, `${new Date(o.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })} · ${o.box} box · ${o.items.length} items`)), el('div', { class: 'acct-order-right' }, el('span', { class: `acct-pill is-${o.status}` }, STATUS[o.status] || o.status), el('strong', {}, inr(o.breakdown.total_paise)))),
      el('p', { class: 'acct-items' }, o.items.map((i) => i.name).join(', ')),
      el('div', { class: 'acct-actions' },
        hasBill ? el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false', onclick: (e) => { shown = !shown; if (shown && !bill.firstChild) bill.append(billView(o)); bill.hidden = !shown; e.currentTarget.setAttribute('aria-expanded', String(shown)); e.currentTarget.textContent = shown ? 'Hide bill' : 'View bill'; } }, 'View bill') : null,
        el('button', { type: 'button', class: 'btn btn--primary', onclick: again }, 'Order this again')),
      bill);
  }

  async function renderPage(root) {
    const view = (...kids) => root.replaceChildren(...kids);
    const lead = document.querySelector('[data-lead]');
    let user = null; try { user = await api.me(); } catch { user = null; }
    flag(!!user);
    if (DEMO) root.before(el('p', { class: 'pay-banner' }, 'BETA PREVIEW: accounts here are simulated and live only in this browser. Use a throwaway password.'));

    const signedOut = () => {
      if (lead) lead.textContent = 'Sign in to see your orders and bills, and to save your details for next time.';
      const go = (u) => { user = u; flag(true); signedIn(); };
      view(el('div', { class: 'acct-grid' },
        formCard('Sign in', null, [field('si-email', 'Email', { name: 'email', type: 'email', autocomplete: 'email', required: true }), field('si-pw', 'Password', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })], 'Sign in', async (v) => go(await api.login(v))),
        formCard('Create an account', 'Takes a minute. We use your email only for your account.', [field('su-name', 'Your name', { name: 'name', autocomplete: 'name', required: true, maxlength: 80 }), field('su-email', 'Email', { name: 'email', type: 'email', autocomplete: 'email', required: true }), field('su-wa', 'WhatsApp number (optional)', { name: 'whatsapp', type: 'tel', inputmode: 'numeric', autocomplete: 'tel-national', maxlength: 10, pattern: '[6-9][0-9]{9}' }, '10 digits. We only ever message you, never her.'), field('su-pw', 'Password', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 10, maxlength: 128 }, 'At least 10 characters. A few random words works well.')], 'Create account', async (v) => go(await api.signup(v)))),
        el('p', { class: 'hint acct-foot' }, 'You can still order without an account. Forgot your password? Contact us and we will help you get back in.'));
    };

    async function signedIn() {
      if (lead) lead.textContent = `Signed in as ${user.email}`;
      const ordersBox = el('ul', { class: 'acct-orders' }), ordersMsg = el('p', { class: 'hint', role: 'status' }, 'Loading your orders…');
      api.orders().then((os) => { ordersMsg.textContent = os.length ? '' : 'No orders yet. Your first box will show up here, with its bill.'; ordersBox.replaceChildren(...os.map(orderCard)); }).catch((x) => { if (x.status === 401) { user = null; flag(false); signedOut(); } else ordersMsg.textContent = 'We could not load your orders. Please refresh.'; });
      const details = formCard('Your details', 'Saved details fill in your delivery form at checkout.', [
        field('pf-name', 'Your name', { name: 'name', autocomplete: 'name', required: true, maxlength: 80, value: user.name }),
        field('pf-wa', 'Your WhatsApp number', { name: 'whatsapp', type: 'tel', inputmode: 'numeric', autocomplete: 'tel-national', maxlength: 10, pattern: '[6-9][0-9]{9}', value: user.whatsapp }),
        field('pf-addr', 'Delivery address', { name: 'address', autocomplete: 'street-address', maxlength: 400, value: user.address }),
        field('pf-pin', 'Pincode', { name: 'pincode', inputmode: 'numeric', autocomplete: 'postal-code', maxlength: 6, pattern: '[1-9][0-9]{5}', value: user.pincode }),
        field('pf-her', 'Her name', { name: 'her_name', maxlength: 60, value: user.her_name }),
        el('div', {}, el('label', { for: 'pf-notes' }, 'What she likes, and what to leave out'), el('textarea', { id: 'pf-notes', name: 'her_notes', maxlength: 500, rows: 3 }, user.her_notes)),
      ], 'Save details', async (v, msg) => { user = await api.profile(v); say(msg, 'Saved.'); });
      const pw = formCard('Change password', 'Changing it signs you out on other devices.', [field('pw-cur', 'Current password', { name: 'current', type: 'password', autocomplete: 'current-password', required: true }), field('pw-new', 'New password', { name: 'next', type: 'password', autocomplete: 'new-password', required: true, minlength: 10, maxlength: 128 })], 'Change password', async (v, msg, form) => { await api.password(v); form.reset(); say(msg, 'Password changed.'); });
      const delMsg = el('p', { class: 'acct-msg', role: 'status', hidden: true });
      const del = el('details', { class: 'card acct-card acct-danger' }, el('summary', {}, 'Delete my account'),
        el('p', { class: 'hint' }, 'This removes your login and saved details. Past orders are kept for our records but are no longer linked to you.'),
        el('form', { class: 'form acct-form', novalidate: true, onsubmit: async (e) => { e.preventDefault(); const f = e.currentTarget; if (!f.reportValidity()) return; try { await api.del({ password: f.elements.password.value }); user = null; flag(false); signedOut(); } catch (x) { say(delMsg, x.message, true); } } },
          field('del-pw', 'Your password', { name: 'password', type: 'password', autocomplete: 'current-password', required: true }), delMsg, el('div', { class: 'acct-actions' }, el('button', { type: 'submit', class: 'btn' }, 'Delete my account'))));
      view(
        el('div', { class: 'acct-bar' }, el('h2', {}, `Hi, ${user.name.split(' ')[0]}`), el('div', { class: 'acct-actions' }, el('a', { class: 'btn btn--primary', href: 'quiz.html' }, 'Start the quiz'), el('button', { type: 'button', class: 'btn', onclick: async () => { try { await api.logout(); } catch { /* cookie is cleared server-side anyway */ } user = null; flag(false); signedOut(); } }, 'Sign out'))),
        el('section', {}, el('h2', { class: 'acct-h' }, 'Your orders'), ordersMsg, ordersBox),
        el('div', { class: 'acct-grid' }, details, pw), del);
    }
    user ? signedIn() : signedOut();
  }

  window.GFCAccount = { me: () => api.me(), demoRecord };
  const root = document.querySelector('[data-acct]');
  if (root) renderPage(root); else prefill();
})();
