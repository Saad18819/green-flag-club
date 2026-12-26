// Homepage: box picker, shelf arrows, how-it-works steps, mobile price bar.
(() => {
  const TIERS = { TIER_5: ['Classic', 899], TIER_7: ['Signature', 1299], TIER_9: ['Ultimate', 1799] };
  const PLANS = { every: ['every cycle', 0.10, 'A box before every period.'], flex: ['flex', 0.05, 'We hold it until you reply SEND.'], once: ['just once', 0, 'One box, no plan.'] };
  const inr = (n) => '₹' + n.toLocaleString('en-IN');
  const picker = document.querySelector('[data-picker]');
  if (picker) {
    const q = (s) => picker.querySelector(s);
    const sync = () => {
      const size = q('[name="size"]:checked').value, plan = q('[name="plan"]:checked').value;
      picker.querySelectorAll('[data-seg]').forEach((seg) => {
        const labels = [...seg.querySelectorAll('label')];
        const i = labels.findIndex((l) => l.querySelector('input').checked);
        seg.style.setProperty('--i', i);
        labels.forEach((l, j) => l.classList.toggle('on', j === i));
      });
      const [name, base] = TIERS[size], [pname, off, note] = PLANS[plan];
      const price = Math.round(base * (1 - off));
      q('[data-price]').textContent = inr(price);
      q('[data-save]').innerHTML = off ? `<s>${inr(base)}</s><br><b>You save ${inr(base - price)}</b>` : '';
      q('[data-pnote]').textContent = note;
      const qs = `?size=${size}&plan=${plan}`;
      document.querySelectorAll('[data-go]').forEach((a) => { a.href = a.dataset.go + qs; });
      const mp = document.querySelector('[data-mprice]'), ml = document.querySelector('[data-mlabel]');
      if (mp) { mp.textContent = inr(price); ml.textContent = `${name}, ${pname}`; }
    };
    picker.addEventListener('change', sync); sync();
  }
  const rail = document.querySelector('[data-rail-list]');
  document.querySelectorAll('[data-rail]').forEach((b) => b.addEventListener('click', () => rail.scrollBy({ left: +b.dataset.rail * 320, behavior: 'smooth' })));
  const vis = document.querySelector('.steps-vis'), steps = [...document.querySelectorAll('[data-steps] .step')];
  const pick = (i) => { steps.forEach((s, j) => { if (j === i) s.setAttribute('aria-current', 'step'); else s.removeAttribute('aria-current'); }); vis.dataset.step = i; };
  steps.forEach((s, i) => { s.addEventListener('click', () => pick(i)); s.addEventListener('mouseenter', () => pick(i)); });
  const bar = document.querySelector('[data-mbar]'), boxes = document.getElementById('boxes');
  if (bar && boxes) {
    const upd = () => { const past = boxes.getBoundingClientRect().bottom < 0; bar.classList.toggle('show', past); bar.setAttribute('aria-hidden', String(!past)); bar.querySelector('a').tabIndex = past ? 0 : -1; };
    addEventListener('scroll', upd, { passive: true }); addEventListener('resize', upd); upd();
  }
})();
