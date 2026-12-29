import { $, esc } from '../core/format.js';

export function createSpend({ S, api, current, SKEL_SET, main, usd4, keepFocus }) {
  // ---------- spend ----------
  S.spend = { rows: null, error: '', syncing: false, syncError: '', q: '' };
  let spendModels = [];
  // The model table alone follows the search box, so typing keeps its focus and the page doesn't move.
  function spendModelRows() {
    const words = S.spend.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = words.length ? spendModels.filter(([k]) => words.every(w => k.toLowerCase().includes(w))) : spendModels;
    return shown.map(([k, v]) => `<tr><td class="model">${esc(k).replaceAll('/', '/<wbr>')}</td><td class="num">${usd4(v.today)}</td><td class="num">${usd4(v.month)}</td><td class="num">${usd4(v.all)}</td></tr>`).join('') || `<tr><td colspan="4" class="muted">${words.length ? 'No model matches your search.' : 'No usage recorded yet.'}</td></tr>`;
  }
  let spendPoll;
  function buildSpend() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18v14H3ZM9 5v14"/></svg></button>
      <div class="title-block"><h1>Spend</h1><div class="meta"><span title="From OMP's usage stats and the Claude Code, Codex CLI and Antigravity CLI sessions run here">Dollar cost per model, all engines</span></div></div>
      <div class="actions"><button class="btn sm ghost" data-act="spendReload" title="Sync OMP usage stats again" aria-label="Reload spend">↻ <span class="lbl">Reload</span></button></div></div>
      <div class="settings"><div class="set-main" id="spend"></div></div>`;
    renderSpend(); loadSpend();
  }
  // `sync` starts an `omp stats` ingest on the companion; while it runs, poll the DB without starting another one.
  async function loadSpend(sync = true) {
    clearTimeout(spendPoll);
    try { const d = await api('/spend' + (sync ? '?sync=1' : '')); Object.assign(S.spend, { rows: d.rows, error: '', syncing: d.syncing, syncError: d.syncError || '' }); }
    catch (e) { Object.assign(S.spend, { error: e.message, syncing: false }); }
    if (current().kind !== 'spend') return;
    renderSpend();
    if (S.spend.syncing) spendPoll = setTimeout(() => { if (current().kind === 'spend') loadSpend(false); }, 3000);
  }
  function renderSpend() {
    const el = $('#spend');
    if (!el) return;
    const { rows, error, syncing, syncError } = S.spend;
    const note = error || syncError ? `<div class="msg system err" style="margin-top:16px"><div class="bubble">${esc(error || `OMP usage stats did not sync: ${syncError}`)}</div></div>` : syncing ? `<div class="working" style="margin-top:16px"><span class="spinner"></span> Syncing new sessions into OMP's usage stats…${rows ? ' Figures update when it finishes.' : ''}</div>` : '';
    if (!rows) { el.innerHTML = note || `<div class="skel-cards" role="status" aria-label="Loading OMP usage stats">${'<div aria-hidden="true"><span class="skel k"></span><span class="skel v"></span></div>'.repeat(3)}</div>${SKEL_SET(5)}`; return; }
    // ponytail: OMP rolls up per UTC hour, so a half-hour timezone shifts 30 min of spend across midnight.
    const day = t => new Date(t).toLocaleDateString('sv'); // local YYYY-MM-DD
    const today = day(Date.now()), month = today.slice(0, 7);
    const zero = () => ({ today: 0, month: 0, all: 0 }), total = zero(), models = new Map(), days = new Map();
    for (const r of rows) {
      const d = day(r.at), m = models.get(r.model) || models.set(r.model, zero()).get(r.model);
      for (const t of [m, total]) { t.all += r.cost; if (d.startsWith(month)) t.month += r.cost; if (d === today) t.today += r.cost; }
      if (d.startsWith(month)) { const x = days.get(d) || days.set(d, new Map()).get(d); x.set(r.model, (x.get(r.model) || 0) + r.cost); }
    }
    const byCost = (a, b) => b[1] - a[1];
    const sorted = [...models].filter(([, v]) => v.all > 0).sort((a, b) => b[1].month - a[1].month || b[1].all - a[1].all);
    spendModels = sorted;
    const monthName = new Date().toLocaleDateString('en', { month: 'long', year: 'numeric' });
    // Claude Code turns (model claude-code/<model>, the companion's own ledger), summed as one engine.
    const cl = zero(); for (const [k, v] of models) if (k.startsWith('claude-code/')) for (const p of ['today', 'month', 'all']) cl[p] += v[p];
    // Codex CLI turns (codex/<model>): Codex's own per-thread cost estimate, summed as one engine.
    const cxs = zero(); for (const [k, v] of models) if (k.startsWith('codex/')) for (const p of ['today', 'month', 'all']) cxs[p] += v[p];
    // Antigravity CLI turns (agy/<model>): the cost Antigravity reports, when it reports one, summed as one engine.
    const ags = zero(); for (const [k, v] of models) if (k.startsWith('agy/')) for (const p of ['today', 'month', 'all']) ags[p] += v[p];
    keepFocus(el, () => { el.innerHTML = `${note}<div class="spend-cards">${[['Today', total.today], [monthName, total.month], ['All time', total.all]].map(([k, v]) => `<div><span>${esc(k)}</span><b>${usd4(v)}</b></div>`).join('')}</div>${cl.all > 0 ? `<p class="sub">Claude Code: ${usd4(cl.today)} today · ${usd4(cl.month)} this month · ${usd4(cl.all)} all time</p>` : ''}${cxs.all > 0 ? `<p class="sub" title="Codex’s own cost estimate of its turns; a ChatGPT plan bills by its 5-hour and weekly limits instead">Codex CLI: ${usd4(cxs.today)} today · ${usd4(cxs.month)} this month · ${usd4(cxs.all)} all time</p>` : ''}${ags.all > 0 ? `<p class="sub">Antigravity CLI: ${usd4(ags.today)} today · ${usd4(ags.month)} this month · ${usd4(ags.all)} all time</p>` : ''}
      <section class="set-group"><h2>By model</h2>${sorted.length > 6 ? `<div class="spend-tools"><input type="search" id="spendQ" class="set-search" placeholder="Filter models" aria-label="Filter models" autocomplete="off" spellcheck="false" value="${esc(S.spend.q)}"></div>` : ''}<div class="md"><div class="table-wrap"><table><thead><tr><th>Model</th><th class="num">Today</th><th class="num">This month</th><th class="num">All time</th></tr></thead><tbody id="spendModels">
        ${spendModelRows()}
      </tbody></table></div></div></section>
      <section class="set-group"><h2>${esc(monthName)} by day</h2><div class="md"><div class="table-wrap"><table><thead><tr><th>Day</th><th class="num">Total</th><th>Models</th></tr></thead><tbody>
        ${[...days].sort((a, b) => b[0].localeCompare(a[0])).map(([d, x]) => `<tr><td>${esc(new Date(d + 'T12:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' }))}</td><td class="num"><b>${usd4([...x.values()].reduce((a, b) => a + b, 0))}</b></td><td class="muted model">${[...x].sort(byCost).map(([m, c]) => `${esc(m)} ${usd4(c)}`).join(' · ')}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No spend this month.</td></tr>'}
      </tbody></table></div></div></section>`; });
  }

  return { spendModelRows, buildSpend, loadSpend };
}
