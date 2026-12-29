// Pairing an iPhone.
import { modal } from '../app/services.js';
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { qrSvg } from '../ui/qr.js';
import { toast } from '../ui/toast.js';

export async function openPairIos() {
  const dialog = modal('Devices & access', '<div class="working"><span class="spinner"></span> Checking devices…</div>');
  if (!dialog) return;
  const body = dialog.querySelector('.modal-body');
  let ts, access;
  try { [ts,access] = await Promise.all([api('/tailscale').catch(() => null), api('/devices')]); }
  catch (e) { body.textContent = e.message; return; }
  if (!dialog.isConnected) return;
  const cur = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(location.origin) ? '' : location.origin;
  const candidates = [...new Set([...(ts?.tailnetUrls || []), ...(cur ? [cur] : []), ...(ts?.lanUrls || [])])];
  const defName = ts?.tailscale?.name?.split('.')[0] || 'OMP Companion';
  body.innerHTML = `<div class="pair-fields">
      <label>Companion URL<input id="pairUrl" list="pairUrls" value="${esc(candidates[0] || location.origin)}" autocomplete="off" spellcheck="false"></label>
      <datalist id="pairUrls">${candidates.map(u => `<option value="${esc(u)}">`).join('')}</datalist>
      <label>Device name<input id="pairName" maxlength="80" placeholder="My phone" autocomplete="off"></label>
      <label>Access<select id="pairRole"><option value="read">Read-only · conversations</option><option value="full">Full access · can control this PC</option></select></label>
      <button id="pairCreate" type="button" class="btn primary">Create device token</button>
      <div id="pairResult" role="status"></div>
      <div id="pairedDevices"></div></div>`;
  const get = id => dialog.querySelector('#' + id);
  const date = value => value ? new Date(value).toLocaleString() : 'Never connected';
  const list = () => {
    const names = new Map(access.devices.map(d => [d.id, d.name]));
    get('pairedDevices').innerHTML = `<h3>Devices</h3>${access.devices.map(d => `<div class="paired-row">
        <div><strong>${esc(d.name)}${d.id===access.current ? ' · current' : ''}</strong>
        <small>${d.role==='full' ? 'Full access' : 'Read-only'} · ${esc(date(d.lastSeen))}</small></div>
        ${d.revocable && d.id!==access.current ? `<button class="btn sm ghost" data-revoke="${esc(d.id)}">Revoke</button>` : ''}</div>`).join('')}
        <details><summary>Recent activity</summary>${access.audit.map(a => `<div class="paired-row"><div>${esc(names.get(a.deviceId) || a.deviceId)} · ${esc(a.action)}
          <small>${esc(date(a.at))} · HTTP ${a.status}${a.sessionId ? ' · ' + esc(a.sessionId) : ''}</small></div></div>`).join('')}</details>`;
  };
  list();
  get('pairName').focus();
  get('pairCreate').onclick = async event => {
    const button = event.currentTarget;
    try {
      const name = get('pairName').value.trim();
      if (!name) { get('pairName').focus(); return toast('Enter a device name.', 'err'); }
      const url = new URL(get('pairUrl').value.trim());
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Use a plain HTTP or HTTPS address without credentials.');
      button.disabled = true;
      const { token, device } = await api('/devices', { name, role: get('pairRole').value });
      access.devices.push(device);
      list();
      const payload = JSON.stringify({ url: url.href, name: defName, token });
      const link = 'omp://connect?' + new URLSearchParams({ url: url.href, name: defName });
      get('pairResult').innerHTML = `<p>Scan in OMP Companion on iOS or paste this token in a browser. It is shown only once.</p>
          ${qrSvg(payload)}<input id="pairSecret" aria-label="Device token" readonly value="${esc(token)}">
          <button class="btn sm" id="pairCopyToken">Copy token</button>
          <button class="btn sm ghost" id="pairCopyLink">Copy address only</button>`;
      const copy = async value => {
        try { await navigator.clipboard.writeText(value); toast('Copied'); }
        catch { get('pairSecret').select(); toast('Copy the selected token manually.'); }
      };
      get('pairCopyToken').onclick = () => copy(token);
      get('pairCopyLink').onclick = () => copy(link);
      get('pairSecret').focus();
    } catch (e) { toast(e.message, 'err'); }
    finally { button.disabled = false; }
  };
  get('pairedDevices').addEventListener('click', async event => {
    const button = event.target.closest('[data-revoke]');
    if (!button) return;
    if (!button.dataset.confirm) { button.dataset.confirm = 'yes'; button.textContent = 'Confirm revoke'; return; }
    button.disabled = true;
    try {
      await api('/devices/revoke', { id: button.dataset.revoke });
      get('pairResult').replaceChildren();
      access = await api('/devices');
      list(); toast('Device disconnected');
    } catch (e) { button.disabled = false; toast(e.message, 'err'); }
  });
}
