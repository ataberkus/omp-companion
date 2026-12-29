// Placeholders in the shape of what is loading.
import { esc } from '../core/format.js';

export const SKEL_LIST = `<div class="skel-list" role="status" aria-label="Loading sessions">${'<div class="skel-row" aria-hidden="true"><span class="skel dot"></span><span class="skel t"></span><span class="skel a"></span><span class="skel m"></span></div>'.repeat(9)}</div>`;
export const SKEL_SET = (rows = 6) => `<div class="skel-set" aria-hidden="true"><span class="skel h"></span>${'<div class="skel-set-row"><div><span class="skel n"></span><span class="skel d"></span></div><span class="skel c"></span></div>'.repeat(rows)}</div>`;
export const loadingThread = label => `<div class="working" role="status"><span class="spinner"></span> ${esc(label)}</div><div class="skel-thread" aria-hidden="true"><span class="skel u"></span><span class="skel l"></span><span class="skel l2"></span><span class="skel l3"></span><span class="skel u"></span><span class="skel l"></span><span class="skel l2"></span></div>`;

export const CHEV = '<svg class="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 2l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
