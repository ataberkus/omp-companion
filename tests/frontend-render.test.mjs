import { dashboardSource } from './dashboard-source.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

const source = dashboardSource;
const katexSource = await readFile(new URL('../local-dist/vendor/katex/katex.min.js', import.meta.url), 'utf8');
const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const at = (s = 0) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
const session = (id, messages, extra = {}) => ({ id, title: 'Chat ' + id, cwd: '/project', status: 'paused', messages, updatedAt: at(), ...extra });
const store = sessions => ({ projects: [], sessions, archived: [] });
const reply = (id, text, s = 0) => ({ id, role: 'assistant', text, at: at(s) });

// Real app.js in a vm with just enough DOM: elements keep the innerHTML the app writes.
// phone: matchMedia answers like a phone (the drawer layouts' query matches); storage: localStorage's contents.
// head: collects the elements appended to document.head (none without it: no head, like a page that can't load KaTeX).
function boot({ hash = '#/s/s1', token = 'tok', respond, elements = {}, session: saved = {}, phone = false, storage = {}, head } = {}) {
  const calls = [], timers = [], toasts = [], listeners = {}, winListeners = {}, stored = { ...saved };
  const node = id => ({
    id, tagName: 'DIV', innerHTML: '', value: '', style: {}, dataset: {}, children: [], attributes: [], hidden: false, scrollHeight: 0, scrollTop: 0, clientHeight: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, setAttribute(k, v) { this['@' + k] = v; }, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], focus() {}, contains: () => false, matches: () => false, closest: () => null,
    appendChild(c) { if (id === 'toasts') toasts.push(c.textContent); }, append() {}, remove() {},
  });
  const els = new Map('app main list conn input thread topbar newBtn scrim groupBy disconnect slash scroller tasks chatPlan extras questions queued statusLine modelSlot toolSlot hint buttons imagePreview toasts composer-wrap composer promptRail tokenInput search sidebar home'.split(' ').map(id => [id, node(id)]));
  const document = {
    hidden: false, activeElement: null, compatMode: 'CSS1Compat', body: node('body'), head: head && { appendChild: el => head.push(el) },
    getElementById: id => els.get(id) || null, querySelector: sel => els.get(sel.replace(/^[#.]/, '')) || null, querySelectorAll: () => [], createElement: tag => node(tag),
    addEventListener: (type, fn, capture) => { if (!capture) (listeners[type] ||= []).push(fn); },
  };
  for (const [id, make] of Object.entries(elements)) els.set(id, make(document));
  const location = { hash, pathname: '/', search: '', reloads: 0, reload() { this.reloads++; } };
  const fetch = async (url, opts = {}) => {
    const call = { url, auth: opts.headers?.Authorization, inm: opts.headers?.['If-None-Match'] };
    calls.push(call);
    const r = (await respond?.(url, opts)) ?? (url.startsWith('/api/models') ? { body: { models: [], roles: {} } } : { body: { sessions: [] } });
    if (r.reject) throw new TypeError('Failed to fetch');
    const status = r.status || 200;
    return { ok: status < 400, status, headers: { get: k => r.headers?.[k] ?? null }, json: async () => { call.read = true; return structuredClone(r.body ?? {}); }, text: async () => { call.read = true; return ''; } };
  };
  const ctx = createContext({
    document, window: { innerHeight: 900, addEventListener: (t, fn) => { (winListeners[t] ||= []).push(fn); } }, addEventListener() {}, innerWidth: 1360, innerHeight: 900,
    location, history: { replaceState() {} }, URLSearchParams, AbortSignal, CSS: { escape: s => String(s) }, matchMedia: q => ({ matches: phone && q.includes('max-width: 820px') }), Date, console: { ...console, error() {} }, confirm: () => true,
    localStorage: { getItem: k => storage[k] ?? null, setItem() {} }, sessionStorage: { getItem: k => k in stored ? stored[k] : token, setItem: (k, v) => { stored[k] = String(v); }, removeItem: k => { delete stored[k]; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, requestAnimationFrame: fn => fn(), ResizeObserver: class { observe() {} disconnect() {} }, fetch,
  });
  runInContext(source, ctx);
  const loops = () => timers.filter(t => t.fn.name === 'loop');
  const poll = async () => { await loops().at(-1).fn().catch(() => {}); await flush(); };
  const go = async h => { location.hash = h; winListeners.hashchange.forEach(fn => fn()); await flush(); };
  return { els, calls, timers, toasts, loops, poll, go, document, location, listeners, stored, ctx, thread: () => els.get('thread').innerHTML };
}
const stateOf = st => url => url.startsWith('/api/state') ? { body: typeof st === 'function' ? st(url) : st } : undefined;
// Renders one assistant reply through the real thread and returns its bubble HTML.
async function renderReply(text) {
  const app = boot({ respond: stateOf(store([session('s1', [reply('m1', text)])])) });
  await flush();
  return app.thread();
}

test('polling keeps going after a render throws, and the failed render is retried', async () => {
  let boom = true;
  const app = boot({
    respond: stateOf(store([session('s1', [reply('m1', 'hello')])])),
    elements: { thread: () => { const n = { children: [], classList: { add() {} }, _h: '' }; Object.defineProperty(n, 'innerHTML', { get: () => n._h, set: v => { if (boom && v.includes('hello')) throw new Error('render failed'); n._h = v; } }); return n; } },
  });
  await flush();
  const before = app.loops().length;
  await app.poll();
  assert.equal(app.loops().length, before + 1, 'the next tick is scheduled even though rendering threw');
  boom = false;
  await app.poll();
  assert.match(app.thread(), /hello/, 'a render that threw must not be recorded as done');
});

test('Connect probes a pasted token without adopting it; a wrong one keeps the form and gets its own message', async () => {
  const app = boot({ token: null, respond: (url, opts) => url.startsWith('/api/state') ? opts.headers.Authorization === 'Bearer good' ? { body: store([]) } : { status: 401, body: { error: 'Invalid connection token.' } } : undefined });
  await flush();
  const submit = value => { app.els.get('tokenInput').value = value; app.listeners.submit[0]({ target: { id: 'connectForm', hasAttribute: () => false, dataset: {} }, preventDefault() {} }); };
  const mainHtml = app.els.get('main').innerHTML;
  submit('wrong');
  await flush();
  assert.ok(app.toasts.includes('That password or token was not accepted. Check it and try again.'), app.toasts.join('|'));
  assert.equal(app.els.get('tokenInput').value, 'wrong');
  assert.equal(app.els.get('main').innerHTML, mainHtml, 'the connect form is not re-rendered');
  const n = app.calls.length;
  await app.poll();
  assert.equal(app.calls.length, n, 'a rejected token is never used by the poll loop');
  submit('good');
  await flush();
  assert.ok(app.toasts.includes('Connected'));
  assert.ok(app.calls.some(c => c.url.startsWith('/api/state?session=') && c.auth === 'Bearer good'));
});

test('live controls work on a phone without sending a draft or aborting a delegation', async () => {
  const commands = [], messages = [
    { role: 'live-user', id: 'u', text: 'Could you check?', at: at() },
    { role: 'live-assistant', id: 'a', text: 'Sure', at: at() },
    { role: 'live-delegation', id: 'd', text: 'Check <code>', at: at() },
  ];
  const s = session('s1', messages);
  const app = boot({ phone: true, respond(url, opts) {
    if (url.startsWith('/api/state')) return { body: store([s, session('s2', [])]) };
    if (url.startsWith('/api/sessions/s1/command')) { commands.push(JSON.parse(opts.body)); return { body: s }; }
  } });
  await flush();
  assert.match(app.els.get('toolSlot').innerHTML, /data-voice="start"/);
  const click = async voice => {
    const act = { dataset: { act: 'voice', voice }, closest: () => null };
    app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
    await flush();
  };
  app.els.get('input').value = 'unsent draft';
  await click('start');
  assert.equal(commands.at(-1).message, '/live start');
  s.status = 'running';
  s._live = { id: 'call', phase: 'listening', ready: true, muted: false, microphone: 'USB <input>', input: 0.12, output: 0 };
  s._widgets = { live: ['Live voice · listening', 'You: <partial>'] };
  await app.poll();
  const controls = () => app.els.get('extras').innerHTML;
  assert.match(controls(), /data-voice="mute"/);
  assert.match(controls(), /USB &lt;input&gt;/);
  assert.equal(controls().split('&lt;partial&gt;').length, 2);
  assert.match(app.thread(), /Could you check\?/);
  assert.match(app.thread(), /Delegated to agent.*Check &lt;code&gt;/);
  await click('mute');
  assert.equal(commands.at(-1).message, '/live mute');
  s._live.muted = true;
  messages[1].text = 'Sure thing.';
  await app.poll();
  assert.match(controls(), /data-voice="unmute"/);
  assert.match(app.thread(), /Sure thing\./, 'an earlier partial may change after the delegation arrives');
  assert.equal(app.els.get('input').value, 'unsent draft');
  const sent = commands.length;
  await app.go('#/s/s2');
  await click('start');
  assert.equal(commands.length, sent, 'the call goes on while another session is viewed, and no second one starts');
  assert.ok(app.toasts.some(t => /A live call is running in/.test(t)), app.toasts.join('|'));
  await app.go('#/s/s1');
  await click('stop');
  assert.deepEqual(commands.at(-1), { type: 'stop_commands', run: 'live' });
});

test('Restart companion saves the pending draft, then reloads once the new companion answers, so its dashboard is the one running', async () => {
  let instance = 'old';
  const drafts = [];
  const app = boot({ respond: (url, opts) => {
    if (url === '/api/draft') { drafts.push([JSON.parse(opts.body), instance]); return { body: { at: 1 } }; }
    if (url === '/api/restart') { instance = 'new'; return { body: { ok: true } }; }
    if (url.startsWith('/api/state')) return { body: { ...store([session('s1', [])]), instance, canRestart: true } };
  } });
  await flush();
  app.els.get('input').value = 'half a thought';
  app.listeners.input[0]({ target: app.els.get('input') });
  const create = app.document.createElement;
  let accept;
  app.document.createElement = tag => {
    const el = create(tag);
    el.addEventListener = (type, fn) => {
      if (el.id === 'choice' && type === 'submit') accept = () => fn({ preventDefault() {}, stopPropagation() {} });
    };
    el.querySelector = sel => sel === 'form [data-modal-close]' ? create('button') : null;
    return el;
  };
  const act = { dataset: { act: 'restartCompanion' }, closest: () => null };
  app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
  assert.equal(instance, 'old', 'restart waits for confirmation');
  accept();
  app.document.createElement = create;
  await flush();
  assert.deepEqual(drafts, [[{ key: 'session:s1', text: 'half a thought' }, 'old']], 'the draft reaches the old companion before it stops');
  assert.equal(app.location.reloads, 0);
  await app.timers.filter(t => t.ms === 1000).at(-1).fn();
  await flush();
  assert.equal(app.location.reloads, 1, 'the page reloads to load the restarted companion\'s app.js');
  assert.equal(app.stored['omp-restarted'], '1');

  const reloaded = boot({ session: { 'omp-restarted': '1' }, respond: stateOf({ ...store([session('s1', [])]), instance: 'new' }) });
  await flush();
  assert.ok(reloaded.toasts.includes('The companion restarted. Paused sessions continue when you send a message.'), reloaded.toasts.join('|'));
  assert.equal(reloaded.stored['omp-restarted'], undefined, 'said once; a later reload stays quiet');
});

test('Restart companion when all work is done: armed from the menu, shown with Cancel, and the page follows the new companion', async () => {
  let instance = 'old', on = false;
  const sent = [];
  const app = boot({ elements: { autoShutdown: () => ({ innerHTML: '', hidden: true, classList: { toggle() {} }, contains: () => false, querySelector: () => null }) }, respond: (url, opts) => {
    if (url === '/api/restart/auto') { on = JSON.parse(opts.body).on; sent.push(on); return { body: { on, since: null, firing: false, error: null } }; }
    if (url.startsWith('/api/state')) return { body: { ...store([session('s1', [], { status: 'running' })]), instance, canRestart: true, autoRestart: { on, since: null, firing: false, error: null } } };
  } });
  await flush();
  const click = async name => { const act = { dataset: { act: name }, closest: () => null }; app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } }); await flush(); };
  const banner = () => app.els.get('autoShutdown');
  await click('autoRestart');
  assert.match(banner().innerHTML, /Companion restarts when all work is done · 1 session working/);
  assert.equal(banner().hidden, false);
  await click('autoRestartOff');
  assert.deepEqual(sent, [true, false]);
  assert.equal(banner().hidden, true);
  instance = 'other';
  await app.poll();
  assert.equal(app.location.reloads, 0, 'another restart does not reload the page');
  await click('autoRestart');
  await app.poll();
  instance = 'new'; on = false;
  await app.poll();
  assert.equal(app.location.reloads, 1);
  assert.equal(app.stored['omp-restarted'], '1');
});

test('a stale page-embedded token reloads the page instead of asking for a token nobody printed', async () => {
  const app = boot({ token: null, elements: { 'meta[name="omp-token"]': () => ({ content: 'stale' }) }, respond: url => url.startsWith('/api/state') ? { status: 401, body: {} } : undefined });
  await flush();
  assert.equal(app.location.reloads, 1);
  assert.doesNotMatch(app.els.get('main').innerHTML, /connectForm/);
});

test('/state is asked for the viewed session only, switching sessions fetches at once and never shows the old messages', async () => {
  let release;
  const full = { s1: session('s1', [reply('m1', 'first session reply')]), s2: session('s2', [reply('m2', 'second session reply')], { status: 'running' }) };
  const slim = id => store(Object.values(full).map(s => s.id === id ? s : { ...s, messages: undefined }));
  const app = boot({ respond: url => {
    if (!url.startsWith('/api/state')) return;
    const id = new URL(url, 'http://x').searchParams.get('session');
    if (id === 's2') return new Promise(r => { release = () => r({ body: slim('s2'), headers: { ETag: '"v2"' } }); });
    return { body: slim(id), headers: { ETag: '"v1"' } };
  } });
  await flush();
  const asked = c => c.url.startsWith('/api/state?') && Object.fromEntries(new URL(c.url, 'http://x').searchParams);
  assert.ok(app.calls.some(c => JSON.stringify(asked(c)) === JSON.stringify({ session: 's1', since: '', limit: '80', store: '' })), 'nothing held yet: since and store are empty');
  assert.match(app.thread(), /first session reply/);
  const n = app.calls.length;
  await app.go('#/s/s2');
  assert.ok(app.calls.slice(n).some(c => JSON.stringify(asked(c)) === JSON.stringify({ session: 's2', since: '', limit: '80', store: '' })), 'no wait for the next poll');
  assert.match(app.thread(), /Loading…/);
  assert.match(app.els.get('topbar').innerHTML, /Chat s2/, 'the top bar shows the new session at once');
  assert.match(app.els.get('buttons').innerHTML, /data-act="follow_up"/, 'the composer already has the running session’s buttons');
  assert.doesNotMatch(app.thread(), /first session reply/);
  release();
  await flush();
  assert.match(app.thread(), /second session reply/);
  // Conditional polls: the last ETag goes back as If-None-Match, and a 304 keeps what is shown.
  const app2 = boot({ respond: (url, opts) => url.startsWith('/api/state') ? opts.headers['If-None-Match'] === '"v1"' ? { status: 304 } : { body: slim('s1'), headers: { ETag: '"v1"' } } : undefined });
  await flush();
  await app2.poll();
  const conditional = app2.calls.filter(c => c.url.startsWith('/api/state')).at(-1);
  assert.equal(conditional.inm, '"v1"');
  assert.equal(conditional.read, true, 'the empty 304 body is read, or Chrome cancels the request (ERR_ABORTED)');
  assert.match(app2.thread(), /first session reply/);
});

test('the viewed transcript is merged from deltas; a delta that does not fit what is held refetches it whole at once', async () => {
  const tx = (rev, extra = {}) => ({ session: 's1', epoch: 'e1', rev, ...extra });
  const replies = {
    '': () => ({ body: { ...store([session('s1', [reply('m1', 'first reply', 1), reply('m2', 'second reply', 2)], { status: 'running' })]), tx: tx(1) } }),
    'e1.1': () => ({ body: { ...store([session('s1', undefined, { status: 'running' })]), tx: tx(2, { changed: [reply('m2', 'second reply, streamed further', 2)] }) } }),
    'e1.2': () => ({ body: { ...store([session('s1', undefined, { status: 'running' })]), tx: tx(3, { order: ['m1', 'm9'], changed: [] }) } }),
  };
  let broken = false;
  const app = boot({ respond: url => {
    if (!url.startsWith('/api/state')) return;
    const since = new URL(url, 'http://x').searchParams.get('since');
    if (since === '' && broken) return { body: { ...store([session('s1', [reply('m5', 'refetched whole', 5)], { status: 'running' })]), tx: { session: 's1', epoch: 'e2', rev: 1 } } };
    return replies[since]?.();
  } });
  await flush();
  const asked = () => app.calls.filter(c => c.url.startsWith('/api/state')).map(c => new URL(c.url, 'http://x').searchParams.get('since'));
  assert.deepEqual(asked(), ['']);
  assert.match(app.thread(), /first reply/);
  await app.poll();
  assert.equal(asked().at(-1), 'e1.1', 'the next poll names the rev it holds');
  assert.match(app.thread(), /second reply, streamed further/);
  assert.match(app.thread(), /first reply/, 'messages the delta leaves out are kept');
  broken = true;
  const n = asked().length;
  await app.poll();
  assert.deepEqual(asked().slice(n), ['e1.2', ''], 'an order naming a message it never got: refetched whole right away');
  assert.match(app.thread(), /refetched whole/);
  assert.doesNotMatch(app.thread(), /first reply/);
  await app.poll();
  assert.equal(asked().at(-1), 'e2.1', 'deltas resume from the refetched transcript');
});

test('end to end: a dashboard merging deltas from the companion shows what a fresh full load shows, thread and sidebar', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-delta-e2e-'));
  const messages = [];
  for (let i = 0; i < 30; i++) messages.push(i % 3 === 0 ? { id: 'u' + i, role: 'user', text: 'question ' + i, at: at(i) } : i % 3 === 1 ? reply('a' + i, 'answer **' + i + '**', i) : { id: 't' + i, role: 'tool', text: 'Done · read', at: at(i), tool: { name: 'read', intent: 'look ' + i, args: '{}', status: 'done', result: 'line ' + i } });
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [session('s1', messages, { status: 'review' }), session('s2', [reply('b1', 'second session')])], activity: [], archived: [] }));
  // An empty OMP history: the sidebar lists only these sessions, not the machine's own OMP session files.
  const app = await createCompanion({ dataDir, omp: fakeOmp(), ompSessionsDir: join(dataDir, 'omp-sessions') });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const sizes = [];
  const forward = async (url, opts) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}${url}`, { method: opts.method, headers: opts.headers, body: opts.body });
    if (res.status === 304) return { status: 304 };
    const text = await res.text();
    if (url.startsWith('/api/state')) sizes.push(text.length);
    return { status: res.status, body: JSON.parse(text || '{}'), headers: { ETag: res.headers.get('etag') } };
  };
  // Real requests take longer than a flush: a page has finished its first poll once it schedules the next one.
  const ready = async page => { for (let i = 0; i < 400 && !page.loops().length; i++) await new Promise(r => setTimeout(r, 5)); await flush(); return page; };
  const live = await ready(boot({ token: app.token, respond: forward }));
  const s = app.store.sessions[0];
  const shown = async () => { await live.go('#/'); await live.go('#/s/s1'); const fresh = await ready(boot({ token: app.token, respond: forward })); return [[live.thread(), live.els.get('list').innerHTML], [fresh.thread(), fresh.els.get('list').innerHTML]]; };
  const steps = [
    () => { s.messages.at(-1).text += ' and more'; },
    () => { s.messages.push(reply('n1', 'a new reply', 40)); },
    () => { s.messages[4].text = 'answer edited in the middle'; },
    () => { s.messages.shift(); s.messages.shift(); },
    () => { const [m] = s.messages.splice(3, 1); s.messages.push(m); },
    () => { s.messages = [reply('r1', 'a rebuilt transcript', 50)]; },
    // Other sessions and the rest of the store: summaries, the session order and store fields arrive as changes too.
    () => { app.store.sessions[1].title = 'second, renamed'; },
    () => { app.store.sessions.unshift(session('s3', [reply('c1', 'third session')], { title: 'third' })); },
    () => { app.store.sessions.splice(app.store.sessions.findIndex(x => x.id === 's2'), 1); },
    () => { app.store.pinned = ['s:s3']; },
  ];
  for (const [i, step] of steps.entries()) {
    step();
    const before = sizes.length;
    await live.poll();
    const q = new URL(live.calls.filter(c => c.url.startsWith('/api/state')).at(-1).url, 'http://x').searchParams;
    assert.match(q.get('since'), /^[\w-]+\.\d+$/, `step ${i}: polled with the transcript rev it holds`);
    assert.match(q.get('store'), /^[\w-]+\.\d+$/, `step ${i}: polled with the store rev it holds`);
    if (i !== 5) assert.ok(sizes[before] < 4000, `step ${i}: a delta, not the transcript or the session list (${sizes[before]} bytes)`);
    const [merged, full] = await shown();
    assert.equal(merged[0], full[0], `step ${i}: the merged transcript renders exactly like a full load`);
    assert.equal(merged[1], full[1], `step ${i}: the merged session list renders exactly like a full load`);
  }
});

// Enough DOM for setKeyed to patch a container part by part: markup splits into its top-level elements, as a browser
// would split it (the thread's markup is well formed), and template elements parse one part. Counts whole rewrites
// and inserted elements.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
function topLevel(html) {
  const out = [];
  let depth = 0, start = 0;
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)(?:"[^"]*"|'[^']*'|[^'">])*>/g)) {
    if (m[1]) { if (--depth === 0) out.push(html.slice(start, m.index + m[0].length)); continue; }
    if (depth === 0) start = m.index;
    if (VOID.has(m[2].toLowerCase()) || m[0].endsWith('/>')) { if (depth === 0) out.push(m[0]); } else depth++;
  }
  return out;
}
function keyedHost(document) {
  const kids = [], stats = { rewrites: 0, inserted: 0 };
  const element = outerHTML => {
    const n = { nodeType: 1, outerHTML, parent: null, key: /data-(?:key|gid)="([^"]*)"/.exec(outerHTML)?.[1],
      get nextElementSibling() { return n.parent ? kids[kids.indexOf(n) + 1] || null : null; },
      remove() { if (n.parent) { kids.splice(kids.indexOf(n), 1); n.parent = null; } } };
    return n;
  };
  const make = document.createElement;
  document.createElement = tag => tag !== 'template' ? make(tag) : { set innerHTML(v) { const c = topLevel(v).map(element); this.content = { children: c, childNodes: c, firstElementChild: c[0] || null }; } };
  const host = {
    tagName: 'DIV', dataset: {}, style: {}, stats, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, scrollHeight: 0, scrollTop: 0, clientHeight: 0,
    get children() { return kids; }, get firstElementChild() { return kids[0] || null; },
    get innerHTML() { return kids.map(k => k.outerHTML).join(''); },
    set innerHTML(v) { for (const k of kids.splice(0)) k.parent = null; for (const h of topLevel(v)) { const n = element(h); n.parent = host; kids.push(n); } stats.rewrites++; },
    insertBefore(n, ref) { n.remove(); const i = ref ? kids.indexOf(ref) : -1; kids.splice(i < 0 ? kids.length : i, 0, n); n.parent = host; stats.inserted++; return n; },
    contains: n => n === host || kids.includes(n), querySelector: () => null, querySelectorAll: () => [], matches: () => false, closest: () => null, addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {},
  };
  return host;
}

test('polls rebuild only the thread parts that changed; the rest keep their elements and the thread reads like a full render', async () => {
  let messages = Array.from({ length: 12 }, (_, i) => i % 2 ? reply('a' + i, 'answer ' + i, i) : { id: 'u' + i, role: 'user', text: 'question ' + i, at: at(i) });
  const st = () => store([session('s1', messages, { status: 'running' })]);
  const app = boot({ elements: { thread: keyedHost }, respond: stateOf(st) });
  await flush();
  const thread = app.els.get('thread'), full = async () => { const fresh = boot({ respond: stateOf(st) }); await flush(); return fresh.thread(); };
  const rewrites = thread.stats.rewrites; // the Loading… placeholder, then the first render
  assert.equal(thread.innerHTML, await full());

  const first = [...thread.children];
  messages = messages.map(m => m.id === 'a11' ? { ...m, text: m.text + ' and more' } : m);
  thread.stats.inserted = 0;
  await app.poll();
  assert.deepEqual(thread.children.filter(n => !first.includes(n)).map(n => n.key), ['msg:a11'], 'the streaming reply alone is rebuilt');
  assert.deepEqual([thread.stats.inserted, thread.stats.rewrites], [1, rewrites], 'and nothing is rewritten whole');
  assert.equal(thread.innerHTML, await full());

  // The oldest message leaves the page as a new one arrives: nothing else moves.
  const kept = [...thread.children];
  messages = [...messages.slice(1), reply('a12', 'a new reply', 12)];
  thread.stats.inserted = 0;
  await app.poll();
  assert.equal(thread.stats.inserted, 1, 'only the new reply goes in');
  assert.ok(kept.slice(1).every(n => thread.children.includes(n)), 'every other part keeps its element');
  assert.equal(thread.innerHTML, await full());

  // Messages without unique IDs key by position.
  messages = [...messages, reply('a12', 'the same ID again', 13)];
  await app.poll();
  assert.equal(thread.innerHTML, await full());

  // Written elsewhere since (a Loading… placeholder): the next render writes the thread whole, not into stale elements.
  thread.innerHTML = '<div class="working">Loading…</div>';
  messages = [...messages, reply('a14', 'after the placeholder', 14)];
  await app.poll();
  assert.equal(thread.stats.rewrites, rewrites + 2);
  assert.equal(thread.innerHTML, await full());
});

test('an unchanged poll renders nothing while nothing works, and a tab looked at again still clears its badge', async () => {
  let tag = 'v1', body = store([session('a', [], { status: 'review' }), session('b', [reply('m1', 'working on it')], { status: 'running' })]), writes = 0;
  const list = document => { const n = document.createElement('list'); let html = ''; Object.defineProperty(n, 'innerHTML', { get: () => html, set: v => { html = v; writes++; } }); return n; };
  const app = boot({ hash: '#/s/b', elements: { list }, respond: (url, opts) => url.startsWith('/api/state') ? opts.headers['If-None-Match'] === tag ? { status: 304 } : { body, headers: { ETag: tag } } : undefined });
  await flush();
  app.document.hasFocus = () => false; // the tab shows, but another window has the focus
  body = store([session('a', [], { status: 'review' }), session('b', [reply('m1', 'done')], { status: 'review', workFinishedAt: at(9) })]);
  tag = 'v2';
  await app.poll();
  assert.equal(app.document.title, '(1) OMP Control Room', 'b settled while nobody looked');
  const n = writes;
  await app.poll();
  assert.equal(writes, n, 'a 304 with nothing working renders nothing');
  app.document.hasFocus = () => true;
  await app.poll();
  assert.equal(app.document.title, 'OMP Control Room', 'looked at: the badge clears on an unchanged poll too');
  assert.ok(writes > n, 'and the sidebar drops its mark');
  const m = writes;
  await app.poll();
  assert.equal(writes, m);
});

test('a visible tab refreshes at once; offline polls say so in the view and in the status dot label', async () => {
  let down = false;
  const app = boot({ respond: url => url.startsWith('/api/state') ? down ? { reject: true } : { body: store([session('s1', [reply('m1', 'hi')])]) } : undefined });
  await flush();
  const n = app.calls.length;
  app.listeners.visibilitychange.forEach(fn => fn());
  await flush();
  assert.ok(app.calls.slice(n).some(c => c.url.startsWith('/api/state')));
  down = true;
  await app.poll();
  assert.match(app.els.get('topbar').innerHTML, /Offline — retrying/);
  assert.equal(app.els.get('conn')['@aria-label'], 'Companion not reachable');
});

test('crafted markdown renders fast and deep nesting does not overflow the stack', async () => {
  const inputs = [
    '# a' + ' '.repeat(8000) + 'b',
    'a|\n|--' + ' '.repeat(200000) + 'x',
    'a|\n' + ' '.repeat(200000) + '|--x',
    '['.repeat(200000),
    '**a '.repeat(50000),
    '__a '.repeat(50000),
    '~~a '.repeat(50000),
    '<https://'.repeat(20000),
    '- '.repeat(1000) + 'x',
    '>'.repeat(4000) + ' x',
    '$a '.repeat(50000),
    '$'.repeat(100000),
    '\\('.repeat(50000) + '\\)',
    '\\[\n'.repeat(10000), // linear, but each line is its own paragraph: 20,000 cost ~35 ms like 20,000 plain paragraphs
    '$$x\n'.repeat(10000),
    'a|b\n|--|--|\n' + '| $|'.repeat(30000),
  ];
  await renderReply('warm up **the** [jit](https://x.dev)');
  // Best of 3: a shared CI runner can stall one render for hundreds of ms; a real
  // superlinear path is slow on every run, so the minimum still catches it.
  for (const text of inputs) {
    let ms = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const html = await renderReply(text);
      ms = Math.min(ms, performance.now() - t0);
      assert.match(html, /data-key="msg:m1"/);
    }
    // A superlinear path on these sizes takes seconds; 500 ms leaves headroom for the slow Intel macOS runner (the `\[`
    // case is ~35 ms locally and took 169 ms best-of-3 there).
    assert.ok(ms < 500, `${JSON.stringify(text.slice(0, 12))}… took ${ms.toFixed(1)} ms`);
  }
});

test('markdown keeps normal output, links parentheses and autolinks safely, and leaves plain fences uncoloured', async () => {
  const html = await renderReply([
    '## Title ##', '', 'Some **bold**, __strong__, *em* and ~~gone~~ text with `code`.', '',
    '| a | b |', '|---|:--:|', '| 1 | 2 |', '',
    '[wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and https://en.wikipedia.org/wiki/Foo_(bar) and <https://x.dev> and (see https://y.dev).',
    '[bad](javascript:alert(1)) <javascript:alert(1)>', '',
    '```bash', 'curl -fsSL https://example.com/install.sh | sh', '```', '', '```', 'for x in list do done', '```', '', '```js', 'const a = 1; // note', '```',
  ].join('\n'));
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>, <strong>strong<\/strong>, <em>em<\/em> and <del>gone<\/del> text with <code>code<\/code>\./);
  assert.match(html, /<th>a<\/th><th style="text-align:center">b<\/th>/);
  assert.equal([...html.matchAll(/href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"/g)].length, 2);
  assert.match(html, /<a href="https:\/\/x\.dev"[^>]*>https:\/\/x\.dev<\/a>/);
  assert.match(html, /<a href="https:\/\/y\.dev"[^>]*>https:\/\/y\.dev<\/a>\)/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /curl -fsSL https:\/\/example\.com\/install\.sh \| sh<\/code>/, 'bash: no // comment colouring');
  assert.match(html, /<code>for x in list do done<\/code>/, 'unlabeled fence: no keyword colouring');
  assert.match(html, /<span class="tok-c">\/\/ note<\/span>/, 'C-like languages keep // comments');
});

// The screenshot's reply (2-a, 2-b) plus the cases around it: code, prices, escapes, markdown inside formulas, tables, fences.
const MATH_REPLY = [
  '2-a)', '', '$F(s)=\\ln(s+2)-\\ln(s-1)$', '', "$F'(s)=\\dfrac{1}{s+2}-\\dfrac{1}{s-1}$", '',
  '$\\mathcal L\\{tf(t)\\}=-F\'(s)=\\dfrac{1}{s-1}-\\dfrac{1}{s+2}$', '', '$$\\boxed{f(t)=\\dfrac{e^{t}-e^{-2t}}{t}}$$', '',
  "Let: $u=s+1$, $G=\\dfrac{u}{u^2+4}$ and $-G'=\\dfrac{(s+1)^2-4}{\\left((s+1)^2+4\\right)^2}$", '',
  '$$', '\\begin{aligned} a_1 &= b_1 \\\\ c &= d \\end{aligned} \\tag{1}', '$$', '',
  'Costs $5 and $10, code `$x_1$` stays, \\$7 is a dollar, $a_b * c_d * e_f$ has no emphasis and \\(x^2\\) is inline.', '',
  '| f | value |', '|---|---|', '| $|x|$ | $\\|v\\|$ |', '',
  '- item $\\frac{1}{2}$', '> quoted $\\sqrt{2}$', '',
  'Bad: $\\frac{1}{$ here, link $\\href{javascript:alert(1)}{x}$.', '',
  '```math', '\\int_0^1 x\\,dx', '```', '', '```latex', '\\documentclass{article}', '```',
].join('\n');

test('math renders with KaTeX once it loads lazily, and as its source until then', async () => {
  const head = [];
  const app = boot({ head, respond: stateOf(store([session('s1', [reply('m1', MATH_REPLY)])])) });
  await flush();
  let html = app.thread();
  assert.match(html, /<span class="math-src">\$F\(s\)=\\ln\(s\+2\)-\\ln\(s-1\)\$<\/span>/, 'before KaTeX: the source, as text');
  assert.match(html, /class="math-block pending"/);
  assert.deepEqual(head.map(e => e.href || e.src), ['/vendor/katex/katex.min.css', '/vendor/katex/katex.min.js'], 'loaded once, on the first formula');
  runInContext(katexSource, app.ctx);
  head.forEach(e => e.onload());
  await flush();
  html = app.thread();
  assert.equal(head.at(-1).src, '/vendor/katex/contrib/copy-tex.min.js');
  assert.doesNotMatch(html, /math-src|pending/, 'every formula re-rendered once KaTeX loaded');
  assert.equal((html.match(/<span class="math-inline"><span class="(katex|katex-error)"/g) || []).length, 14);
  assert.equal((html.match(/katex-error/g) || []).length, 1, 'only the bad formula fails');
  assert.match(html, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML"/, 'MathML for screen readers');
  assert.match(html, /<div class="math-block" data-tex="\\boxed\{f\(t\)=\\dfrac\{e\^\{t\}-e\^\{-2t\}\}\{t\}\}"><button type="button" class="copy" data-copy aria-label="Copy LaTeX source"><\/button><div class="math-scroll" title="\\boxed[^"]*"><span class="katex-display">/);
  assert.match(html, /data-tex="\\begin\{aligned\} a_1 &amp;= b_1 \\\\ c &amp;= d \\end\{aligned\} \\tag\{1\}"/, 'a $$ block over several lines');
  assert.match(html, /data-tex="\\int_0\^1 x\\,dx"/, '```math is display math');
  assert.match(html, /<code>\\documentclass\{article\}<\/code>/, 'a ```latex document stays code');
  assert.match(html, /Costs \$5 and \$10, code <code>\$x_1\$<\/code> stays, \$7 is a dollar, <span class="math-inline">/);
  assert.doesNotMatch(html, /<em>|<strong>/, 'no emphasis from _ and * inside formulas');
  assert.equal((html.match(/<td>/g) || []).length, 2, 'a | inside a formula does not split the row');
  assert.match(html, /<li>item <span class="math-inline">/);
  assert.match(html, /<blockquote><p>quoted <span class="math-inline">/);
  assert.match(html, /<span class="katex-error" title="ParseError: KaTeX parse error: [^"]+"[^>]*>\\frac\{1\}\{<\/span>/, 'bad TeX keeps its source, the error as title');
  assert.doesNotMatch(html, /href="javascript/, '\\href stays inert');
});

test('math without KaTeX: nothing throws, prices and plain markdown stay as they were, an unclosed formula is text', async () => {
  const html = await renderReply(['Costs $5 and $10.', '', 'Streaming $$', '\\frac{a}{', '', 'and $x', '', '**bold** $$x$$ mid'].join('\n'));
  assert.match(html, /<p>Costs \$5 and \$10\.<\/p>/);
  assert.match(html, /<p>Streaming \$\$ \\frac\{a\}\{<\/p>/);
  assert.match(html, /<p>and \$x<\/p>/);
  assert.match(html, /<p><strong>bold<\/strong> <span class="math-block pending" data-tex="x">/);
});

const toolSession = (tool, extra) => session('s1', [{ id: 'u1', role: 'user', text: 'go', at: at() }, { id: 't1', role: 'tool', at: at(1), tool }], extra);

test('live tool output keeps streaming after the server clips it to its last 8,000 characters', async () => {
  let tail = 'A'.repeat(10);
  const st = () => store([toolSession({ name: 'bash', status: 'running', args: '{"command":"npm test"}', result: 'x'.repeat(7990) + tail }, { status: 'running' })]);
  const app = boot({ respond: stateOf(st) });
  await flush();
  assert.match(app.thread(), /AAAAAAAAAA/);
  tail = 'B'.repeat(10);
  await app.poll();
  assert.match(app.thread(), /BBBBBBBBBB/);
});

test('a thought keeps streaming live above a steer OMP has not read yet', async () => {
  let thought = 'Analyzing the hold-gate.';
  const steer = { id: 'st', role: 'user', text: 'Done when: pushed', steer: 'pending', at: at(2) };
  const st = () => store([session('s1', [{ id: 'u', role: 'user', text: 'Work', at: at(0) }, { id: 'th', role: 'thinking', text: thought, at: at(1) }, steer], { status: 'running' })]);
  const app = boot({ respond: stateOf(st) });
  await flush();
  thought += ' Extending it when one-shot is enabled.';
  await app.poll();
  const html = app.thread();
  assert.match(html, /one-shot is enabled/, 'deltas to the thought re-render while the steer is the last message');
  assert.match(html, /class="activity live"/, 'the thought is still the live tail');
  assert.equal((html.match(/data-rid="th"/g) || []).length, 1);
  assert.ok(html.indexOf('data-rid="th"') < html.indexOf('msg:st'), 'the unread steer waits below the live activity');
});

test('tool-result images show as full-size-on-tap images with a caption and a header thumbnail, also when they arrive after the output', async () => {
  const id = 'a'.repeat(64) + '.png';
  let images;
  const app = boot({ respond: stateOf(() => store([toolSession({ name: 'read', status: 'done', args: '{"path":"shot.png"}', result: 'Some text output', images })])) });
  await flush();
  assert.doesNotMatch(app.thread(), /data-tool-image/);
  images = [{ mimeType: 'image/png', id, w: 640, h: 480, size: 2048 }];
  await app.poll();
  const html = app.thread();
  assert.match(html, /Some text output/, 'real text output still shows');
  assert.match(html, new RegExp(`<span class="ti-thumbs" aria-hidden="true"><img data-tool-image="${id}"`), 'the closed card\'s header shows the image');
  assert.match(html, new RegExp(`data-lightbox aria-label="View shot.png full size"><img data-tool-image="${id}" width="640" height="480"`));
  assert.match(html, /<span class="ti-name" title="shot.png">shot.png<\/span><span class="ti-meta" data-ti-meta>640 × 480 · 2 KB<\/span>/);
  assert.match(html, /data-open-file="shot.png"[^>]*>Open file</);
});

test('diffs: line-number jumps get a gap row, CR rows survive, word marks keep emoji and syntax colours', async () => {
  const files = [
    { path: 'a.js', op: 'edit', diff: ' 1|a\n-2|b\n+2|B\n 3|c\n 15|x\n-16|y\n+16|Y\n 17|z' },
    { path: 'b.js', op: 'edit', diff: ' 1|one\r\n-2|old\rtext\r\n+2|new\r\n 3|three\r' },
    { path: 'c.js', op: 'edit', diff: '-1|icon = "😀"\n+1|icon = "😁"\n-2|const msg = "hello world";\n+2|const msg = "hello there";' },
  ];
  const app = boot({ respond: stateOf(store([toolSession({ name: 'edit', status: 'done', args: '{}', files })])) });
  await flush();
  const html = app.thread();
  assert.match(html, /class="d-gap"><td colspan="\d">⋯ line 15</);
  const b = html.slice(html.indexOf('data-open-file="b.js"'), html.indexOf('data-open-file="c.js"'));
  assert.match(b, /class="minus">−1</, 'the CR row still counts as a removal');
  assert.doesNotMatch(b, /d-gap/);
  const c = html.slice(html.indexOf('data-open-file="c.js"'));
  assert.doesNotMatch(c, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, 'no lone surrogate halves');
  assert.match(c, /<span class="tok-s">&quot;hello <mark>there<\/mark>&quot;<\/span>/, 'the changed string stays coloured');
});

test('clipped task args still show the task names and Open subagent buttons; a failed tool says so to screen readers', async () => {
  const args = '{"context":"' + 'c'.repeat(5000) + '","tasks":[{"name":"ParserFix","task":"x"},{"name":"LexerFix","task":"y' + 'z'.repeat(800);
  const app = boot({ respond: stateOf(store([toolSession({ name: 'task', status: 'error', args, result: 'failed' })])) });
  await flush();
  assert.match(app.thread(), /Delegated <b>ParserFix, LexerFix<\/b>/);
  assert.match(app.thread(), /data-subname="ParserFix"/);
  assert.match(app.thread(), /✕<span class="sr-only">failed<\/span>/);
});

test('history previews: failures are fetched again on return and loads are never duplicated', async () => {
  let fail = true, previews = 0;
  const app = boot({ hash: '#/f/' + encodeURIComponent('/x/h.jsonl'), respond: url => {
    if (url.startsWith('/api/state')) return { body: store([session('s1', [])]) };
    if (url.startsWith('/api/omp-sessions/preview')) {
      previews++;
      if (url.includes('slow')) return new Promise(() => {});
      if (url.includes('bad')) return { status: 404, body: { error: 'Session file not found.' } };
      return fail ? { status: 500, body: { error: 'boom' } } : { body: { title: 'H', messages: [reply('p1', 'from history')] } };
    }
  } });
  await flush();
  assert.match(app.thread(), /boom/);
  fail = false;
  await app.go('#/s/s1');
  await app.go('#/f/' + encodeURIComponent('/x/h.jsonl'));
  assert.match(app.thread(), /from history/);
  assert.equal(previews, 2);
  await app.go('#/changes/' + encodeURIComponent('f:/x/slow.jsonl'));
  await app.poll(); await app.poll(); await app.poll();
  assert.equal(previews, 3, 'one in-flight preview request, not one per poll');
  await app.go('#/changes/' + encodeURIComponent('f:/x/bad.jsonl'));
  assert.match(app.thread(), /Session file not found\./, 'the Changes page shows preview errors');
});

test('advisor reviews that sort after a running tool do not take the live state from it', async () => {
  const s = toolSession({ name: 'bash', status: 'running', args: '{"command":"npm test"}', result: '' }, { status: 'running', sessionFile: '/x/s1.jsonl' });
  const app = boot({ respond: url => {
    if (url.startsWith('/api/state')) return { body: store([s]) };
    if (url.startsWith('/api/background')) return { body: { tasks: [], agents: [], subagents: [{ advisor: true, name: '__advisor', file: '/x/adv.jsonl', updatedAt: at(5) }] } };
    if (url.startsWith('/api/transcript')) return { body: { updatedAt: at(5), messages: [reply('a1', 'Advisor note', 5)] } };
  } });
  await flush();
  await app.poll(); await app.poll();
  assert.match(app.thread(), /advisor-review/);
  assert.match(app.thread(), /class="activity live"/);
});

test('a working session without todos or a session file still offers its subagents in the Activity panel', async () => {
  const s = session('s1', [], { status: 'running', todos: [], subagentList: [{ id: 'SceneLights', agent: 'task', description: 'Light the scene', status: 'running', sessionFile: '' }, { id: 'WebBans', agent: 'task', status: 'completed', sessionFile: '' }] });
  const app = boot({ respond: url => { if (url.startsWith('/api/state')) return { body: store([s]) }; } });
  await flush();
  assert.ok(!app.calls.some(c => c.url.startsWith('/api/background')), 'no file to ask about yet');
  const btn = /<button[^>]*data-act="side"[^>]*aria-label="Background tasks and advisors: 1 running"/;
  assert.match(app.els.get('topbar').innerHTML, btn);
  const panel = app.els.get('tasks').innerHTML;
  assert.match(panel, /Running <span>1<\/span>[\s\S]*SceneLights[\s\S]*data-substeer="SceneLights"/);
  assert.match(panel, /Finished <span>1<\/span>[\s\S]*WebBans/);
  assert.match(panel, /data-tab="plan" disabled/);
});

test('running background work lists the one that did something last first', async () => {
  const run = (id, s, extra) => ({ id, agent: 'task', status: 'running', sessionFile: '', lastUpdate: Date.parse(at(s)), ...extra });
  const s = session('s1', [], { status: 'running', todos: [], subagentList: [run('Quiet', 10), run('Ended', 90, { status: 'completed' }), run('Busy', 50), run('Middle', 30)] });
  const app = boot({ respond: url => { if (url.startsWith('/api/state')) return { body: store([s]) }; } });
  await flush();
  const order = () => [...app.els.get('tasks').innerHTML.matchAll(/data-key="job:(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(order(), ['Busy', 'Middle', 'Quiet', 'Ended']);
});

test('finished background work shows subagents and background tasks apart, and the filter picks one kind', async () => {
  const s = session('s1', [], { status: 'review', todos: [], sessionFile: '/x/s1.jsonl' });
  const app = boot({ respond: url => {
    if (url.startsWith('/api/state')) return { body: store([s]) };
    if (url.startsWith('/api/background')) return { body: { live: false, agents: [], subagents: [], tasks: [
      { id: 'ParserFix', type: 'task', agent: 'task', title: 'Fix the parser', status: 'done', finishedAt: at(3) },
      { id: 'bg-1', type: 'bash', title: 'npm test', command: 'npm test', status: 'done', finishedAt: at(4) },
      { id: 'LexerFix', type: 'task', agent: 'task', title: 'Fix the lexer', status: 'error', finishedAt: at(2) },
    ] } };
  } });
  await flush();
  await app.poll(); await app.poll();
  let panel = app.els.get('tasks').innerHTML;
  assert.match(panel, /Finished <span>3<\/span>/);
  assert.match(panel, /data-kind="all">All <small>3<\/small>[\s\S]*data-kind="subagent">Subagents <small>2<\/small>[\s\S]*data-kind="bash">Background tasks <small>1<\/small>/);
  // All: one group per kind, each holding only its own cards.
  const [, subs, bash] = panel.split(/class="side-label finished-kind"/);
  assert.match(subs, /^>Subagents <span>2<\/span>/);
  assert.match(subs, /ParserFix[\s\S]*LexerFix/);
  assert.doesNotMatch(subs, /bg-1|npm test/);
  assert.match(bash, /^>Background tasks <span>1<\/span>[\s\S]*npm test/);
  assert.doesNotMatch(bash, /ParserFix|LexerFix/);
  const act = { dataset: { act: 'finishedKind', kind: 'bash' }, closest: () => null };
  app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
  panel = app.els.get('tasks').innerHTML;
  assert.match(panel, /aria-pressed="true" data-act="finishedKind" data-kind="bash"/);
  assert.match(panel, /npm test/);
  assert.doesNotMatch(panel, /ParserFix|LexerFix|finished-kind/);
});

test('sidebar polls keep keyboard focus on the same row', async () => {
  // A list whose innerHTML setter builds one focusable button per data-key, like the browser would.
  const list = document => {
    const n = { children: [], kids: [], _h: '', classList: document.createElement('div').classList, querySelector: () => null, closest: () => null, contains: k => n.kids.includes(k) };
    n.querySelectorAll = sel => n.kids.filter(k => sel === `button[data-key="${k.dataset.key}"]`);
    Object.defineProperty(n, 'innerHTML', { get: () => n._h, set: v => {
      n._h = v;
      n.kids = [...v.matchAll(/<button class="item[^>]*data-key="([^"]+)"/g)].map(([, key]) => ({ tagName: 'BUTTON', dataset: { key }, attributes: [{ name: 'data-key', value: key }], parentElement: n, focus() { document.activeElement = this; } }));
      if (!n.kids.includes(document.activeElement)) document.activeElement = document.body;
    } });
    return n;
  };
  const st = () => store([session('s1', [], { status: 'running', workStartedAt: at() }), session('s2', [])]);
  const app = boot({ elements: { list }, respond: stateOf(st) });
  await flush();
  const row = app.els.get('list').kids.find(k => k.dataset.key === 's:s2');
  row.focus();
  const html = app.els.get('list').innerHTML;
  await new Promise(r => setTimeout(r, 1100));
  await app.poll();
  assert.notEqual(app.els.get('list').innerHTML, html, 'the running timer changed the sidebar');
  assert.equal(app.document.activeElement.dataset?.key, 's:s2');
});

test('the auto-shutdown banner counts exactly the working sessions the Active filter lists', async () => {
  const sessions = [
    session('run', [], { status: 'running' }),
    session('left', [], { queuedMessages: [{ id: 'q', text: 'Commit and push', at: at() }] }), // waits for the next message
    session('compact', [], { _task: 'Compacting context…' }), // archived, but its compaction holds the shutdown
    session('done', [], { status: 'review' }),
  ];
  const app = boot({ elements: { autoShutdown: document => document.createElement('autoShutdown') }, respond: stateOf({ ...store(sessions), archived: ['s:compact'], autoShutdown: { on: true, since: at(), firing: false, error: null } }) });
  await flush();
  app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-filter]' ? { dataset: { filter: 'active' } } : null } });
  const rows = [...app.els.get('list').innerHTML.matchAll(/data-key="s:([^"]+)"[\s\S]*?class="m">[\s\S]*?class="st">([^<]*)/g)].map(([, id, st]) => [id, st]);
  assert.match(app.els.get('autoShutdown').innerHTML, / · 2 sessions working</);
  assert.deepEqual(rows.filter(([id]) => id !== 'done'), [['run', 'Working'], ['compact', 'Compacting context…']]);
  assert.ok(rows.some(([id]) => id === 'done'), 'sessions to review stay Active without counting as work');
});

test('server: /api/state?session= sends messages only for that session and answers unchanged polls with 304', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-state-'));
  const msgs = n => Array.from({ length: n }, (_, i) => reply('m' + i, 'text ' + i));
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [session('a', msgs(3)), session('b', msgs(5))], activity: [{ id: 'x', text: 'log', at: at() }], archived: [] }));
  const app = await createCompanion({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const get = (path, headers = {}) => fetch(`http://127.0.0.1:${app.server.address().port}/api${path}`, { headers: { Authorization: `Bearer ${app.token}`, ...headers } });
  const full = await (await get('/state')).json();
  assert.equal(full.sessions.find(s => s.id === 'b').messages.length, 5, 'without ?session the whole store, as before');
  assert.equal(full.activity.length, 1);
  const res = await get('/state?session=a');
  const slim = await res.json();
  assert.equal(slim.sessions.find(s => s.id === 'a').messages.length, 3);
  assert.equal(slim.sessions.find(s => s.id === 'b').messages, undefined);
  assert.equal(slim.sessions.find(s => s.id === 'b').title, 'Chat b', 'other sessions keep their summary fields');
  assert.equal(slim.activity, undefined);
  const tag = res.headers.get('etag');
  assert.ok(tag);
  const again = await get('/state?session=a', { 'If-None-Match': tag });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), '');
  assert.equal((await get('/state?session=b', { 'If-None-Match': tag })).status, 200, 'another session is a different body');
});

// A dashboard page talking to a real companion over HTTP, as in the end-to-end test above.
async function livePage(app, hash) {
  const forward = async (url, opts) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}${url}`, { method: opts.method, headers: opts.headers, body: opts.body });
    if (res.status === 304) return { status: 304 };
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text || '{}'), headers: { ETag: res.headers.get('etag') } };
  };
  const page = boot({ hash, token: app.token, respond: forward });
  await until(() => page.loops().length);
  await flush();
  return page;
}
const markDone = /data-act="complete"/, editLast = /data-act="editLast"/;
// Waits for a condition with a generous deadline: the full suite runs test files in parallel on a busy machine.
async function until(ok, ms = 20000) { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise(r => setTimeout(r, 10)); }

test('a long run keeps its prompt across a restart and offers Mark as done and Edit last even when the prompt is on an earlier page', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-trimmed-prompt-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  // A single prompt is followed by more than 600 tool and assistant messages before the turn settles.
  const omp = fakeOmp({
    prompt(c) {
      setImmediate(() => {
        for (let i = 0; i < 350; i++) {
          this.emit({ type: 'tool_execution_start', toolCallId: 't' + i, toolName: 'read', args: { path: 'f' + i } });
          this.emit({ type: 'tool_execution_end', toolCallId: 't' + i, toolName: 'read', result: { content: [{ type: 'text', text: 'ok' }] } });
          this.emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'step ' + i }], stopReason: 'stop' } });
        }
        this.emit({ type: 'prompt_result', id: c.id, agentInvoked: true, status: 'completed', sessionSettled: true });
        this.emit({ type: 'session_settled' });
      });
      return { agentInvoked: true };
    },
  });
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects: [], activity: [], archived: [], sessions: [
    session('s1', [], { launch: { planYolo: true } }),
    // Never prompted (a /btw only): no Mark as done, however its transcript looks.
    session('s2', [{ id: 'n1', role: 'system', text: 'a note', at: at() }], { status: 'review' }),
  ] }));
  app = await createCompanion({ dataDir, omp, ompSessionsDir: join(dataDir, 'omp-sessions') });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const post = async (id, body) => (await fetch(`http://127.0.0.1:${app.server.address().port}/api/sessions/${id}/command`, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await post('s1', { type: 'prompt', message: 'Implement the gaps' });
  const s = app.store.sessions.find(x => x.id === 's1');
  await until(() => s.status === 'review');
  assert.equal(s.status, 'review');
  assert.ok(s.messages.length > 700);
  assert.deepEqual(s.messages.filter(m => m.role === 'user').map(m => m.text), ['Implement the gaps']);
  assert.equal(s.promptTrimmed, undefined);
  assert.ok(omp.sessions[0].args.includes('--plan-yolo'), 'the first launch gets its first-launch-only flag');

  const page = await livePage(app, '#/s/s1');
  await until(() => markDone.test(page.els.get('topbar').innerHTML));
  assert.match(page.els.get('topbar').innerHTML, markDone);
  assert.match(page.els.get('topbar').innerHTML, editLast);
  assert.doesNotMatch(page.thread(), /Implement the gaps/);
  assert.match(page.thread(), /Load earlier messages/);
  const act = { dataset: { act: 'complete' }, closest: () => null };
  page.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
  await until(() => s.status === 'done');
  assert.equal(s.status, 'done', 'clicking Mark as done completes the session');
  await page.go('#/s/s2');
  await until(() => /Chat s2/.test(page.els.get('topbar').innerHTML));
  assert.doesNotMatch(page.els.get('topbar').innerHTML, markDone, 'a session never prompted has no Mark as done');
  assert.doesNotMatch(page.els.get('topbar').innerHTML, editLast);

  // A restart restores the prompt, so the session is past its first launch.
  await app.close();
  const omp2 = fakeOmp();
  app = await createCompanion({ dataDir, omp: omp2, ompSessionsDir: join(dataDir, 'omp-sessions') });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const restored = app.store.sessions.find(x => x.id === 's1');
  assert.equal(restored.promptTrimmed, undefined);
  assert.deepEqual(restored.messages.map(m => m.id), s.messages.map(m => m.id));
  assert.equal(app.store.sessions.find(x => x.id === 's2').promptTrimmed, undefined);
  await post('s1', { type: 'todos', phases: [] });
  assert.ok(omp2.last && !omp2.last.args.includes('--plan-yolo'), 'a relaunch does not force plan mode again');
});

test('sessions saved before the trimmed-prompt flag existed: a full transcript without a prompt still shows Mark as done', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-trimmed-legacy-'));
  const full = Array.from({ length: 600 }, (_, i) => i % 2 ? reply('a' + i, 'step ' + i, i) : { id: 't' + i, role: 'tool', text: 'Done · read', at: at(i), tool: { name: 'read', args: '{}', status: 'done', result: 'ok' } });
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects: [], activity: [], archived: [], sessions: [
    session('old', full, { status: 'review' }),
    session('few', full.slice(0, 20), { status: 'paused' }),
  ] }));
  const app = await createCompanion({ dataDir, omp: fakeOmp(), ompSessionsDir: join(dataDir, 'omp-sessions') });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  assert.equal(app.store.sessions.find(x => x.id === 'old').promptTrimmed, true);
  assert.equal(app.store.sessions.find(x => x.id === 'few').promptTrimmed, undefined, 'a window the cap never filled lost nothing');
  const page = await livePage(app, '#/s/old');
  await until(() => markDone.test(page.els.get('topbar').innerHTML));
  assert.match(page.els.get('topbar').innerHTML, markDone);
  await page.go('#/s/few');
  await until(() => /Chat few/.test(page.els.get('topbar').innerHTML));
  assert.doesNotMatch(page.els.get('topbar').innerHTML, markDone);
});

test('phone: a running session gets the one-row composer, plugin pills and folded widgets; hidden plugins only count in "Plugins (N)"', async () => {
  const s = session('s1', [reply('m1', 'hello')], {
    status: 'running',
    _status: { usage: 'Claude 5h ██░ 69% left', git: 'main ↑2', blank: '   ' },
    _widgets: { todo: ['Next: tests', 'Then: ship'], 'collab-qr': ['▄▄ ▄', '█ ██'] },
  });
  const phone = boot({ phone: true, storage: { 'omp-hidden-plugins': '["git"]' }, respond: stateOf(store([s])) });
  await flush();
  const extras = phone.els.get('extras').innerHTML, buttons = phone.els.get('buttons').innerHTML;
  assert.match(extras, /data-plugin-open="usage"[^>]*aria-label="usage: Claude 5h ██░ 69% left"/);
  assert.match(extras, /<span class="ext-bar">██░<\/span>/, 'progress bars run in monospace');
  assert.doesNotMatch(extras, /data-plugin-open="git"/, 'a plugin turned off in the sheet leaves the strip');
  assert.doesNotMatch(extras, /blank/, 'an empty status is no plugin');
  assert.match(extras, /Plugins \(4\)/, 'the hidden plugin is still reachable from the sheet');
  assert.match(extras, /<details class="extra-wdg"[^>]*data-key="wdg:todo"/, 'widgets fold on a phone');
  assert.match(extras, /<pre class="extra-widget" title="collab-qr">/, 'the QR code stays whole, so it can be scanned');
  assert.match(buttons, /composer-send/);
  assert.match(buttons, /composer-more/, 'Stop & send moves into ⋯');

  const desktop = boot({ respond: stateOf(store([s])) });
  await flush();
  assert.doesNotMatch(desktop.els.get('extras').innerHTML, /ext-pill|extra-wdg/, 'desktop keeps its status lines and open widgets');
  assert.doesNotMatch(desktop.els.get('buttons').innerHTML, /composer-more/);
});

test('Check for updates and update sits above Restart companion, installs without asking, and reloads into the new version', async () => {
  let instance = 'old';
  const app = boot({ respond: url => {
    if (url === '/api/app-update') return { body: { ok: true, state: 'downloading', version: '2.0.0', current: '1.9.0' } };
    if (url === '/api/instance') return { body: { instance, appVersion: instance === 'old' ? '1.9.0' : '2.0.0' } };
    if (url.startsWith('/api/state')) return { body: { ...store([session('s1', [])]), instance, canAppUpdate: true, canRestart: true, appVersion: instance === 'old' ? '1.9.0' : '2.0.0' } };
  } });
  await flush();
  const html = app.els.get('topbar').innerHTML;
  assert.ok(html.includes('Check for updates and update'), 'the entry is in the session menu');
  assert.ok(html.indexOf('Check for updates and update') < html.indexOf('Restart companion…'), 'above Restart companion');
  const act = { dataset: { act: 'appUpdate' }, closest: () => null };
  app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
  await flush();
  assert.ok(app.calls.some(c => c.url === '/api/app-update'), 'the app update was asked for');
  assert.ok(app.toasts.includes('Updating to 2.0.0. The app restarts when it is ready; this page follows.'), app.toasts.join('|'));
  assert.equal(app.location.reloads, 0, 'the page waits for the app to come back');
  instance = 'new';
  await app.timers.filter(t => t.ms === 3000).at(-1).fn();
  await flush();
  assert.equal(app.location.reloads, 1, 'the new version answers as a new instance');
  assert.deepEqual(JSON.parse(app.stored['omp-app-updated']), { version: '2.0.0' });

  const reloaded = boot({ session: { 'omp-app-updated': JSON.stringify({ version: '2.0.0' }) }, respond: stateOf({ ...store([session('s1', [])]), instance: 'new', canAppUpdate: true, appVersion: '2.0.0' }) });
  await flush();
  assert.ok(reloaded.toasts.includes('OMP Control Room updated to 2.0.0.'), reloaded.toasts.join('|'));
  assert.equal(reloaded.stored['omp-app-updated'], undefined, 'said once');
});

test('an app update that finds nothing says so and leaves the page where it is', async () => {
  const app = boot({ respond: url => {
    if (url === '/api/app-update') return { body: { ok: true, state: 'up-to-date', current: '1.9.0' } };
    if (url.startsWith('/api/state')) return { body: { ...store([session('s1', [])]), instance: 'same', canAppUpdate: true, appVersion: '1.9.0' } };
  } });
  await flush();
  const act = { dataset: { act: 'appUpdate' }, closest: () => null };
  app.listeners.click[0]({ preventDefault() {}, target: { closest: sel => sel === '[data-act]' ? act : null } });
  await flush();
  assert.ok(app.toasts.includes('OMP Control Room 1.9.0 is up to date.'), app.toasts.join('|'));
  assert.equal(app.location.reloads, 0);
});
