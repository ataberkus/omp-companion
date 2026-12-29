// Runs before the page paints (app.js loads at the end of <body>): the saved theme, density, sidebar width and folded
// sidebar apply without a flash.
try {
  const root = document.documentElement;
  const t = localStorage.getItem('omp-theme');
  if (t && t !== 'system') root.dataset.theme = t; // settings/appearance.js drops a name it doesn't know
  root.dataset.density = localStorage.getItem('omp-density') === 'comfortable' ? 'comfortable' : 'compact';
  const w = Number(localStorage.getItem('omp-side-w'));
  if (w >= 220 && w <= 520) root.style.setProperty('--side-w', w + 'px');
  if (localStorage.getItem('omp-side-collapsed') === '1') root.classList.add('side-collapsed');
} catch {}
// Phones, touch screens and data-saving or slow links get html.lean (and .low-data) before the first paint, so app.css
// drops its costly effects from the start; core/device.js keeps the classes current (rotation, a changed connection).
try {
  const c = navigator.connection, low = !!c && (c.saveData === true || /^(slow-2g|2g|3g)$/.test(c.effectiveType || ''));
  const lean = low || matchMedia('(max-width: 820px), (pointer: coarse)').matches;
  if (lean) document.documentElement.classList.add('lean');
  if (low) document.documentElement.classList.add('low-data');
} catch {}
// A desktop update can land between fetching HTML and loading its graph.
window.addEventListener('error', e => {
  if (e.target?.type !== 'module' || !e.target.src) return;
  try {
    const key = 'omp-retry-graph';
    if (Date.now() - Number(sessionStorage.getItem(key)) < 30000) return;
    sessionStorage.setItem(key, String(Date.now()));
    location.reload();
  } catch {}
}, true);

// The shell never caches authenticated pages. A failed registration still
// leaves the ordinary dashboard available over the same connection.
if (window.isSecureContext && 'serviceWorker' in navigator) {
  window.ompServiceWorker = navigator.serviceWorker.register('/service-worker.js', { scope: '/', updateViaCache: 'none' }).catch(() => null);
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    window.ompInstall = event;
  });
}
