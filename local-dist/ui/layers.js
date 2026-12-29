// Dialogs, bottom sheets and menus share focus, escape and return-to-trigger
// behaviour. Confirmations can sit above an editor without discarding its draft.
export function createLayers({ $, S, esc, toast, closePicker, closeThinkMenu, closeUsage }) {
  const focusable = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,a[href],[tabindex="0"]';
  const targets = el => [...el.querySelectorAll(focusable)].filter(n => n.getClientRects?.().length);
  const trigger = el => el?.closest?.('.menu')?.querySelector('[data-act="menu"]') || el;
  const restore = el => {
    const target = el?.isConnected && el.offsetParent !== null ? el : $('#input');
    target?.focus({ preventScroll: true });
  };
  function closeMenu(menu) {
    if (!menu) return;
    const btn = menu.querySelector('[data-act="menu"]') || menu._opener;
    menu.classList.remove('open');
    btn?.setAttribute('aria-expanded', 'false');
    if (menu.id === 'mathSize') document.querySelectorAll('[data-act="mathSize"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    if (menu.contains(document.activeElement)) restore(btn);
  }
  function closeMenus() { document.querySelectorAll('.menu.open').forEach(closeMenu); }
  function toggleMenu(menu, btn) {
    const open = !menu.classList.contains('open');
    closeMenus();
    if (open) {
      menu.classList.add('open');
      menu._opener = btn;
      btn.setAttribute('aria-expanded', 'true');
      const pop = menu.querySelector('.menu-pop');
      pop.setAttribute('role', 'group');
      pop.setAttribute('aria-label', btn.getAttribute('aria-label') || 'Actions');
      targets(pop)[0]?.focus({ preventScroll: true });
    }
    return open;
  }
  function closeCtx() {
    const m = $('#ctxMenu');
    if (!m) return;
    const back = m.contains(document.activeElement);
    m.remove();
    if (back) restore(m._item);
  }
  function contextMenu(opener, label, className = '') {
    closeCtx();
    closeMenus();
    const el = document.createElement('div');
    el.id = 'ctxMenu';
    el.className = 'menu-pop ctx-menu ' + className;
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', label);
    el._item = opener;
    return el;
  }
  function showContextMenu(el, point) {
    document.body.appendChild(el);
    const r = el._item.getBoundingClientRect();
    const left = point?.left ?? (el._row ? r.right - el.offsetWidth : r.left);
    const top = point?.top ?? (r.bottom + 4 + el.offsetHeight <= innerHeight - 4 ? r.bottom + 4 : r.top - 4 - el.offsetHeight);
    el.style.left = Math.max(4, Math.min(left, innerWidth - el.offsetWidth - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(top, innerHeight - el.offsetHeight - 4)) + 'px';
    el.querySelector('button')?.focus({ preventScroll: true });
  }

  function dialog(id, title, body, back) {
    const el = document.createElement('div');
    el.id = id;
    el.className = 'modal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', title);
    el._returnFocus = back;
    el.innerHTML = `<div class="modal-card"><div class="modal-head"><strong>${esc(title)}</strong><button type="button" class="btn sm ghost" data-modal-close aria-label="Close">✕</button></div><div class="modal-body">${body}</div></div>`;
    document.body.appendChild(el);
    return el;
  }
  function modal(title, body) {
    const back = trigger(document.activeElement);
    if (pending || !closeModal()) {
      if ($('#modal')?._planOwner) toast('Wait for the current dialog to finish.', 'err');
      return null;
    }
    closeMenus();
    const el = dialog('modal', title, body, back);
    (el.querySelector('.modal-body textarea, .modal-body input:not([type="hidden"]):not(:disabled), .modal-body button:not(:disabled)') || el.querySelector('[data-modal-close]'))?.focus();
    return el;
  }
  function closeModal() {
    const el = $('#modal');
    if (!el) return true;
    if (el._planOwner && S.planBusy.has(el._planOwner)) return false;
    if (el._beforeClose && !el._beforeClose()) return false;
    const focus = el._returnFocus;
    el.remove();
    restore(focus);
    return true;
  }
  let pending;
  function cancelChoice() { pending?.finish(null); }
  function ask(title, text, { value, action = 'Continue', multiline = false, repeats = false } = {}) {
    if (pending) return Promise.resolve(null);
    const back = trigger(document.activeElement);
    closeMenus();
    const input = value === undefined ? '' : multiline
      ? `<textarea name="answer" aria-label="${esc(title)}" rows="4" required>${esc(value)}</textarea>`
      : `<input name="answer" aria-label="${esc(title)}" autocomplete="off" value="${esc(value)}" required>`;
    const count = repeats ? '<label>Repeats after the first turn <input type="number" name="count" min="1" step="1" value="2" required></label>' : '';
    const el = dialog('choice', title, `<form>${text ? `<p id="choice-detail">${esc(text)}</p>` : ''}${input}${count}<div class="question-actions"><button type="button" class="btn" data-modal-close>Cancel</button><button type="submit" class="btn primary">${esc(action)}</button></div></form>`, back);
    if (text) el.setAttribute('aria-describedby', 'choice-detail');
    const parent = $('#modal') || $('#app');
    if (parent) parent.inert = true;
    const field = el.querySelector('[name="answer"]');
    return new Promise(resolve => {
      const finish = answer => {
        if (pending?.el !== el) return;
        pending = null;
        el.remove();
        if (parent) parent.inert = false;
        restore(back);
        resolve(answer);
      };
      pending = { el, finish };
      el.addEventListener('click', e => {
        e.stopPropagation();
        if (e.target.closest('[data-modal-close]') || (e.target === el && (!field || field.value === value))) finish(null);
      });
      el.addEventListener('submit', e => {
        e.preventDefault();
        e.stopPropagation();
        if (!field) return finish(true);
        const answer = field.value.trim();
        if (!answer) { field.focus(); return; }
        if (repeats) {
          // The text box is a prompt. Never interpret its first words as /loop shell options.
          if (/^--(while|until)(?:\s|=|$)/i.test(answer)) return toast('Enter a prompt without a shell condition.', 'err');
          const n = Number(el.querySelector('[name="count"]').value);
          if (!Number.isSafeInteger(n) || n < 1) return toast('Enter a positive number of repeats.', 'err');
          return finish({ answer, count: n });
        }
        finish(answer);
      });
      (field || el.querySelector('form [data-modal-close]')).focus();
      field?.select();
    });
  }
  const askConfirmation = async (text, action) => !!await ask('Confirm action', text, { action });
  const askText = (title, value = '') => ask(title, '', { value, action: 'Save' });

  // Capture keys for nested confirmations before queue editors or app shortcuts.
  document.addEventListener('keydown', e => {
    if (!pending) return;
    e.stopImmediatePropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); cancelChoice(); }
    else if (e.key === 'Tab') cycleFocus(pending.el, e);
  }, true);
  function cycleFocus(el, e) {
    const items = targets(el), first = items[0], last = items.at(-1);
    const focus = document.activeElement;
    if (!el.contains(focus) || focus === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }
  function layerKey(e) {
    const menu = $('#ctxMenu') || $('#thinkMenu') || $('#advMenu') || $('.menu.open .menu-pop');
    const top = $('#lightbox') || (S.picker && $('#picker .picker')) || $('#modal') || $('#usagePanel') || menu;
    if (!top) return false;
    if (e.key === 'Tab') { cycleFocus(top, e); return true; }
    if (menu && top === menu && ['ArrowDown', 'ArrowUp'].includes(e.key) && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) {
      e.preventDefault();
      const items = targets(menu), i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      return true;
    }
    if (e.key !== 'Escape' || top.id === 'lightbox') return false;
    e.preventDefault();
    e.stopPropagation();
    if (S.picker) closePicker();
    else if (top.id === 'modal') closeModal();
    else if (top.id === 'ctxMenu') closeCtx();
    else if (top.id === 'usagePanel') { closeUsage(); restore(trigger(top._btn)); }
    else if (menu?.closest('.menu')) closeMenu(menu.closest('.menu'));
    else closeThinkMenu();
    return true;
  }
  const overlayOpen = () => !!(pending || S.picker || $('#modal') || $('#lightbox') || $('#ctxMenu') || $('.menu.open'));
  return { modal, closeModal, toggleMenu, closeMenu, closeMenus, contextMenu, showContextMenu, closeCtx, ask, askText, askConfirmation, cancelChoice, overlayOpen, layerKey };
}
