// Copying text and code blocks.
import { toast } from './toast.js';

export function copy(text, label = 'Copied') {
  const done = ok => ok ? toast(label) : toast('Could not copy', 'err');
  if (navigator.clipboard) { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); return; }
  // Plain-HTTP LAN pages are not a secure context, so navigator.clipboard is missing there.
  const t = document.createElement('textarea');
  t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px';
  document.body.append(t); t.select(); t.setSelectionRange(0, text.length); // iOS ignores select() on readOnly fields
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  t.remove(); done(ok);
}
// A code block's or display formula's Copy button: the code, or the formula's TeX source.
// A Markdown table's button copies the table's source lines.
export const copyBlock = btn => { const tb = btn.closest('.table-block'); if (tb) { copy(tb.dataset.md, 'Table copied'); return; } const m = btn.closest('.math-block'); if (m) copy(m.dataset.tex, 'LaTeX copied'); else copy(btn.closest('.codeblock').querySelector('code').textContent, 'Code copied'); };
