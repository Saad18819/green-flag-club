// Trusted server-side catalogue. Items come from js/data.js (the single source of truth the quiz also uses).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rupeesToPaise } from './money.mjs';

export const TIERS = Object.freeze({
  TIER_5: { name: 'Classic', n: 5, price: rupeesToPaise(899) },
  TIER_7: { name: 'Signature', n: 7, price: rupeesToPaise(1299) },
  TIER_9: { name: 'Ultimate', n: 9, price: rupeesToPaise(1799) },
});
export const NAME_TAG_PAISE = rupeesToPaise(99);
export const COURIER_PAISE = rupeesToPaise(79);
// DEV-ONLY DEFAULT: free hub delivery when the pincode starts with 400 (Mumbai) or 4006/4007 (Thane/Navi Mumbai).
// The real serviceable-pincode list is a business input (see docs/OPEN_QUESTIONS.md).
export const isHubPincode = (pin) => /^400\d{3}$/.test(pin) || /^4006\d{2}$/.test(pin) || /^4007\d{2}$/.test(pin);

let cache;
// Where js/data.js can live: next to lib/ in the repo, or inside the packaged function (Netlify's included_files
// land under LAMBDA_TASK_ROOT / the working directory, and a bundled function's import.meta.url points elsewhere).
function candidatePaths() {
  const out = [];
  try { out.push(fileURLToPath(new URL('../js/data.js', import.meta.url))); } catch { /* ignore */ }
  for (const root of [process.env.LAMBDA_TASK_ROOT, process.cwd(), '/var/task']) if (root) out.push(`${root}/js/data.js`);
  return out;
}
export function loadItems(path) {
  if (cache) return cache;
  let src;
  const tried = path ? [path] : candidatePaths();
  for (const p of tried) { try { src = readFileSync(p, 'utf8'); break; } catch { /* try next */ } }
  if (src === undefined) throw new Error('catalog_unavailable: js/data.js not found');
  const json = src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1);
  const { items } = JSON.parse(json);
  cache = new Map(items.map((it) => [it.id, Object.freeze({ id: it.id, name: it.n, kind: it.k, premiumPaise: rupeesToPaise(it.p) })]));
  return cache;
}
