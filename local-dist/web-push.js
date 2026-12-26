// Notification permission and install prompts must follow an explicit user gesture.
export function webPushSettings({ $, S, api, esc, modal, toast }) {
  let active = false;
  const enabled = () => active && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  const button = () => S.role === 'read' ? '' : '<button type="button" class="btn sm" data-web-push>Install app &amp; web push…</button>';
  const post = (action, sub) => api('/web-push', { action, subscription: sub.toJSON() });
  const keyBytes = key => Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(key.length/4)*4,'=')), x => x.charCodeAt(0));
  const install = () => window.ompInstall ? '<button type="button" class="btn" data-pwa="install">Install app</button>' :
    window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone ? '<p>Installed on this device.</p>' :
      '<p>To install, open the browser menu and choose Install app or Add to Home Screen. On iPhone or iPad, use Share in Safari and launch the app from the Home Screen before enabling push.</p>';
  const registration = async () => {
    const worker = await window.ompServiceWorker;
    if (!worker) throw new Error('The service worker did not start. Check site permissions and reload the dashboard.');
    return navigator.serviceWorker.ready;
  };

  async function open() {
    if (!window.isSecureContext) {
      const port = Number(location.port || 80);
      modal('Install app & web push', `<p>Browsers require HTTPS for installation and background push. This dashboard is using plain HTTP.</p>
        <p>On the companion computer, install and sign in to Tailscale, then run</p><pre class="wt-output">tailscale serve --bg http://127.0.0.1:${port}</pre>
        <p>Use the HTTPS address Tailscale prints on this device. Sign in with a device token or your configured password. Tailscale Serve keeps the dashboard inside your tailnet.</p>`);
      return;
    }
    const el = modal('Install app & web push', '<section data-pwa-panel aria-live="polite"></section>');
    if (!el) return;
    const area = el.querySelector('[data-pwa-panel]');
    let worker, sub, key;
    function paint(detail = '') {
      const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
      const actions = active ? '<button class="btn sm" data-pwa="test">Send test</button><button class="btn sm" data-pwa="disable">Disable web push</button>' :
        blocked ? '<p>Notifications are blocked. Allow them in this site’s browser settings and try again.</p>' :
          '<button class="btn primary" data-pwa="enable">Enable web push</button>';
      area.innerHTML = install() + '<h3>Session notifications</h3><p>Get an alert when a session finishes, needs an answer or fails, even with the dashboard closed. Message text stays off the lock screen.</p>'
        + (detail ? `<p>${esc(detail)}</p>` : `<div class="wt-acts">${actions}</div>`);
    }
    if (!window.PushManager || !window.Notification || !navigator.serviceWorker) {
      paint('This browser does not offer background push here. Use a supported browser or open the installed app.');
    } else {
      paint('Checking this browser…');
      try {
        worker = await registration();
        sub = await worker.pushManager.getSubscription();
        active = !!sub && (await post('status', sub)).enabled;
        key = (await api('/web-push')).publicKey;
        paint();
      } catch (e) { paint(e.message); }
    }
    area.addEventListener('click', async event => {
      const b = event.target.closest('[data-pwa]');
      if (!b || b.disabled) return;
      b.disabled = true;
      try {
        switch (b.dataset.pwa) {
          case 'install':
            await window.ompInstall?.prompt();
            window.ompInstall = null;
            break;
          case 'enable':
            if (await Notification.requestPermission() !== 'granted') throw new Error('Allow notifications in your browser’s site settings to enable push.');
            sub ||= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
            active = (await post('subscribe', sub)).enabled;
            toast('Web push enabled');
            break;
          case 'disable':
            await post('unsubscribe', sub);
            active = false;
            await sub.unsubscribe();
            sub = null;
            toast('Web push disabled');
            break;
          case 'test':
            await post('test', sub);
            toast('Sent a test notification');
            break;
        }
        if (worker && key) paint();
      } catch (e) { toast(e.message, 'err'); }
      finally { b.disabled = false; }
    });
  }
  function onClick(e) {
    if (!e.target?.closest?.('[data-web-push]')) return false;
    void open().catch(err => toast(err.message, 'err'));
    return true;
  }
  // Restore the state without prompting. If the server was reinstalled, keep
  // browser alerts enabled until a new push subscription has been registered.
  if (typeof window !== 'undefined' && window.ompServiceWorker && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    void registration().then(worker => worker.pushManager.getSubscription()).then(async sub => {
      if (sub && S.token) active = (await post('status',sub)).enabled;
    }).catch(() => {});
  }
  return { button, enabled, onClick };
}
