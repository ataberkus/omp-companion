// Attachments shown above a message box.
import { saveDraft } from '../app/services.js';
import { enhanceButton } from './enhance.js';
import { attached } from './images.js';
import { PDF_ICON, attachLoading, midTrunc, pdfMeta } from './pdf.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { starting } from '../home/start-composer.js';
import { update } from '../thread/view.js';
import { setIfChanged } from '../ui/dom-patch.js';

// The strip's markup. An image's box is reserved from its known size, so a rebuilt <img> never collapses the strip while it
// decodes (a collapsed strip shortens its scroll container and the browser clamps the user's scroll position).
export function attachPreviewHtml(list) {
  return list.map(a => a.image ? `<div class="attach-item"><button type="button" class="btn-reset" data-lightbox aria-label="View ${esc(a.name)} full size"><img${a.pw && a.ph ? ` class="sized" style="--pw:${+a.pw};--ph:${+a.ph}"` : ''} src="${esc(a.preview)}" alt="${esc(a.name)}" title="${esc(a.name)}"></button><button class="btn sm ghost" data-act="removeImage" data-name="${esc(a.name)}" type="button" aria-label="Remove ${esc(a.name)}">✕</button></div>`
    // A PDF: focusable, so Delete or Backspace removes it from the keyboard (see the keydown handler below).
    : `<div class="attach-item attach-pdf${a.loading ? ' loading' : ''}" tabindex="0" role="group" data-pdfchip="${esc(a.name)}" aria-label="${esc(`${a.name}, ${a.video ? "video" : a.file ? "file" : "PDF"}, ${pdfMeta(a)}. Press Delete to remove.`)}" title="${esc(a.title ? `${a.name}\n${a.title}` : a.name)}"${a.loading ? ' aria-busy="true"' : ''}>${a.loading ? '<span class="spinner" aria-hidden="true"></span>' : PDF_ICON}<span class="pdf-chip-text"><span class="pdf-chip-name">${esc(midTrunc(a.name))}</span><span class="pdf-chip-meta">${esc(pdfMeta(a))}</span></span><button class="btn sm ghost" data-act="removeImage" data-name="${esc(a.name)}" type="button" aria-label="Remove ${esc(a.name)}">✕</button></div>`).join('');
}
export function renderAttachments() {
  // New session has no composer render; its ✨ follows the attachments here (an image alone is enhanceable).
  const he = $('#homeEnhance'); if (he && starting()) setIfChanged(he, enhanceButton(S.view, S.home.prompt));
  const preview = $('#imagePreview');
  if (!preview) return;
  const list = attached();
  preview.hidden = !list.length;
  setIfChanged(preview, attachPreviewHtml(list));
  // New session's Start waits for PDFs still being read (its button is not re-rendered by update()).
  const start = starting() && $('[data-act="start"]');
  if (start) {
    const reading = attachLoading(list), offline = S.online === false;
    start.disabled = S.sending.has(S.view) || reading || offline || !S.home.listing;
    if (offline) start.title = 'Available once the companion answers'; else if (reading) start.title = 'Wait until the attachments finish loading'; else start.removeAttribute('title');
  }
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initAttachmentPreview() {
  // Drafts pulled from the companion carry no size: learn it when the first <img> loads, so the next rebuild reserves its box.
  document.addEventListener('load', e => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.closest?.('#imagePreview, .composer-wrap .attach-preview')) return;
    const a = S.attachments.find(x => x.view === S.view && x.image && x.name === img.alt);
    if (a && !(a.pw && a.ph) && img.naturalWidth && img.naturalHeight) { a.pw = img.naturalWidth; a.ph = img.naturalHeight; }
  }, true);
  // Delete or Backspace on a focused PDF chip removes it; focus moves to the next chip, else back to the prompt.
  document.addEventListener('keydown', e => {
    const chip = (e.key === 'Delete' || e.key === 'Backspace') && e.target.closest?.('[data-pdfchip]');
    if (!chip) return;
    e.preventDefault();
    const chips = [...document.querySelectorAll('#imagePreview [data-pdfchip]')], at = chips.indexOf(chip), name = chip.dataset.pdfchip;
    S.attachments = S.attachments.filter(x => x.view !== S.view || x.name !== name);
    update(); renderAttachments(); saveDraft(S.view);
    const next = [...document.querySelectorAll('#imagePreview [data-pdfchip]')];
    (next[Math.min(at, next.length - 1)] || $('#input') || $('#homePrompt'))?.focus();
  });
}
