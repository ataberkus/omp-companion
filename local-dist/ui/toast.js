// Short messages at the bottom of the window.
import { $ } from '../core/format.js';

export function toast(msg, kind = '', action) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  if (kind === 'err') el.setAttribute('role', 'alert');
  else if (kind === 'warn') el.setAttribute('role', 'status');
  el.textContent = msg;
  // A long warning is cut to a few lines (app.css); hover shows it whole, screen readers read it whole.
  if (kind === 'warn') el.title = msg;
  if (action) { const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = action.label; b.onclick = () => { el.remove(); action.run(); }; el.appendChild(b); }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : action || kind === 'warn' ? 8000 : 3500);
  return el;
}
