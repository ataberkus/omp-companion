// The page that asks for the access token.
import { main } from './router.js';
import { setToken } from '../core/api.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { setKeyed } from '../ui/dom-patch.js';

export function renderConnect() {
  S.view = 'connect';
  setKeyed($('#list'), []); // not innerHTML: setKeyed's record of the rendered rows must stay true for the next renderList
  for (const el of [$('#inboxBadge'), $('#tabBadge')]) if (el) {
    el.hidden = true; el.closest('a').setAttribute('aria-label', 'Inbox');
  }
  main().innerHTML = `<div class="center"><form class="card" id="connectForm">
      <div class="connect-head"><div class="logo" aria-hidden="true">π</div><div><h2>Connect to your companion</h2><span>OMP Control Room</span></div></div>
      <p>Enter the password set with <code>OMP_WEB_PASSWORD</code>, a device token from Settings › Devices &amp; access, or the token printed by the companion.</p>
      <input id="tokenInput" type="password" placeholder="Password or connection token" aria-label="Password or connection token" autocomplete="current-password" autofocus>
      <button class="btn primary">Connect</button>
    </form></div>`;
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initConnect() {
  $('#disconnect').addEventListener('click', () => setToken(''));
}
