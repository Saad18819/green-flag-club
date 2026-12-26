// Mobile menu for the shared header.
(() => {
  const b = document.querySelector('.gh-burger'), m = document.getElementById('gh-mob');
  if (!b || !m) return;
  b.addEventListener('click', () => { const open = m.hidden; m.hidden = !open; b.setAttribute('aria-expanded', String(open)); });
  m.addEventListener('click', (e) => { if (e.target.closest('a')) { m.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
})();
// Header link says "My account" once someone has signed in on this browser.
try { if (localStorage.getItem('gfc-signed-in')) document.querySelectorAll('[data-acct-link]').forEach((a) => { a.textContent = 'My account'; }); } catch { /* storage blocked */ }
