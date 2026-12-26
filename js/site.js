// Loaded in <head> so .js is set before paint; everything else waits for the DOM.
document.documentElement.classList.add('js');

const TIERS = { TIER_5: { name: 'Classic', n: 5, price: 899 }, TIER_7: { name: 'Signature', n: 7, price: 1299 }, TIER_9: { name: 'Ultimate', n: 9, price: 1799 } };
const PLANS = { every: { name: 'Every cycle', off: 0.10 }, flex: { name: 'Flex', off: 0.05 }, once: { name: 'Just once', off: 0 } };
const SLOTS = {
  TIER_5: ['sweet', 'snack|healthy', 'kit|care', 'toy|charm|gift|act'],
  TIER_7: ['sweet', 'snack', 'healthy', 'kit', 'toy|charm', 'gift|act|care'],
  TIER_9: ['sweet', 'snack', 'healthy', 'kit', 'toy|charm', 'care', 'gift', 'act'],
};
const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
const boxPrice = (tier, plan, extra = 0) => Math.round(TIERS[tier].price * (1 - PLANS[plan].off)) + extra;

// Pick her box from quiz answers: every slot gets her best match, nothing she avoids, comfort item always in.
function curate(a) {
  const items = window.GFC.items;
  const likes = [...(a.crave || []), ...(a.tex || [])];
  const hob = a.hob || [], avoid = a.avoid || [];
  const banned = (it) => it.v.some((x) => avoid.includes(x)) || (avoid.includes('plush') && it.k === 'toy') || ((a.scent || [])[0] === 'none' && it.v.includes('fragrance'));
  const score = (it) => 1.5 * it.c.filter((x) => likes.includes(x)).length + (it.h.some((x) => hob.includes(x)) ? 3 : 0) + 0.5 * it.h.filter((x) => hob.includes(x)).length;
  const chosen = [];
  for (const slot of SLOTS[a.size[0]]) {
    const ks = slot.split('|');
    const best = items.filter((it) => ks.includes(it.k) && !banned(it) && !chosen.includes(it)).sort((x, y) => score(y) - score(x))[0];
    if (best) chosen.push(best);
  }
  const c = (a.cramp || [])[0];
  const comfort = c && c !== 'space' ? items.find((it) => it.id === c) : items.filter((it) => it.k === 'sweet' && !banned(it) && !chosen.includes(it)).sort((x, y) => score(y) - score(x))[0];
  if (comfort) chosen.push(comfort);
  return chosen;
}
// Self-check: a Classic box always has 5 picks and keeps nuts out when asked.
console.assert((() => { if (!window.GFC) return true; const b = curate({ size: ['TIER_5'], avoid: ['nuts'], cramp: ['patch'] }); return b.length === 5 && b.every((i) => !i.v.includes('nuts')); })(), 'curate self-check failed');

document.addEventListener('DOMContentLoaded', () => {
  // Nav bar slides away on scroll down, back on scroll up.
  const bar = document.querySelector('.bar') || { classList: { toggle() {} } };
  let lastY = scrollY;
  addEventListener('scroll', () => { bar.classList.toggle('is-hidden', scrollY > lastY && scrollY > 240); lastY = scrollY; }, { passive: true });

  // Offer card: price follows size and plan.
  document.querySelectorAll('[data-offer]').forEach((form) => {
    const out = form.querySelector('[data-price]'), note = form.querySelector('[data-price-note]'), go = form.querySelector('[data-go]');
    const sync = () => {
      const t = form.querySelector('[name="size"]:checked').value, p = form.querySelector('[name="plan"]:checked').value;
      out.textContent = inr(boxPrice(t, p));
      note.textContent = `${TIERS[t].name}, ${TIERS[t].n} treats, ${PLANS[p].off ? PLANS[p].name.toLowerCase() + ' (' + PLANS[p].off * 100 + '% off)' : 'one box'}`;
      go.href = `quiz.html?size=${t}&plan=${p}`;
    };
    form.addEventListener('change', sync); sync();
  });

  // Checkbox groups with a limit: lock the rest once the limit is reached.
  const limit = (box, max, onChange) => {
    const sync = () => { const on = box.querySelectorAll('input:checked').length; box.querySelectorAll('input[type="checkbox"]').forEach((i) => { i.disabled = !i.checked && on >= max; }); onChange?.(on); };
    box.addEventListener('change', sync); sync();
  };

  // Quiz: one question at a time, then her curated box and the order form.
  const quiz = document.querySelector('[data-quiz]');
  if (quiz) {
    const qs = [...quiz.querySelectorAll('.q')], prog = document.querySelector('[data-progress]');
    const back = document.querySelector('[data-back]'), next = document.querySelector('[data-next]');
    const params = new URLSearchParams(location.search);
    let i = 0;
    qs.forEach((q) => { const max = +q.dataset.max; if (max > 1) limit(q, max); });
    if (params.get('size')) { const r = quiz.querySelector(`[name="size"][value="${params.get('size')}"]`); if (r) r.checked = true; }
    const answers = () => Object.fromEntries(qs.map((q) => [q.dataset.k, [...q.querySelectorAll('input:checked')].map((x) => x.value)]));
    const show = () => {
      qs.forEach((q, j) => q.classList.toggle('is-on', j === i));
      prog.textContent = `Question ${i + 1} of ${qs.length}`;
      back.disabled = i === 0;
      next.textContent = i === qs.length - 1 ? 'See her box' : 'Next';
    };
    const finish = () => {
      const a = answers();
      if (!a.size.length) a.size = ['TIER_5'];
      const plan = PLANS[params.get('plan')] ? params.get('plan') : 'every';
      const box = curate(a), extra = box.reduce((s, it) => s + it.p, 0);
      const res = document.querySelector('[data-result]');
      res.querySelector('[data-box-name]').textContent = `Her ${TIERS[a.size[0]].name} box`;
      res.querySelector('[data-picks]').replaceChildren(...box.map((it) => { const li = document.createElement('li'); const b = document.createElement('b'); b.textContent = it.n; const s = document.createElement('span'); s.textContent = it.d + (it.p ? ` (+${inr(it.p)})` : ''); li.append(b, s); return li; }));
      res.querySelector('[data-box-price]').textContent = `${inr(boxPrice(a.size[0], plan, extra))} a box, ${PLANS[plan].name.toLowerCase()}`;
      const f = res.querySelector('form');
      f.box.value = TIERS[a.size[0]].name; f.plan.value = PLANS[plan].name; f.items.value = box.map((it) => it.n).join('; ');
      f.answers.value = Object.entries(a).map(([k, v]) => `${k}: ${v.join(', ')}`).join(' | ');
      res.hidden = false; quiz.hidden = true; document.querySelector('[data-qnav]').hidden = true; prog.hidden = true;
      res.querySelector('h2').focus();
    };
    back.addEventListener('click', () => { if (i > 0) { i--; show(); } });
    next.addEventListener('click', () => {
      const q = qs[i];
      if (q.dataset.required && !q.querySelector('input:checked')) { q.querySelector('[data-err]').textContent = 'Pick one to carry on.'; q.querySelector('input').focus(); return; }
      if (i < qs.length - 1) { i++; show(); qs[i].querySelector('legend').scrollIntoView({ block: 'center' }); } else finish();
    });
    show();
  }

  // Build your own: pick up to the box size minus the comfort item.
  const byo = document.querySelector('[data-byo]');
  if (byo) {
    const picks = byo.querySelector('[data-picks]'), count = byo.querySelector('[data-count]'), total = byo.querySelector('[data-total]');
    const f = byo.querySelector('form[name="byo-order"]');
    { const ps = new URLSearchParams(location.search); for (const k of ['size', 'plan']) { const r = ps.get(k) && byo.querySelector(`[name="${k}"][value="${ps.get(k)}"]`); if (r) r.checked = true; } }
    let max = 4;
    const sync = () => {
      const t = byo.querySelector('[name="size"]:checked').value, p = byo.querySelector('[name="plan"]:checked').value;
      max = TIERS[t].n - 1;
      const on = [...picks.querySelectorAll('input:checked')];
      on.slice(max).forEach((x) => { x.checked = false; });
      const kept = on.slice(0, max);
      picks.querySelectorAll('input').forEach((x) => { x.disabled = !x.checked && kept.length >= max; });
      const extra = kept.reduce((s, x) => s + +x.dataset.extra, 0);
      count.textContent = `${kept.length} of ${max}`;
      total.textContent = `${inr(boxPrice(t, p, extra))} a box`;
      const comfort = byo.querySelector('[name="comfort"]:checked');
      f.box.value = TIERS[t].name; f.plan.value = PLANS[p].name;
      f.items.value = [...kept.map((x) => x.dataset.name), comfort ? comfort.dataset.name : ''].filter(Boolean).join('; ');
      f.querySelector('[type="submit"]').disabled = kept.length < max || !comfort;
    };
    byo.addEventListener('change', sync); sync();
    // "Order this again" from the account page: put the same box back in the picker.
    if (new URLSearchParams(location.search).has('reorder')) {
      let ro = null; try { ro = JSON.parse(sessionStorage.getItem('gfc-reorder')); sessionStorage.removeItem('gfc-reorder'); } catch { ro = null; }
      const size = ro && byo.querySelector(`[name="size"][value="${ro.tier}"]`);
      if (size) {
        size.checked = true; sync();
        for (const x of picks.querySelectorAll('input')) x.checked = ro.picks.includes(x.dataset.name);
        const c = [...byo.querySelectorAll('[name="comfort"]')].find((x) => x.dataset.name === ro.comfort); if (c) c.checked = true;
        sync();
      }
    }
  }
});
