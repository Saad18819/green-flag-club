// Mobile menu for the shared header.
(() => {
  const b = document.querySelector('.gh-burger'), m = document.getElementById('gh-mob');
  if (!b || !m) return;
  b.addEventListener('click', () => { const open = m.hidden; m.hidden = !open; b.setAttribute('aria-expanded', String(open)); });
  m.addEventListener('click', (e) => { if (e.target.closest('a')) { m.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
})();
