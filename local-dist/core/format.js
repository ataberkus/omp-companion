const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const base = p => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');
const norm = p => String(p || '').replace(/\//g, '\\').toLowerCase();
// toLocale*String with options builds a new ICU formatter on every call (50-250 µs; a render makes hundreds), so ago() and
// clock() share one each. One older than a second is rebuilt, so a time-zone or locale change still shows within a second.
const fmts = {};
const dateFmt = (k, locale, opts) => { const f = fmts[k], now = Date.now(); return f && now - f.at < 1000 ? f.fmt : (fmts[k] = { fmt: new Intl.DateTimeFormat(locale, opts), at: now }).fmt; };
const ago = iso => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!isFinite(s)) return '';
  if (s < 45) return 'now';
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  if (s < 86400 * 7) return Math.round(s / 86400) + 'd';
  return dateFmt('ago', 'en', { month: 'short', day: 'numeric' }).format(new Date(iso));
};
// ago() yields '5m' or a date; only relative units read well with "ago".
const agoText = iso => { const a = ago(iso); return /\d[mhd]$/.test(a) ? a + ' ago' : a === 'now' ? 'just now' : a ? 'on ' + a : ''; };
const clock = iso => { const d = new Date(iso); return isNaN(d) ? '' : dateFmt('clock', undefined, { hour: '2-digit', minute: '2-digit' }).format(d); }; // numeric only, so the system's 12/24h choice stays
// Bounded memo: a hit moves the key to the newest end, the oldest entry falls out past `cap`.
function memo(cache, key, fn, cap = 400) {
  if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
  const v = fn();
  cache.set(key, v);
  if (cache.size > cap) cache.delete(cache.keys().next().value);
  return v;
}
const trim = (map, cap) => { while (map.size > cap) map.delete(map.keys().next().value); };
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmtTokens = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
const STATUS = { queued: 'Starting', running: 'Working', review: 'Ready for review', paused: 'Idle', error: 'Error', done: 'Done', history: 'OMP history', cliBusy: 'Working in a terminal', cliIdle: 'Open in a terminal' };

export { $, esc, base, norm, ago, agoText, clock, memo, trim, reduceMotion, fmtTokens, STATUS };
