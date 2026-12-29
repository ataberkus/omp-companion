// What this device is: phone, touch screen, slow link; and the lean mode those get.
import { S } from './state.js';
import { update } from '../thread/view.js';

// The composer grows with its text up to 40% of the window. On touch screens the cap is a third of what is visible,
// which shrinks while the on-screen keyboard is up, so a long paste never covers the conversation and the toolbar.
export const composerMax = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? (window.visualViewport?.height || window.innerHeight) / 3 : window.innerHeight * 0.4;
// Phones (the drawer layouts' query): everything under the chat (side question, plugins, questions, queue, status, composer)
// gets at most 35% of the visible height, or 50% of what the on-screen keyboard leaves; past that the stack scrolls with
// the composer pinned at its bottom. The keyboard is up when the visible area is well short of the tallest seen at this width.
export const phoneMq = typeof matchMedia === 'function' ? matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 500px)') : null;
export const phone = () => !!phoneMq?.matches;
// Fewer thread parts in the DOM at a time (windowParts), collapsed tool and thought bodies built only once opened
// (activityRow), slower polls while hidden, and html.lean / html.low-data for app.css to drop costly paint effects.
export const coarseMq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
const netInfo = typeof navigator === 'object' ? navigator.connection || null : null;
export const lowData = () => !!netInfo && (netInfo.saveData === true || /^(slow-2g|2g|3g)$/.test(netInfo.effectiveType || ''));
export const lean = () => phone() || !!coarseMq?.matches || lowData();
export function syncLean() { const r = document.documentElement?.classList; r?.toggle('lean', lean()); r?.toggle('low-data', lowData()); }

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initDevice() {
  syncLean();
  coarseMq?.addEventListener?.('change', () => { syncLean(); S.lastSig = ''; update(); });
  netInfo?.addEventListener?.('change', syncLean);
}
