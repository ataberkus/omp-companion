// Updating the page without losing focus, scroll, selection or open groups.

// Rebuilding a container via innerHTML detaches a native <select>, which immediately closes its open popup even when
// keepFocus() focuses the replacement. When the new markup still holds the same direct-child <select> with the same
// options, patch its siblings around the live node and sync its value/attributes in place instead.
function patchAroundSelect(el, sel, html) {
  if (!sel || sel.parentElement !== el) return false;
  const key = attrSel(sel);
  if (!key || key === 'select') return false;
  const t = document.createElement('template');
  if (!t.content) return false;
  t.innerHTML = html;
  const match = t.content.querySelector(key);
  if (!match || match.parentNode !== t.content) return false;
  const sameOpts = sel.options && match.options && sel.options.length === match.options.length
    && [...sel.options].every((o, i) => o.value === match.options[i].value && o.textContent === match.options[i].textContent);
  if (!sameOpts) return false;
  const keep = uiState(el, false);
  while (sel.previousSibling) sel.previousSibling.remove();
  while (sel.nextSibling) sel.nextSibling.remove();
  while (t.content.firstChild && t.content.firstChild !== match) el.insertBefore(t.content.firstChild, sel);
  match.remove();
  el.appendChild(t.content);
  if (sel.disabled !== match.disabled) sel.disabled = match.disabled;
  for (const a of ['title', 'aria-label']) {
    const v = match.getAttribute(a);
    if (v == null) sel.removeAttribute(a);
    else if (sel.getAttribute(a) !== v) sel.setAttribute(a, v);
  }
  const want = match.querySelector('option[selected]')?.value ?? match.options?.[0]?.value;
  if (want != null && sel.value !== want) sel.value = want;
  restoreUi(el, keep);
  return true;
}
export function setIfChanged(el, html) {
  if (el._html === html) return;
  const active = document.activeElement;
  const sel = (active?.tagName === 'SELECT' && el.contains(active) ? active : null) || el.querySelector('select.enhance-mode[data-enhmode]');
  if (sel && patchAroundSelect(el, sel, html)) { el._html = html; return; }
  const open = el.querySelector('.menu.open'), top = open?.querySelector('.menu-pop')?.scrollTop;
  swapHtml(el, html); el._html = html;
  const menu = open && el.querySelector(open.classList.contains('app-menu') ? '.menu.app-menu' : '.menu');
  if (!menu) return;
  menu.classList.add('open'); menu.querySelector('[data-act="menu"]')?.setAttribute('aria-expanded', 'true');
  // Polls re-render the topbar while its ⋯ menu is open; swapHtml restored offsets while the new .menu-pop was still
  // display:none (and by a child-index path that shifts when a topbar button comes or goes), so the scrolled menu jumped to its top.
  const pop = menu.querySelector('.menu-pop');
  if (pop && top) { pop.scrollTop = top; touched.add(pop); }
}
// A container rendered as [key, html] parts, one element each. Unchanged parts keep their element (polls must not
// recreate rows: that drops hover, text selection and running animations, and re-parsing a long thread on every poll
// cost more than the rest of the page together), changed parts are rebuilt, moved ones moved; scroll offsets and
// <details> state the renderers don't track carry over into a rebuilt part, as in swapHtml. The container is rewritten
// whole when it doesn't hold exactly the elements rendered last (first or empty render, or written elsewhere since),
// when keys repeat, or when a changed part is not one element.
// A part may carry a nest, [key, html, { head, sum, kids }]: its markup is head (the element's start tag), a <summary>
// holding sum, then one element holding kids, [key, html] parts of their own. While head stays the same, a change patches
// the element in place, the summary's content and the kids through setKeyed: the live activity group changes every poll,
// mostly in its last row, and its other rows keep their elements (open diffs stay laid out, UI state carries per row).
const nested = n => n?.children?.length === 2 && n.firstElementChild.tagName === 'SUMMARY';
// The kids' elements as setKeyed's record, so the first patch of a nest doesn't rewrite them whole.
const nestInit = (n, x) => { const c = n?.lastElementChild; if (c?.children?.length === x.kids.length) { c._parts = x.kids; c._nodes = [...c.children]; } };
export function setKeyed(el, parts) {
  const prev = el._parts, nodes = el._nodes, kids = el.children, keys = new Set(parts.map(p => p[0])), unique = keys.size === parts.length;
  el._parts = parts; el._nodes = null;
  let built = null;
  if (unique && prev?.length && nodes?.length === prev.length && kids?.length === nodes.length && nodes.every((n, i) => kids[i] === n)) {
    const old = new Map(prev.map(([k, h, x], i) => [k, { h, x, n: nodes[i] }])), patch = new Map();
    built = new Map();
    for (const [k, h, x] of parts) {
      const o = old.get(k);
      if (o?.h === h) continue;
      if (x && o?.x?.head === x.head && nested(o.n)) { patch.set(k, x); continue; }
      const t = document.createElement('template'); t.innerHTML = h;
      const c = t.content, n = c.firstElementChild;
      if (!n || c.children.length !== 1 || [...c.childNodes].some(x => x !== n && (x.nodeType !== 3 || x.data.trim()))) { built = null; break; }
      if (x) nestInit(n, x);
      built.set(k, n);
    }
    if (built) {
      const out = [], carry = [];
      keepFocus(el, () => {
        // Dropped parts go first: one left at the insertion point would make every later part move.
        for (const [k, o] of old) if (!keys.has(k)) o.n.remove();
        let next = el.firstElementChild;
        for (const [k] of parts) {
          const f = built.get(k);
          let n = old.get(k)?.n;
          if (f) { if (n) { carry.push([f, uiState(n, true)]); if (n === next) next = n.nextElementSibling; n.remove(); } n = f; }
          else if (patch.has(k)) { const x = patch.get(k); if (x.sum !== old.get(k).x.sum) n.firstElementChild.innerHTML = x.sum; setKeyed(n.lastElementChild, x.kids); }
          if (n === next) next = n.nextElementSibling; else el.insertBefore(n, next);
          out.push(n);
        }
      });
      for (const [n, keep] of carry) restoreUi(n, keep);
      el._nodes = out;
      return;
    }
  }
  swapHtml(el, parts.map(p => p[1]).join(''));
  el._nodes = unique && el.children?.length === parts.length ? [...el.children] : null;
  el._nodes?.forEach((n, i) => { if (parts[i][2]) nestInit(n, parts[i][2]); });
}
// Rebuilding innerHTML resets scroll offsets and <details> the renderers don't track themselves.
// Carry them over, keyed by the nearest keyed ancestor plus the child-index path below it.
export const touched = new Set();
const ANCHORS = ['rid', 'gid', 'remember', 'key'];
function uiKey(root, n) {
  const path = [];
  for (; n && n !== root; n = n.parentElement) {
    const a = ANCHORS.find(k => n.dataset[k] != null);
    if (a) return { a, v: n.dataset[a], path };
    path.unshift([...n.parentElement.children].indexOf(n));
  }
  return { path };
}
const findUi = (el, k) => { let n = k.a ? el.querySelector(`[data-${k.a}="${CSS.escape(k.v)}"]`) : el; for (const i of k.path) n = n?.children[i]; return n; };
// Re-render a container without losing the focused control, its caret, or text typed but not saved yet. The control is found
// again by id, or by its data-*/name attributes inside the nearest keyed ancestor; else by a unique data-* match, else by its
// path under the nearest anchor. Focus is only moved back when the render dropped it (to body or nowhere); focus outside root is never touched.
const attrSel = n => n.id ? '#' + CSS.escape(n.id) : n.tagName.toLowerCase() + [...n.attributes].filter(a => a.name.startsWith('data-') || a.name === 'name').map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
export function keepFocus(root, render) {
  const a = document.activeElement;
  if (!root || !a || a === root || !root.contains(a)) return render();
  const host = !a.id && a.parentElement?.closest('[data-question],[data-row],[data-plugin],form');
  const keyed = !!(host && root.contains(host)), own = attrSel(a), sel = (keyed ? attrSel(host) + ' ' : '') + own;
  const exact = !!a.id || keyed, named = own !== a.tagName.toLowerCase();
  let path = null; try { path = uiKey(root, a); } catch {}
  const text = a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit)$/.test(a.type));
  const v = text ? a.value : null, s0 = text ? a.selectionStart : null, s1 = text ? a.selectionEnd : null;
  render();
  const now = document.activeElement;
  if (now && now !== document.body && now !== a) return; // the render (or a nested keepFocus) already placed focus elsewhere
  let n = exact ? root.querySelector(sel) : null;
  if (!n && named) { const same = root.querySelectorAll(own); if (same.length === 1) n = same[0]; }
  if (!n && path) n = findUi(root, path);
  if (!n || n === root || n === now || !n.focus) return;
  if (text && n.value !== v) n.value = v;
  n.focus({ preventScroll: true });
  if (text && s0 != null) try { n.setSelectionRange(s0, s1); } catch {}
}
// Scroll offsets and <details> state below root (root's own too with self) that the renderers don't track, to carry over a rebuild.
function uiState(root, self) {
  const keep = [];
  for (const n of touched) {
    if (!n.isConnected) { touched.delete(n); continue; }
    if (root.contains(n) && (self || n !== root)) keep.push({ ...uiKey(root, n), top: n.scrollTop, left: n.scrollLeft, open: n.tagName === 'DETAILS' ? n.open : null, stick: n.matches?.('.job-thought pre') && n.scrollHeight - n.scrollTop - n.clientHeight < 8 });
  }
  return keep;
}
function restoreUi(root, keep) {
  for (const k of keep) {
    const n = findUi(root, k);
    if (!n) continue;
    if (k.open != null && n.tagName === 'DETAILS') n.open = k.open;
    n.scrollTop = k.stick ? n.scrollHeight : k.top; n.scrollLeft = k.left;
    touched.add(n);
  }
}
export function swapHtml(el, html) {
  const keep = uiState(el, false);
  keepFocus(el, () => { el.innerHTML = html; });
  restoreUi(el, keep);
}
