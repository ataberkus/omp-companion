// OMP Control Room: sessions in the sidebar, the conversation in the middle, one composer that knows what "continue" means.
(() => {
  'use strict';
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = p => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');
  const norm = p => String(p || '').replace(/\//g, '\\').toLowerCase();
  // toLocale*String with options builds a new ICU formatter on every call (50-250 µs; a render makes hundreds), so ago() and
  // clock() share one each. One older than a second is rebuilt, so a time-zone or locale change still shows within a second.
  const fmts = {};
  const dateFmt = (k, locale, opts) => { const f = fmts[k], now = Date.now(); return f && now - f.at < 1000 ? f.fmt : (fmts[k] = { fmt: new Intl.DateTimeFormat(locale, opts), at: now }).fmt; };
  const ago = iso => {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (!isFinite(s)) return '';
    if (s < 45) return 'now';
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    if (s < 86400 * 7) return Math.round(s / 86400) + 'd';
    return dateFmt('ago', 'en', { month: 'short', day: 'numeric' }).format(new Date(iso));
  };
  // ago() yields '5m' or a date; only relative units read well with "ago".
  const agoText = iso => { const a = ago(iso); return /\d[mhd]$/.test(a) ? a + ' ago' : a === 'now' ? 'just now' : a ? 'on ' + a : ''; };
  const clock = iso => { const d = new Date(iso); return isNaN(d) ? '' : dateFmt('clock', undefined, { hour: '2-digit', minute: '2-digit' }).format(d); }; // numeric only, so the system's 12/24h choice stays
  // Bounded memo: a hit moves the key to the newest end, the oldest entry falls out past `cap`.
  function memo(cache, key, fn, cap = 400) {
    if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
    const v = fn();
    cache.set(key, v);
    if (cache.size > cap) cache.delete(cache.keys().next().value);
    return v;
  }
  const trim = (map, cap) => { while (map.size > cap) map.delete(map.keys().next().value); };
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fmtTokens = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
  const STATUS = { queued: 'Starting', running: 'Working', review: 'Ready for review', paused: 'Idle', error: 'Error', done: 'Done', history: 'OMP history', cliBusy: 'Working in a terminal', cliIdle: 'Open in a terminal' };

  // ---------- markdown ----------
  const KEYWORDS = 'const|let|var|function|return|if|else|elif|for|while|do|switch|case|break|continue|import|from|export|default|class|extends|new|async|await|def|lambda|fn|pub|struct|enum|impl|trait|use|mut|match|type|interface|true|false|null|undefined|None|True|False|nil|self|this|public|private|protected|static|void|int|char|bool|float|double|auto|namespace|try|catch|except|finally|throw|raise|with|yield|in|of|not|and|or|is|package|func|go|defer|select|echo|then|fi|done|esac|foreach|param';
  const HASH_COMMENT = /^(py|python|sh|bash|shell|zsh|yaml|yml|toml|rb|ruby|ps1|powershell|pwsh|r|perl|dockerfile|make|makefile|conf|ini)$/i;
  const C_COMMENT = /^(js|jsx|mjs|cjs|ts|tsx|mts|cts|javascript|typescript|c|h|cc|cpp|cxx|hpp|hh|c\+\+|cs|csharp|java|kt|kts|kotlin|go|rs|rust|swift|scala|dart|php|jsonc|json5|groovy|gradle|zig|proto|sol|scss|less)$/i;
  function highlight(code, lang) {
    if (/^(diff|patch)$/i.test(lang || '')) {
      return code.split('\n').map(l => {
        const cls = l.startsWith('+') ? 'tok-add' : l.startsWith('-') ? 'tok-del' : l.startsWith('@@') ? 'tok-n' : '';
        return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
      }).join('\n');
    }
    const hash = HASH_COMMENT.test(lang || '');
    const re = new RegExp('(' + [C_COMMENT.test(lang || '') && String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`, hash && String.raw`#[^\n]*`, '(?!)'].filter(Boolean).join('|') + String.raw`)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|` + '`(?:[^`\\\\]|\\\\.)*`' + String.raw`)|\b(` + KEYWORDS + String.raw`)\b|\b(0x[\da-fA-F]+|\d+(?:\.\d+)?)\b`, 'g');
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : 'n';
      out += `<span class="tok-${cls}">${esc(m[0])}</span>`;
      last = re.lastIndex;
    }
    return out + esc(code.slice(last));
  }

  // ---------- math ----------
  // KaTeX 0.19.1, vendored in local-dist/vendor/katex (woff2 fonts only), loads the first time a message has math. Until it
  // has loaded, or when it can't (a missing file, the tests' vm), a formula shows its TeX source as text.
  const KATEX = '/vendor/katex/';
  // The companion names each KaTeX file's version (meta omp-katex: css, js, copy-tex), so the files are cached for good.
  const katexV = (document.querySelector?.('meta[name="omp-katex"]')?.content || '').split(' ');
  const katexUrl = (name, i) => KATEX + name + (katexV[i] ? '?v=' + katexV[i] : '');
  // trust: false leaves \href, \url and \includegraphics inert; maxSize and maxExpand cap crafted input.
  const KATEX_OPTS = { throwOnError: false, trust: false, strict: 'ignore', output: 'htmlAndMathml', maxSize: 50, maxExpand: 1000 };
  const MATH_MAX = 20000; // longer TeX shows as source: KaTeX's own limits don't bound plain length
  let katexLoad = null, katexFailures = 0;
  function loadKatex() {
    if (katexLoad || globalThis.katex || !document.head || !document.createElement) return;
    const els = [];
    const add = (tag, attrs) => new Promise((ok, fail) => { const el = Object.assign(document.createElement(tag), attrs, { onload: ok, onerror: fail }); els.push(el); document.head.appendChild(el); });
    katexLoad = Promise.all([add('link', { rel: 'stylesheet', href: katexUrl('katex.min.css', 0) }), add('script', { src: katexUrl('katex.min.js', 1) })])
      .then(() => { if (!globalThis.katex) throw new Error('KaTeX did not load'); })
      .then(() => {
        // Copying a selection with formulas puts their TeX on the clipboard, as $…$ and $$…$$.
        add('script', { src: katexUrl('contrib/copy-tex.min.js', 2) }).catch(() => {});
        // Markup rendered while KaTeX was missing shows source: drop every cache holding it and render the view again.
        mathCache.clear(); mdCache.clear(); mdNew.length = 0; bodyCache.clear(); partSets.clear();
        S.lastSig = ''; update(); showMathPreview();
      }, () => {
        // A failed load (offline phone, missing file) is tried again a minute later, up to 5 times, not on every render.
        els.forEach(el => el.remove?.());
        if (++katexFailures < 5) setTimeout(() => { katexLoad = null; loadKatex(); }, 60000);
      });
  }
  const mathCache = new Map();
  // TeX → KaTeX markup, or null while KaTeX isn't loaded. Bad TeX comes back as KaTeX's .katex-error span: the source, with
  // the parse error as its title.
  function tex2html(tex, display) {
    const k = globalThis.katex;
    if (!k) { loadKatex(); return null; }
    return memo(mathCache, (display ? 'D' : 'I') + tex, () => {
      try {
        if (tex.length > MATH_MAX) throw new Error(`Formula longer than ${MATH_MAX} characters`);
        return k.renderToString(tex, { ...KATEX_OPTS, displayMode: display });
      } catch (e) { return `<span class="katex-error" title="${esc(String(e?.message || e))}">${esc(tex)}</span>`; }
    }, 2000);
  }
  const isMathError = html => html.startsWith('<span class="katex-error"');
  const mathInline = (tex, src) => { const h = tex2html(tex, false); return h == null ? `<span class="math-src">${esc(src)}</span>` : `<span class="math-inline">${h}</span>`; };
  // Display math: scrolls sideways when wide; the title shows its TeX, the button copies it (see copyBlock). The button's
  // label is CSS content, so a copied selection holds the formula's TeX and not "Copy LaTeX".
  const mathBlock = (tex, tag = 'div') => {
    const h = tex2html(tex, true);
    return `<${tag} class="math-block${h == null ? ' pending' : ''}" data-tex="${esc(tex)}"><button type="button" class="copy" data-copy aria-label="Copy LaTeX source"></button><${tag} class="math-scroll" title="${esc(tex)}">${h ?? `<code class="math-src">${esc(tex)}</code>`}</${tag}></${tag}>`;
  };
  // ```latex and ```tex also hold whole documents and snippets that aren't formulas: those stay code blocks.
  const isFormula = (code, lang) => !!code.trim() && (/^math$/i.test(lang) || (!/\\(documentclass|usepackage|begin\s*\{document\})/.test(code) && !isMathError(tex2html(code.trim(), true) ?? '')));
  // $…$ and \(…\) inline, $$…$$ and \[…\] display, held like code spans so emphasis, links and escaping never reach inside.
  // A single $ follows pandoc: no space after the opener, none before the closer and no digit after it, so "$5 and $10"
  // stays text. \$ is a literal dollar. One pass collects the delimiters; each kind's closer is found by a pointer that only
  // moves forward, so text full of unmatched $ is scanned once rather than again from every opener.
  const PAIR = { '$': '$', '$$': '$$', '\\(': '\\)', '\\[': '\\]' };
  const isSpace = c => c === undefined || /\s/.test(c);
  const isCloser = p => !isSpace(p.s[p.at - 1]) && !/\d/.test(p.s[p.at + 1] || '');
  function holdMath(s, hold) {
    if (!s.includes('$') && !s.includes('\\')) return s;
    const toks = [];
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { if ('$()[]'.includes(s[i + 1] || '_')) toks.push({ s, at: i, kind: c + s[i + 1] }); i++; }
      else if (c === '$') toks.push({ s, at: i, kind: s[i + 1] === '$' ? (i++, '$$') : '$' });
    }
    const ptr = {};
    const find = (kind, from, ok) => { let k = Math.max(ptr[kind] ?? 0, from); while (k < toks.length && !(toks[k].kind === kind && (!ok || ok(toks[k])))) k++; ptr[kind] = k; return k < toks.length ? k : -1; };
    let out = '', last = 0;
    for (let t = 0; t < toks.length; t++) {
      const { at, kind } = toks[t];
      if (kind === '\\$') { out += s.slice(last, at) + hold('$'); last = at + 2; continue; }
      const pair = PAIR[kind];
      if (!pair || (kind === '$' && isSpace(s[at + 1]))) continue;
      const k = find(pair, t + 1, kind === '$' ? isCloser : null);
      if (k < 0) continue;
      const end = toks[k].at, tex = s.slice(at + kind.length, end);
      if (!tex.trim() || tex.includes('\u0000')) continue; // empty, or around a code span
      out += s.slice(last, at) + hold(kind === '$' || kind === '\\(' ? mathInline(tex, s.slice(at, end + pair.length)) : mathBlock(tex.trim(), 'span'));
      last = end + pair.length; t = k;
    }
    return out + s.slice(last);
  }

  function inline(src, breaks) {
    src = String(src).replace(/\u0000/g, ''); // NUL delimits the placeholder slots below
    const slots = [];
    const hold = html => `\u0000${slots.push(html) - 1}\u0000`;
    const unhold = s => s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
    let s = src.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code) => hold(`<code>${esc(code.replace(/^ (.*) $/, '$1'))}</code>`));
    s = holdMath(s, hold);
    // Link text keeps the code and math held in it; a URL stops at a held slot.
    const link = (u, t) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${unhold(esc(t))}</a>`);
    // Link text excludes '[' and bold bodies stop at the next delimiter, so no opener rescans the rest of the text (crafted input froze the tab).
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>\u0000]+)>/g, (_, u) => link(u, u));
    s = s.replace(/\[([^[\]\n]+)\]\(((?:https?:\/\/|mailto:)(?:[^\s()\u0000]|\([^\s()\u0000]*\))+)(?:\s+"[^"]*")?\)/g, (_, t, u) => link(u, t));
    s = s.replace(/(^|[\s(])(https?:\/\/(?:[^\s<>()\u0000]|\([^\s<>()\u0000]*\))*(?:[^\s<>().,;:!?'"\u0000]|\([^\s<>()\u0000]*\)))/g, (_, pre, u) => pre + link(u, u));
    s = esc(s);
    s = s.replace(/\*\*(?=\S)((?:[^*]|\*(?!\*))*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/__(?=\S)((?:[^_]|_(?!_))*?\S)__(?!\w)/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)((?:[^~]|~(?!~))*?\S)~~/g, '<del>$1</del>');
    s = breaks ? s.replace(/\n/g, '<br>') : s.replace(/(?<! ) {2,}\n/g, '<br>').replace(/\n/g, ' '); // lookbehind: a long space run is scanned once, not from every space
    return unhold(s);
  }

  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const FENCE = /^\s{0,3}(```+|~~~+)\s*([^\s`]*)/;
  const MATH_OPEN = /^\s*(\$\$|\\\[)(.*)$/;
  const isTableSep = l => l.includes('|') && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(l.trim());
  const indentOf = l => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
  // A | inside $…$, $$…$$ or \(…\) belongs to the formula, not the row. Each pattern stops at the next delimiter of its kind.
  const MATH_SPAN = /\$\$[^$]+\$\$|\$[^$\s](?:[^$]*[^$\s])?\$(?!\d)|\\\((?:[^\\]|\\[^()])*\\\)/g;
  const cells = l => l.trim().replace(/\u0001/g, '').replace(MATH_SPAN, m => m.replace(/\|/g, '\u0001')).replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|').replace(/\u0001/g, '|'));
  // A display formula starting a line ($$ or \[) and its lines up to the closer; null when unclosed (still streaming: it
  // shows as text until the closer arrives) or text follows the closer. unclosed: closers already known to be missing
  // from the rest of the message, so a run of unclosed openers is not rescanned to the end from each.
  function mathLines(lines, i, m, unclosed) {
    const close = m[1] === '$$' ? '$$' : '\\]';
    if (unclosed.has(close)) return null;
    const body = [];
    for (let j = i, rest = m[2]; ; rest = lines[++j]) {
      if (j >= lines.length) { unclosed.add(close); return null; }
      const at = rest.indexOf(close);
      if (at < 0) { body.push(rest); continue; }
      if (rest.slice(at + close.length).trim()) return null;
      body.push(rest.slice(0, at));
      const tex = body.join('\n').trim();
      return tex ? { tex, next: j + 1 } : null;
    }
  }

  // Rendering is pure in (text, breaks); cache it so every poll doesn't re-parse and re-highlight the whole thread. Only
  // top-level calls: nested list items and quotes render inside their parent's entry, and caching them too pushed a long
  // thread past the cap, where a full pass evicts every entry before it is reached again. 1200 covers the 600-message
  // transcript plus advisor reviews.
  const mdCache = new Map();
  // A streaming message (the tail, the live thought) misses once per poll with a longer text: the entry of the text before
  // it, a prefix, is dropped, or 1200 such partials (up to 80 KB each) would fill the cache. mdNew: the last keys rendered.
  const mdNew = [];
  const md = (src, breaks = false, depth = 0) => {
    if (depth) return mdRaw(src, breaks, depth);
    const k = (breaks ? '1' : '0') + String(src ?? '');
    if (!mdCache.has(k)) { const i = mdNew.findIndex(p => k.startsWith(p)); if (i >= 0) mdCache.delete(mdNew.splice(i, 1)[0]); mdNew.push(k); if (mdNew.length > 4) mdNew.shift(); }
    return memo(mdCache, k, () => mdRaw(src, breaks), 1200);
  };
  function mdRaw(src, breaks = false, depth = 0) {
    // Nesting past 20 levels (crafted '- - - …' or '>>>…') renders as plain text instead of overflowing the stack.
    if (depth > 20) return `<p>${inline(String(src ?? '').trim(), breaks)}</p>`;
    const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
    let out = '', i = 0;
    const unclosed = new Set();
    const isBlockStart = l => FENCE.test(l) || MATH_OPEN.test(l) || /^\s{0,3}#{1,6}\s/.test(l) || /^\s*>/.test(l) || LIST.test(l) || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l);
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(FENCE))) {
        const fence = m[1], lang = m[2] || '';
        const body = [];
        i++;
        const close = new RegExp(`^\\s{0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
        while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
        const closed = i < lines.length; // a ```math still streaming shows as code until it closes
        i++;
        const code = body.join('\n');
        if (closed && /^(math|latex|tex)$/i.test(lang) && isFormula(code, lang)) { out += mathBlock(code.trim()); continue; }
        out += `<div class="codeblock"><div class="bar"><span>${esc(lang || 'text')}</span><button class="copy" data-copy>Copy</button></div><pre><code>${lang && !/^(text|txt|plain|plaintext|console|log|output)$/i.test(lang) ? highlight(code, lang) : esc(code)}</code></pre></div>`;
        continue;
      }
      if ((m = line.match(MATH_OPEN)) && (m = mathLines(lines, i, m, unclosed))) { out += mathBlock(m.tex); i = m.next; continue; }
      if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/))) { out += `<h${m[1].length}>${inline(m[2].trimEnd().replace(/(^|\s)#+$/, '').trim())}</h${m[1].length}>`; i++; continue; }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out += '<hr>'; i++; continue; }
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const start = i, head = cells(line);
        const align = cells(lines[i + 1]).map(c => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : '');
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
        const td = (tag, c, j) => `<${tag}${align[j] ? ` style="text-align:${align[j]}"` : ''}>${inline(c)}</${tag}>`;
        out += `<div class="table-block" data-md="${esc(lines.slice(start, i).join('\n'))}"><button type="button" class="copy" data-copy aria-label="Copy table as Markdown">Copy</button><div class="table-wrap"><table><thead><tr>${head.map((c, j) => td('th', c, j)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, j) => td('td', r[j] || '', j)).join('')}</tr>`).join('')}</tbody></table></div></div>`;
        continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && (lines[i].trim() ? /^\s*>/.test(lines[i]) || !isBlockStart(lines[i]) : /^\s*>/.test(lines[i + 1] || ''))) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        out += `<blockquote>${md(body.join('\n'), breaks, depth + 1)}</blockquote>`;
        continue;
      }
      if (LIST.test(line)) {
        const block = [];
        const baseIndent = indentOf(line);
        const ordered = /\d/.test(line.match(LIST)[2]);
        const sameKind = l => { const m = l.match(LIST); return m && /\d/.test(m[2]) === ordered; };
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            const next = lines[i + 1];
            if (next && (indentOf(next) > baseIndent || (sameKind(next) && indentOf(next) === baseIndent))) { block.push(''); i++; continue; }
            break;
          }
          if (indentOf(l) < baseIndent) break;
          if (indentOf(l) === baseIndent && (LIST.test(l) ? !sameKind(l) : isBlockStart(l))) break;
          block.push(l); i++;
        }
        out += mdList(block, baseIndent, breaks, depth);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !(para.length && isBlockStart(lines[i])) && !(lines[i].includes('|') && isTableSep(lines[i + 1] || ''))) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);
      out += `<p>${inline(para.join('\n').trim(), breaks)}</p>`;
    }
    return out;
  }
  function mdList(block, baseIndent, breaks, depth) {
    const items = [];
    for (const l of block) {
      const m = l.match(LIST);
      if (m && indentOf(l) <= baseIndent + 1) items.push({ marker: m[2], lines: [m[3]], width: indentOf(l) + m[2].length + 1 });
      else if (items.length) items[items.length - 1].lines.push(l.replace(new RegExp(`^\\s{0,${items[items.length - 1].width}}`), ''));
    }
    const ordered = /\d/.test(items[0]?.marker || '');
    const start = ordered ? parseInt(items[0].marker, 10) : 1;
    const lis = items.map(it => {
      let text = it.lines.join('\n'), cls = '', box = '';
      const t = text.match(/^\[( |x|X)\]\s+/);
      if (t) { cls = ' class="task-item"'; box = `<input type="checkbox" disabled${t[1] === ' ' ? '' : ' checked'} aria-label="${t[1] === ' ' ? 'Not done' : 'Done'}"> `; text = text.slice(t[0].length); }
      let html = md(text, breaks, depth + 1);
      html = html.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
      return `<li${cls}>${box}${html}</li>`;
    }).join('');
    return ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${lis}</ol>` : `<ul>${lis}</ul>`;
  }

  // ---------- state & api ----------
  const KEY = 'omp-web-token';
  const clientHeaders = { 'X-OMP-Protocol': '2', 'X-OMP-Capabilities': 'stream,paging,devices' };
  const S = {
    token: '', store: null, native: [], online: null, filter: 'all', search: '', groupBy: 'time', groupDrag: null, groupDragEnd: 0,
    tx: null, // the viewed transcript as last merged: { session, epoch, rev, messages } (see mergeTx)
    txPrev: new Map(), // session → its transcript as last merged, for the sessions viewed just before (see mergeTx)
    sx: null, // the session summaries and other store fields as last merged: { epoch, rev, top, order, sessions } (see mergeStore)
    previews: new Map(), home: { roots: null, recent: null, listing: null, filter: '', isolate: false, prompt: '' },
    // queueOpen: the session views whose queue box lists every queued message (kept for this browser tab's session).
    attachments: [], queueOpen: (() => { try { return new Set(JSON.parse(sessionStorage.getItem('omp-queue-open') || '[]')); } catch { return new Set(); } })(), view: '', lastSig: '', nativeAt: 0,
    models: null, picker: null, nativeChoice: new Map(), nativeAdv: new Map(), expandAll: false,
    bg: new Map(), subs: new Map(), subParent: new Map(), sideOpen: true, sideTab: 'plan', finishedOpen: false, sideCounts: null, ompUpdate: { status: 'idle' },
    noticeSeen: new Map(), cmds: new Map(), cmdsLoading: new Set(), slash: null,
    planBusy: new Set(), planSubmitted: new Set(),
    enhance: new Map(), // view → { id, original, model, step } while an enhance runs
    enhanceFail: new Map(), // view → why its last enhance failed, on its draft until the draft is sent or enhanced again
    // view → { original, enhanced, mode: 'undo' | 'redo' | 'offer' } once an enhance lands: the composer's Undo/Redo
    // control, which outlives toasts and survives view switches until the draft is sent, discarded or the control dismissed.
    enhanceUndo: new Map(),
    // view → its in-flight send: { text, imagePreview, queued, at } for a composer message, {} for other prompts. Keyed by
    // view, so a send still going out to one session never blocks another session's composer.
    sending: new Map(),
    ownDrafts: new Map(), // draft-session view → { home, seq } for those New-session Enhance moved a draft into
  };
  S.sideOpen = innerWidth > 1100;
  try { const v = localStorage.getItem('omp-side'); if (v && innerWidth > 1100) S.sideOpen = v === '1'; } catch {}
  S.home.model = ''; S.home.thinking = '';
  // Claude Code sessions open in a terminal (pollLive): the last answer, its ETag, the takeovers this page asked to wait for
  // the turn, and the viewed history rows' transcript validators.
  S.live = { rev: 0, sessions: {}, taken: {} }; S.liveTag = { tag: '' }; S.liveAt = 0; S.liveReady = false; S.agyLive = { rev: 0, sessions: {}, taken: {} }; S.agyLiveTag = { tag: '' }; S.agyLiveAt = 0; S.agyLiveReady = false; S.codexLive = { rev: 0, sessions: {}, taken: {} }; S.codexLiveTag = { tag: '' }; S.codexLiveReady = false; S.ompLive = { rev: 0, sessions: {}, taken: {} }; S.ompLiveTag = { tag: '' }; S.ompLiveReady = false; S.takeoverAsked = new Set(); S.previewTags = new Map(); S.previewLive = new Set(); S.previewAt = 0; S.takingOver = false;
  try { S.expandAll = localStorage.getItem('omp-expand-activity') === '1'; S.diffMode = localStorage.getItem('omp-diff-mode') || ''; S.groupBy = localStorage.getItem('omp-group-by') || 'time'; S.finishedKind = localStorage.getItem('omp-finished-kind') || 'all'; } catch {}
  // Per-device UI memory: the status filter and the side panel's tab (sidebar width, folding, grouping, engine and
  // focus are kept beside their own setters).
  try { const f = localStorage.getItem('omp-filter'); if (['all', 'active', 'panel', 'archived'].includes(f)) S.filter = f; const t = localStorage.getItem('omp-side-tab'); if (t === 'plan' || t === 'activity') S.sideTab = t; } catch {}
  S.advReviews = true; S.advImportant = false; S.advHidden = false;
  try { S.advReviews = localStorage.getItem('omp-adv-reviews') !== '0'; S.advImportant = localStorage.getItem('omp-adv-important') === '1'; S.advHidden = localStorage.getItem('omp-adv-hidden') === '1'; } catch {}
  // Phones: the composer shrinks to one row while OMP works (omp-compact-composer, on unless '0'); plugins hidden from the
  // status strip above it (omp-hidden-plugins, a JSON array of extension keys). Per device, like the other omp- keys.
  S.compactComposer = true; S.hiddenPlugins = new Set();
  try { S.compactComposer = localStorage.getItem('omp-compact-composer') !== '0'; const h = JSON.parse(localStorage.getItem('omp-hidden-plugins') || '[]'); if (Array.isArray(h)) S.hiddenPlugins = new Set(h.map(String)); } catch {}
  // Prompt boxes (composer, New session prompt, steer/queued edits, handoff, …) skip the browser's spell check: prompts
  // are full of paths and identifiers it underlines as errors. omp-spellcheck '1' turns it back on, per device.
  S.spellcheck = false;
  try { S.spellcheck = localStorage.getItem('omp-spellcheck') === '1'; } catch {}
  const spell = () => ` data-prompt spellcheck="${S.spellcheck}"`;
  // Over Tailscale, or with OMP_WEB_NO_TOKEN, the companion puts a token in the page, so nothing asks for it.
  const metaToken = document.querySelector('meta[name="omp-token"]')?.content || '';
  S.token = metaToken;
  if (!S.token) try { S.token = sessionStorage.getItem(KEY) || ''; } catch {}
  // Consume an existing 1.x link once. New links carry no credential.
  const hashToken = new URLSearchParams(location.hash.slice(1)).get('token');
  if (hashToken) { S.token = hashToken; try { sessionStorage.setItem(KEY, hashToken); } catch {} history.replaceState(null, '', location.pathname); }

  // A reply's JSON body, calling `progress` as its chunks arrive. They are counted off a clone: Chromium reports a fetch
  // whose body a stream reader read to the end as canceled (ERR_ABORTED) about half the time, never one read by res.json().
  async function readJson(res, progress) {
    const reader = res.body && res.clone?.().body?.getReader?.();
    if (reader) (async () => { while (!(await reader.read()).done) progress(); })().catch(() => {});
    return res.json();
  }
  // `token` probes a pasted token without adopting it; `etag` ({ tag }) makes the GET conditional and resolves null on 304.
  // `keepalive` lets the request outlive the page (a closing tab); browsers cap such bodies at 64 KB, so larger ones go as usual.
  // A refused request's error carries its HTTP status.
  // `timeout` covers the reply's headers, then each stretch of its body that brings nothing: a slow link that keeps
  // delivering finishes a big first /state (1 MB takes 40 s at 200 kbit/s), a stalled one still fails. Where there is no
  // AbortController (the tests' stand-ins), it covers the whole request.
  async function api(p, body, { timeout = 30000, token = S.token, etag, keepalive = false } = {}) {
    if (!token) throw Object.assign(new Error('Not connected.'), { auth: true });
    const json = body === undefined ? undefined : JSON.stringify(body);
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    let res, data, last = Date.now(), timer;
    const idle = () => { const left = last + timeout - Date.now(); if (left > 0) timer = setTimeout(idle, left); else ac.abort(); };
    const failed = e => new Error(/^(Timeout|Abort)Error$/.test(e?.name) ? 'The companion did not answer in time.' : 'The companion is not reachable.');
    if (ac) timer = setTimeout(idle, timeout);
    try {
      try {
        res = await fetch('/api' + p, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { ...clientHeaders, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(etag?.tag ? { 'If-None-Match': etag.tag } : {}) },
          body: json,
          signal: ac ? ac.signal : AbortSignal.timeout(timeout),
          ...(keepalive && json && json.length < 60000 ? { keepalive: true } : {}),
        });
      } catch (e) { throw failed(e); }
      const role = res.headers?.get?.('X-OMP-Role');
      if (token === S.token && role && S.role !== role) {
        S.role = role;
        document.body?.classList?.toggle('reader', role === 'read');
        if (role === 'read' && current().kind === 'home') renderHome();
      }
      last = Date.now();
      // Drain the empty body: Chrome cancels a fetch whose body is never read (DevTools/Puppeteer log every 304 as ERR_ABORTED).
      if (res.status === 304) { await res.text().catch(() => {}); return null; }
      // A body that does not arrive whole (timed out, the link dropped) fails the request: taken as an empty reply, an
      // empty store would stick, its ETag making every later poll a 304. Only a body that is not JSON reads as {}.
      try { data = await readJson(res, () => { last = Date.now(); }); }
      catch (e) { if (res.ok && e?.name !== 'SyntaxError') throw failed(e); data = {}; }
    } finally { if (ac) clearTimeout(timer); }
    if (res.status === 401) {
      if (token !== S.token) throw Object.assign(new Error('That password or token was not accepted. Check it and try again.'), { auth: true });
      // No-token mode: the page's embedded token goes stale when the companion restarts; a reload carries the new one.
      if (metaToken && token === metaToken) { location.reload(); throw Object.assign(new Error('Reconnecting to the restarted companion…'), { auth: true }); }
      setToken(''); throw Object.assign(new Error('The password or connection token is no longer valid. Enter it again or request a new device token.'), { auth: true });
    }
    if (!res.ok) throw Object.assign(new Error(data.error || `The companion rejected the request (HTTP ${res.status}).`), { status: res.status, code: data.code });
    if (etag) etag.tag = res.headers?.get?.('ETag') || '';
    return data;
  }
  // The native window supplies its owner token only to this PC's dashboard after load.
  window.ompDesktopConnect = token => {
    if (token && !S.token) { setToken(token); refreshNative(); }
  };
  function setToken(t) {
    if (S.token !== t) { S.role = undefined; document.body?.classList?.remove('reader'); }

    if (S.token !== t) stopStream();
    S.token = t;
    try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch {}
    if (!t) { S.store = null; S.native = []; S.nativeTag = null; S.online = null; S.stateTag = ''; S.tx = null; S.txPrev.clear(); S.sx = null; leaveScreen(); }
    route();
  }
  function toast(msg, kind = '', action) {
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
  // start.bat or the desktop app starts the companion again on the same port and token; wait until a new process (new instance id) answers.
  // Then reload: this page still runs the app.js it loaded, so dashboard changes (and new companion APIs) take effect
  // only with a fresh page. Pending composer drafts are saved first, so the reload brings them back.
  async function restartCompanion() {
    const before = S.store?.instance;
    await flushDrafts();
    try { await api('/restart', {}, { timeout: 60000 }); } catch (e) { toast(e.message, 'err'); return; }
    toast('Restarting the companion…');
    for (const end = Date.now() + 120000; Date.now() < end;) {
      await new Promise(r => setTimeout(r, 1000));
      let st;
      try { st = await api('/state?session=', undefined, { timeout: 3000 }); } catch (e) { if (e.auth) return; continue; }
      if (st?.instance && st.instance !== before) { try { sessionStorage.setItem(RESTARTED, '1'); } catch {} location.reload(); return; }
    }
    toast('The companion did not come back within 2 minutes. Check the start.bat window or the OMP Control Room app on that computer.', 'err');
  }
  // Set just before the reload that follows Restart companion; the reloaded page says the restart worked.
  const RESTARTED = 'omp-restarted';
  // Set just before the reload after an app update; the reloaded page says whether the version changed.
  const UPDATED = 'omp-app-updated';
  // Check for updates and update, from this page (a phone included): the app checks, downloads, installs and restarts
  // into a newer version without asking. The page reconnects on the same port and token, then reloads with the new
  // dashboard. Nothing found or a failure stays here as a toast; the app shows its own error window on the PC.
  async function appUpdate() {
    const instance = S.store?.instance, version = S.store?.appVersion || '';
    toast('Checking for updates…');
    let r;
    try { r = await api('/app-update', {}, { timeout: 90000 }); } catch (e) { toast(e.message, 'err'); return; }
    if (r.state === 'up-to-date') return toast(r.current ? `OMP Control Room ${r.current} is up to date.` : 'OMP Control Room is up to date.');
    if (r.state === 'error') return toast(r.error?.title ? `${r.error.title}. ${r.error.advice || ''}`.trim() : 'The update check failed.', 'err');
    if (r.state !== 'downloading' && r.state !== 'installing') return toast('The update check gave no answer. Try again.', 'err');
    toast(`Updating to ${r.version}. The app restarts when it is ready; this page follows.`);
    // The companion stops for the install and comes back on the same port and token: poll its instance id until a new
    // companion answers, then reload so this page runs the new version's dashboard. Up to an hour: the runtime download
    // can be large. /api/instance is tiny, unlike a state poll every 3 s.
    for (const end = Date.now() + 60 * 60 * 1000; Date.now() < end;) {
      await new Promise(done => setTimeout(done, 3000));
      let st;
      try { st = await api('/instance', undefined, { timeout: 5000 }); } catch (e) { if (e.auth) return; continue; }
      if (st?.instance && st.instance !== instance) {
        const next = st.appVersion || '';
        try { sessionStorage.setItem(UPDATED, JSON.stringify({ version: next && next !== version ? next : '' })); } catch {}
        location.reload();
        return;
      }
    }
    toast('The app did not come back within an hour. Check it on that computer.', 'err');
  }
  function copy(text, label = 'Copied') {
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
  const copyBlock = btn => { const tb = btn.closest('.table-block'); if (tb) { copy(tb.dataset.md, 'Table copied'); return; } const m = btn.closest('.math-block'); if (m) copy(m.dataset.tex, 'LaTeX copied'); else copy(btn.closest('.codeblock').querySelector('code').textContent, 'Code copied'); };

  // ---------- data model ----------
  const panelSessions = () => (S.store?.sessions || []).filter(s => !s.hidden);
  // Work that holds "Shut down PC when all work is done" (the companion's workPending). A live call
  // counts even between agent turns. Queued messages of a stopped session wait for the user's next message.
  const isWorking = s => s.status === 'running' || s.status === 'queued' || !!s._task || !!s._bash || !!s._live;
  // Sidebar renders look up a project for every row (~1,400 with OMP's history): index each projects array once instead of
  // scanning it per row. Arrays are replaced, never edited in place (mergeStore keeps an unchanged one across polls).
  const index = (arr, key) => { const m = new Map(); for (const x of arr) { const k = key(x); if (!m.has(k)) m.set(k, x); } return m; };
  const projIdx = new WeakMap();
  const projects = () => { const arr = S.store?.projects; if (!arr) return null; let i = projIdx.get(arr); if (!i) projIdx.set(arr, i = { id: index(arr, p => p.id), path: index(arr, p => norm(p.path)) }); return i; };
  const projectOf = s => projects()?.id.get(s.projectId);
  const projectAt = cwd => projects()?.path.get(norm(cwd));
  // A folder's sidebar name: its last segment, with its parent's when that alone says nothing (a UUID worktree, "-30").
  const folderName = cwd => { const parts = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean), last = parts.pop() || ''; return !last ? 'Unknown folder' : /^[-\d]|^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(last) && parts.length ? parts.pop() + '/' + last : last; };
  // The companion's palette (server.mjs `colors`), offered in the workspace menu.
  const WS_COLORS = ['oklch(.74 .14 50)', 'oklch(.72 .13 265)', 'oklch(.74 .12 165)', 'oklch(.7 .15 310)', 'oklch(.78 .13 95)', 'oklch(.7 .14 20)', 'oklch(.74 .11 215)', 'oklch(.72 .15 135)', 'oklch(.7 .14 345)', 'oklch(.74 .1 240)'];
  // A folder known only from OMP's history has no project record: a stable colour from its path.
  const pathColor = p => { let h = 0; for (const c of norm(p)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `oklch(.72 .12 ${h % 360})`; };
  const sessionModel = s => s.modelSelector || (s.provider && s.model && s.model !== 'OMP default' ? s.provider + '/' + s.model : '');
  const modelIdx = new WeakMap(); // models array → selector → model, for the same reason (~750 models)
  const modelInfo = sel => { const arr = S.models?.models; if (!arr) return undefined; let m = modelIdx.get(arr); if (!m) modelIdx.set(arr, m = index(arr, x => x.selector)); return m.get(sel); };
  const modelName = sel => { if (!sel) return ''; const m = modelInfo(sel); return m ? m.name : sel.slice(sel.indexOf('/') + 1); };
  const modelLabel = (sel, thinking) => sel ? modelName(sel) + (thinking && thinking !== 'off' ? ' · ' + thinking : '') : '';
  const archivedKeys = () => new Set(S.store?.archived || []);
  const pinnedKeys = () => new Set(S.store?.pinned || []);
  // Sort position: the session's last interaction (activeAt, kept by the companion: a message or shell command sent, a
  // question or plan answered, an Enhance started, the session created), so the order is the same after a reload, a
  // companion restart and on every device. Status never moves a row, nor does tool-call activity (updatedAt). Sessions
  // saved before activeAt existed fall back to their last work start (set when a message is sent), then their creation.
  const activeAt = s => s.activeAt || s.workStartedAt || s.createdAt || s.updatedAt;
  // A render pass that lists the sessions more than once (the sidebar, then the home page's recent list and cards) holds
  // one listing for the pass (heldItems): building it costs 1.6-4.6 ms on a desktop, and nothing in between changes it.
  let heldItems = null;
  function items() { return heldItems || listItems(); }
  function listItems() {
    const panel = panelSessions(), sel = selKey();
    // OMP's history row of each panel session's file: the same session, continued maybe in a terminal since.
    const ids = new Set(panel.map(s => s.id)), nativeOf = new Map();
    for (const n of S.native) if (n.managedId && ids.has(n.managedId)) nativeOf.set(n.managedId, n);
    const forkTip = n => n?.parent ? 'Forked from ' + (n.parentTitle || base(n.parent)) : '';
    const out = panel.map(s => {
      const p = projectOf(s), n = nativeOf.get(s.id);
      const cwd = p?.path || s.cwd, working = isWorking(s), live = cliLiveOfSession(s);
      // The file's title is the session's (OMP's, or one set in a terminal) unless it was renamed here; a file written after
      // the panel last saw it (a terminal turn) moves the session's time and place. A working session's own state leads.
      const title = n?.named && !s.renamed ? n.title : s.title;
      const fresher = !!n && !working && n.updatedAt > s.updatedAt;
      const at = activeAt(s), updatedAt = fresher ? n.updatedAt : s.updatedAt;
      const model = (fresher && n.model) || sessionModel(s), thinking = fresher && n.model ? n.thinking : s.thinking;
      const task = s._task || (s._bash ? 'Running a shell command' : s._live ? 'Live voice · ' + s._live.phase : '');
      return { engine: s.engine === 'claude' ? 'claude' : s.engine === 'agy' ? 'agy' : s.engine === 'codex' ? 'codex' : 'omp', key: 's:' + s.id, id: s.id, title, folder: p?.name || folderName(s.cwd), cwd, color: p?.color || pathColor(cwd), hiddenWs: !!p?.hidden, unseen: ('s:' + s.id !== sel && (attn.unseen.get(s.id) || attn.cli.get(liveKeyOfSession(s)))) || '', status: s.status, working: working || live?.status === 'busy', live, task, needsReview: !!s.uiRequests?.length, updatedAt, at: fresher && n.updatedAt > at ? n.updatedAt : at, panel: true, model, thinking, workStartedAt: s.workStartedAt, workFinishedAt: s.workFinishedAt, overlap: (s._overlaps || []).map(o => o.title), isolated: !!s.isolated, isolation: s.isolated ? s.isolation || 'worktree' : '', copying: !!s.copying, wtPath: s.cwd, branch: s.branch, fork: forkTip(n), text: (title + ' ' + cwd + ' ' + (p?.name || '') + ' ' + (s.prompt || '') + ' ' + (n?.preview || '') + ' ' + model).toLowerCase() };
    });
    // A history row run in a panel session's worktree (~/.omp-web/worktrees/<id>) belongs to that session's project.
    const wtProject = new Map(); for (const s of S.store?.sessions || []) { const p = s.cwd && projectOf(s); if (p && !wtProject.has(norm(s.cwd))) wtProject.set(norm(s.cwd), p); }
    for (const n of S.native) {
      if (nativeOf.get(n.managedId) === n) continue;
      const p = projectAt(n.cwd) || wtProject.get(norm(n.cwd));
      out.push({ engine: n.engine === 'claude' ? 'claude' : n.engine === 'agy' ? 'agy' : n.engine === 'codex' ? 'codex' : 'omp', messages: n.messages, key: 'f:' + n.file, file: n.file, title: n.title, folder: p?.name || folderName(n.cwd), cwd: p?.path || n.cwd, color: p?.color || pathColor(n.cwd), hiddenWs: !!p?.hidden, ...cliRow(n, sel), status: 'history', updatedAt: n.updatedAt, at: n.updatedAt, preview: n.preview, model: n.model || '', thinking: n.thinking, fork: forkTip(n), text: (n.title + ' ' + n.cwd + ' ' + (p?.name || '') + ' ' + n.preview + ' ' + (n.model || '')).toLowerCase() });
    }
    const arch = archivedKeys(), pins = pinnedKeys();
    for (const it of out) { it.archived = arch.has(it.key); it.pinned = pins.has(it.key); }
    // Newest interaction first, whatever the status; a terminal turn (a history row's newer file) counts as one. Keys
    // computed once per item: the comparator runs ~10 times per item and built two Dates each time.
    return out.map(it => ({ it, t: new Date(it.at).getTime() || 0 })).sort((a, b) => b.t - a.t).map(x => x.it);
  }
  const reviewish = it => it.needsReview || it.status === 'review' || it.status === 'error';
  // Waits for you: a question, a failure, finished work to review, or news since you last looked. Archived sessions and
  // hidden workspaces count only while a question is open, as in the sidebar.
  const needsYou = it => (reviewish(it) || !!it.unseen) && (!(it.archived || it.hiddenWs) || it.needsReview);
  // A question holds up work that is under way, a failure needs a decision, finished work can wait: in that order. Stable.
  const urgency = it => it.needsReview ? 0 : it.status === 'error' ? 1 : it.status === 'review' ? 2 : 3;
  const byUrgency = arr => arr.sort((a, b) => urgency(a) - urgency(b));
  function current() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch { /* malformed %-escape: route on the raw hash */ }
    if (h.startsWith('/s/')) return { kind: 'session', id: h.slice(3) };
    if (h.startsWith('/f/')) return { kind: 'native', file: h.slice(3) };
    if (h.startsWith('/sub/')) return { kind: 'sub', file: h.slice(5) };
    if (h.startsWith('/changes/')) return { kind: 'changes', parent: h.slice(9) };
    // /settings follows the sidebar's engine filter; /settings/omp and /settings/claude pick one.
    if (h === '/settings' || h === '/settings/omp' || h === '/settings/claude' || h === '/settings/agy' || h === '/settings/codex') return { kind: 'settings', engine: h.slice(10) };
    if (h === '/tools') return { kind: 'tools' };
    if (h === '/spend') return { kind: 'spend' };
    if (h === '/screen') return { kind: 'screen' };
    return { kind: 'home' };
  }
  const selKey = () => { const c = current(); return c.kind === 'session' ? 's:' + c.id : c.kind === 'native' ? 'f:' + c.file : ''; };
  const itemHash = key => key.startsWith('s:') ? '#/s/' + key.slice(2) : '#/f/' + encodeURIComponent(key.slice(2));
  const openItem = key => { location.hash = itemHash(key); };
  // Plain window.open (no noopener) so the new tab inherits sessionStorage, which holds the token.
  const openItemTab = key => window.open(location.pathname + location.search + itemHash(key), '_blank');
  const closeCtx = () => $('#ctxMenu')?.remove();

  function workTime(s) {
    const start = new Date(s.workStartedAt).getTime(), end = s.workFinishedAt ? new Date(s.workFinishedAt).getTime() : Date.now();
    if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
    const ms = Math.max(0, Math.floor((end - start) / 1000) * 1000);
    const title = `Started ${new Date(start).toLocaleString()}${s.workFinishedAt ? `; finished ${new Date(end).toLocaleString()}` : ''}`;
    return `<span class="work-time"${s.workFinishedAt ? ' data-done' : ''} title="${esc(title)}">${s.workFinishedAt ? 'Last run' : 'Running'} ${ms ? fmtMs(ms) : '0s'}</span>`;
  }

  // ---------- sidebar ----------
  // Sidebar layout (project-group order, collapsed groups) lives in workspace.json (store.ui), so every device shares it.
  // A change shows at once from S.uiLocal until the companion's state carries it. Until a companion has saved one, this
  // browser's earlier copy (omp-group-order / omp-collapsed) applies, and the first dashboard to load uploads it.
  const UI_LS = { groupOrder: 'omp-group-order', collapsed: 'omp-collapsed' };
  const lsList = k => { try { const a = JSON.parse(localStorage.getItem(UI_LS[k]) || '[]'); return Array.isArray(a) ? a.filter(x => typeof x === 'string') : []; } catch { return []; } };
  S.uiLocal = {};
  const uiGet = k => { const l = S.uiLocal[k]; if (l) return l.v; const v = S.store?.ui?.[k]; return Array.isArray(v) ? v : lsList(k); };
  // `body`: what the companion is sent, by default the whole list. Its reply, the list as saved (with other devices'
  // changes too), is shown from then on unless a newer change here is on its way; a state asked for after the reply
  // (`after`, a stateSeq) has the change, so syncUi then lets the store's list show.
  function uiSet(k, v, body = { [k]: v }) {
    const l = S.uiLocal[k] = { v, at: Date.now() };
    api('/ui', body).then(ui => {
      if (S.uiLocal[k] !== l) return;
      l.after = stateSeq;
      if (Array.isArray(ui?.[k]) && JSON.stringify(ui[k]) !== JSON.stringify(v)) { l.v = ui[k]; renderList(); }
    }, e => toast(e.message, 'err'));
  }
  // After each state: drop local overrides the companion now reflects (or that are stale), and migrate this browser's layout once.
  function syncUi() {
    const ui = S.store?.ui;
    if (!ui) return;
    for (const k of Object.keys(S.uiLocal)) { const l = S.uiLocal[k]; if (JSON.stringify(ui[k]) === JSON.stringify(l.v) || stateShown > l.after || Date.now() - l.at > 15000) delete S.uiLocal[k]; }
    for (const k of Object.keys(UI_LS)) if (ui[k] === null && !S.uiLocal[k]) uiSet(k, lsList(k));
  }
  // One workspace order per engine filter (All engines / OMP / Claude Code): ⇅ Recent or a dragged header in one tab
  // leaves the others' order alone. All engines keeps `groupOrder`, the order saved before orders were per engine; an
  // engine's own order starts as a copy of it until that engine's is first saved.
  const ORDER_KEY = { all: 'groupOrder', omp: 'groupOrderOmp', claude: 'groupOrderClaude', agy: 'groupOrderAgy', codex: 'groupOrderCodex' };
  const orderKey = () => ORDER_KEY[S.engineFilter] || 'groupOrder';
  const orderGet = () => { const k = orderKey(); return k === 'groupOrder' || S.uiLocal[k] || Array.isArray(S.store?.ui?.[k]) ? uiGet(k) : uiGet('groupOrder'); };
  // Rank (normalized key -> index) for `keys`; keys not saved yet go on top, in the order given, and are saved. Once OMP's
  // history has loaded, folders with no session left anywhere (`present`) leave the saved order.
  function groupOrder(keys, present) {
    const saved = orderGet(), kept = S.nativeReady ? saved.filter(k => present.has(norm(k))) : saved;
    const known = new Set(kept.map(norm)), fresh = [];
    for (const k of keys) if (!known.has(norm(k))) { known.add(norm(k)); fresh.push(k); }
    const order = [...fresh, ...kept], rank = new Map();
    if (fresh.length || kept.length !== saved.length) uiSet(orderKey(), order);
    order.forEach(k => rank.has(norm(k)) || rank.set(norm(k), rank.size));
    return rank;
  }
  // Move group `key` in front of group `beforeKey` (null: to the end), in the shown engine's order.
  function moveGroup(key, beforeKey) {
    const order = orderGet().filter(k => norm(k) !== norm(key));
    const i = beforeKey == null ? -1 : order.findIndex(k => norm(k) === norm(beforeKey));
    order.splice(i < 0 ? order.length : i, 0, key);
    uiSet(orderKey(), order);
    renderList();
  }
  // Group by Project › ⇅ Recent: the shown engine's workspace order becomes last-used first, by the newest session each
  // header shows (the time its row shows: its last interaction, as the rows are sorted), so rows outside the sidebar's filters (history, archived, another
  // engine) do not move a header. Saved like a dragged order, so headers still stay put while sessions update until it is
  // pressed again.
  function sortGroupsByRecent() {
    const last = new Map();
    for (const it of sidebarItems(items())) { const k = norm(it.cwd), t = Date.parse(it.at) || 0; if (!last.has(k) || t > last.get(k).t) last.set(k, { t, cwd: it.cwd }); }
    const recent = [...last.values()].sort((a, b) => b.t - a.t).map(x => x.cwd), seen = new Set(recent.map(norm));
    uiSet(orderKey(), [...recent, ...orderGet().filter(k => !seen.has(norm(k)))]);
    renderList();
    toast('Workspaces ordered by last used');
  }
  // Sent as this one change (collapse / expand), not the whole list: the companion applies it to the list as saved, so a
  // header click on another device that this dashboard has not seen yet survives, and theirs can't undo this one.
  function toggleCollapsed(key) {
    const c = new Set(uiGet('collapsed')), shut = !c.has(key);
    shut ? c.add(key) : c.delete(key);
    uiSet('collapsed', [...c], { [shut ? 'collapse' : 'expand']: [key] });
    renderList();
  }
  // Focus: the sidebar shows one workspace (normalized folder), until cleared. Saved in this browser.
  try { S.focus = localStorage.getItem('omp-focus') || ''; } catch { S.focus = ''; }
  function setFocus(cwd) {
    S.focus = cwd ? norm(cwd) : '';
    try { localStorage.setItem('omp-focus', S.focus); } catch {}
    renderList();
  }
  function setGroupBy(v) {
    S.groupBy = v === 'project' ? 'project' : 'time';
    try { localStorage.setItem('omp-group-by', S.groupBy); } catch {}
    renderList();
  }
  function setFilter(f) {
    S.filter = ['active', 'panel', 'archived'].includes(f) ? f : 'all';
    try { localStorage.setItem('omp-filter', S.filter); } catch {}
    renderList();
  }
  function setEngineFilter(v) {
    S.engineFilter = v;
    try { localStorage.setItem('omp-engine-filter', S.engineFilter); } catch {}
    syncEngineFilter(); renderList();
    if (current().kind === 'settings' && !current().engine && settingsEngine() !== S.set.engine) { S.view = ''; route(); }
  }
  // Density: compact (the default) or comfortable rows, bars and settings rows. boot.js applies the saved one before paint.
  const density = () => document.documentElement?.dataset?.density === 'comfortable' ? 'comfortable' : 'compact';
  function setDensity(d, save = true) {
    d = d === 'comfortable' ? 'comfortable' : 'compact';
    const root = document.documentElement;
    if (root?.dataset) root.dataset.density = d;
    if (save) try { localStorage.setItem('omp-density', d); } catch {}
    document.querySelectorAll('button[data-density]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.density === d)); b.classList.toggle('on', b.dataset.density === d); });
    if (save && current().kind === 'settings') renderSettings();
    return d;
  }
  function setSpellcheck(on) {
    S.spellcheck = !!on;
    try { localStorage.setItem('omp-spellcheck', S.spellcheck ? '1' : '0'); } catch {}
    document.querySelectorAll('textarea[data-prompt]').forEach(t => { t.spellcheck = S.spellcheck; });
    if (current().kind === 'settings') renderSettings();
  }
  // Desktop: the sidebar folds away and comes back with ☰, its ⟨ button or the palette. Remembered on this device.
  const sideCollapsed = () => !!document.documentElement?.classList?.contains('side-collapsed');
  function setSideCollapsed(on) {
    document.documentElement?.classList?.toggle('side-collapsed', on);
    try { localStorage.setItem('omp-side-collapsed', on ? '1' : '0'); } catch {}
    document.querySelectorAll('[data-act="nav"]').forEach(b => b.setAttribute('aria-expanded', String(!on)));
    if (on) main()?.querySelector('[data-act="nav"]')?.focus(); else $('#search')?.focus();
  }
  // A long left swipe removes a session from the panel; the companion hears of it only once the toast's Undo has had its
  // time (a page closed meanwhile drops the removal, as Undo would). key → { timer, note }.
  const pendingHide = new Map();
  let swipeEnd = 0;
  function hideLater(key) {
    const id = key.slice(2), s = S.store?.sessions.find(x => x.id === id);
    if (!s) return;
    if (s.status === 'running' || s.status === 'queued') { toast('Stop the session before removing it from the panel.', 'err'); return; }
    const undo = () => { const p = pendingHide.get(key); if (!p) return; clearTimeout(p.timer); pendingHide.delete(key); renderList(); };
    const note = toast(`Removed “${s.title}” from the panel`, '', { label: 'Undo', run: undo });
    const timer = setTimeout(async () => {
      if (!pendingHide.has(key)) return;
      pendingHide.delete(key); note?.remove();
      try { await api(`/sessions/${id}/command?lean=1`, { type: 'hide' }); await refresh(); refreshNative(); if (current().kind === 'session' && current().id === id) location.hash = '#/new'; }
      catch (e) { renderList(); toast(e.message, 'err'); }
    }, 6000);
    pendingHide.set(key, { timer, note });
    renderList();
  }
  const SKEL_LIST = `<div class="skel-list" role="status" aria-label="Loading sessions">${'<div class="skel-row" aria-hidden="true"><span class="skel dot"></span><span class="skel t"></span><span class="skel a"></span><span class="skel m"></span></div>'.repeat(9)}</div>`;
  const SKEL_SET = (rows = 6) => `<div class="skel-set" aria-hidden="true"><span class="skel h"></span>${'<div class="skel-set-row"><div><span class="skel n"></span><span class="skel d"></span></div><span class="skel c"></span></div>'.repeat(rows)}</div>`;
  const loadingThread = label => `<div class="working" role="status"><span class="spinner"></span> ${esc(label)}</div><div class="skel-thread" aria-hidden="true"><span class="skel u"></span><span class="skel l"></span><span class="skel l2"></span><span class="skel l3"></span><span class="skel u"></span><span class="skel l"></span><span class="skel l2"></span></div>`;

  const CHEV = '<svg class="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 2l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // A project header's live counts: working, waiting for you, new since you looked.
  function groupStats(arr) {
    const w = arr.filter(it => it.working && !it.needsReview).length, r = arr.filter(reviewish).length, u = arr.filter(it => it.unseen).length, t = arr.filter(it => it.live?.status === 'busy').length;
    return (t ? `<span class="gs cli" title="${plural(t, '1 terminal session working', 'terminal sessions working')}">⌨ ${t}</span>` : '') + (w ? `<span class="gs working" title="${w} working">${w}</span>` : '') + (r ? `<span class="gs review" title="${r} waiting for you">${r}</span>` : '') + (u ? `<span class="gs unseen" title="${u} new since you looked">${u}</span>` : '');
  }
  function groupHead(g, shut) {
    const proj = g.kind === 'project', branch = g.project?.branch && g.project.branch !== 'workspace' ? g.project.branch : '';
    const tip = proj ? g.cwd + (branch ? '\n⎇ ' + branch : '') : '';
    const focused = proj && S.focus === norm(g.cwd);
    return `<div class="group-head${proj ? ' project' : ''}${g.kind === 'attention' ? ' attention' : ''}"${proj ? ` draggable="true" style="--pc:${esc(g.color)}"` : ''}><button type="button" class="group-label" data-group="${esc(g.key)}" aria-expanded="${!shut}"${tip ? ` title="${esc(tip)}"` : ''}>${CHEV}${proj ? '<span class="swatch" aria-hidden="true"></span>' : ''}<span class="group-name">${esc(g.label)}</span>${proj ? groupStats(g.arr) : ''}<span class="gcount">${g.arr.length}</span></button>${proj && g.cwd ? `<span class="group-acts"><button type="button" class="btn sm ghost group-act${focused ? ' on' : ''}" data-focus="${esc(focused ? '' : g.cwd)}" aria-pressed="${focused}" title="${focused ? 'Show all workspaces' : 'Show only this workspace'}" aria-label="${focused ? 'Show all workspaces' : 'Show only ' + esc(g.label)}">${ICON_FOCUS}</button><button type="button" class="btn sm ghost group-act group-new" data-new-session="${esc(g.cwd)}" title="New session in ${esc(g.cwd)}" aria-label="New session in ${esc(g.label)}">${ICON_PLUS}</button><button type="button" class="btn sm ghost group-act" data-wsmenu="${esc(g.cwd)}" aria-haspopup="menu" title="Workspace options" aria-label="Workspace options: ${esc(g.label)}">${ICON_MORE}</button></span>` : ''}</div>`;
  }
  // One session row. The meta line leads with what the session is doing; the folder only where the group doesn't say it.
  function rowHtml(it, sel, prefix, showFolder) {
    const status = it.status === 'history' || it.live ? '' : it.needsReview ? 'Waiting for answer' : it.task || STATUS[it.status] || it.status;
    const meta = [
      it.live ? liveBadge(it.live) : it.takenOver ? '<span class="cli-taken" title="Taken over from the terminal into the panel">Taken over</span>' : '',
      status ? `<span class="st">${esc(status)}</span>` : '',
      showFolder ? `<span class="pf" style="--pc:${esc(it.color)}">${esc(it.folder)}</span>` : '',
      it.isolated ? it.isolation === 'copy' ? `<span class="wt copy" title="${esc('Folder copy at ' + it.wtPath + (it.branch ? ', changes tracked on ' + it.branch : ''))}" aria-label="Folder copy">⧉ copy</span>` : `<span class="wt" title="${esc('Isolated git worktree' + (it.branch ? ' on branch ' + it.branch : ''))}">⎇ worktree</span>` : '',
      it.fork ? `<span class="fork" title="${esc(it.fork)}">fork</span>` : '',
      it.overlap?.length ? `<span class="overlap" title="${esc('Edits the same files as ' + it.overlap.join(', '))}">⚠ overlap</span>` : '',
      it.engine === 'claude' ? '<span class="eng" title="Claude Code session">Claude Code</span>' : it.engine === 'agy' ? '<span class="eng" title="Antigravity CLI session">Antigravity CLI</span>' : it.engine === 'codex' ? '<span class="eng" title="Codex CLI session">Codex CLI</span>' : '',
      it.model ? `<span class="mdl">${esc(it.engine === 'claude' ? claudeModelLabel(it.model) : it.engine === 'agy' ? agyModelLabel(it.model) : it.engine === 'codex' ? codexModelLabel(it.model) : modelLabel(it.model, it.thinking))}</span>` : '',
      it.status === 'history' && it.messages ? `<span class="cnt">${esc(plural(it.messages, '1 message', 'messages'))}</span>` : '',
    ].filter(Boolean).join(' · ');
    return [prefix + ':' + it.key, `<div class="item-row">
      <button class="item ${it.status === 'history' ? 'history' : ''} ${it.key === sel ? 'sel' : ''}${it.unseen ? ' unseen' : ''}" data-key="${esc(it.key)}" title="${esc(it.title + '\n' + it.cwd + (it.live?.name ? '\nIn terminal: ' + it.live.name : ''))}"${it.key === sel ? ' aria-current="page"' : ''}>
        <span class="dot ${it.needsReview ? 'ask' : it.live?.status === 'busy' ? 'running' : it.status}"></span><span class="t">${esc(it.title)}${it.unseen ? '<span class="sr-only"> (new)</span>' : ''}</span><span class="ago">${esc(ago(it.at))}</span>
        <span class="row2"><span class="m">${meta}</span>${workTime(it)}</span>
      </button><span class="row-acts"><button type="button" class="pin${it.pinned ? ' on' : ''}" data-pin="${esc(it.key)}" data-unpin="${it.pinned ? '1' : ''}" title="${it.pinned ? 'Unpin' : 'Pin to top'}" aria-label="${it.pinned ? 'Unpin' : 'Pin to top'}: ${esc(it.title)}">${it.pinned ? ICON_UNPIN : ICON_PIN}</button>${it.status === 'running' || it.status === 'queued' ? '' : `<button type="button" class="arch" data-archive="${esc(it.key)}" data-restore="${it.archived ? '1' : ''}" title="${it.archived ? 'Restore to sidebar' : 'Archive'}" aria-label="${it.archived ? 'Restore to sidebar' : 'Archive'}: ${esc(it.title)}">${it.archived ? ICON_RESTORE : ICON_ARCHIVE}</button>${it.key.startsWith('s:') && it.copying ? `<button type="button" class="del" data-copycancel="${esc(it.key.slice(2))}" title="Cancel copying the folder (removes the session)" aria-label="Cancel copying the folder: ${esc(it.title)}">✕</button>` : ''}`}${it.key.startsWith('s:') && !it.copying ? `<button type="button" class="del" data-convdelete="${esc(it.key.slice(2))}" data-wt="${it.isolated && (it.isolation === 'copy' || it.branch?.startsWith('omp-web/')) ? it.isolation === 'copy' ? 'copy' : 'worktree' : ''}" title="Delete conversation" aria-label="Delete conversation: ${esc(it.title)}">${ICON_TRASH}</button>` : ''}<button type="button" class="row-more${it.pinned ? ' on' : ''}" data-rowmenu="${esc(it.key)}" aria-haspopup="menu" title="Session actions" aria-label="Session actions: ${esc(it.title)}${it.pinned ? ' (pinned)' : ''}">${it.pinned ? ICON_PIN : ICON_MORE}</button></span></div>`];
  }
  // The sessions the sidebar shows: search (`in:<text>` words limit it to workspaces whose name or folder contains <text>),
  // focus, the status / engine filters, and shelved (archived, hidden workspace) rows.
  const searchWords = () => S.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  function sidebarItems(every) {
    const words = searchWords(), isIn = w => w.length > 3 && w.startsWith('in:');
    const scope = words.filter(isIn).map(w => w.slice(3)), terms = words.filter(w => !isIn(w));
    let all = every.filter(it => !pendingHide.has(it.key) && terms.every(w => it.text.includes(w)) && (!scope.length || scope.some(s => it.folder.toLowerCase().includes(s) || norm(it.cwd).includes(norm(s)))) && (!S.focus || norm(it.cwd) === S.focus));
    if (S.filter === 'active') all = all.filter(it => it.needsReview || it.working || ['review', 'error'].includes(it.status));
    if (S.filter === 'panel') all = all.filter(it => it.panel);
    if (S.engineFilter === 'omp' || S.engineFilter === 'claude' || S.engineFilter === 'agy' || S.engineFilter === 'codex') all = all.filter(it => it.engine === S.engineFilter);
    // Hidden workspaces are shelved like archived sessions: under Archived, or while they work or wait for an answer.
    const shelved = it => it.archived || it.hiddenWs;
    return S.filter === 'archived' ? all.filter(shelved) : all.filter(it => !shelved(it) || it.needsReview || it.working);
  }

  function renderList() {
    const list = $('#list');
    if (S.groupDrag) return; // a header drag in progress: moving rows under the pointer would break it; dragend re-renders
    // A phone's closed drawer is off screen: once it holds a list, the list waits (listStale) until the drawer opens (setNav).
    if (phone() && !$('#app')?.classList?.contains('nav-open') && list.children?.length) { listStale = true; renderConn(); return; }
    listStale = false;
    if (!S.store) { setKeyed(list, S.token ? [['skel', SKEL_LIST]] : []); return; }
    const q = searchWords().join(' ');
    const every = items();
    const all = sidebarItems(every);
    const groups = [];
    const add = (label, arr) => arr.length && groups.push({ key: label, label, arr, kind: 'time' });
    // What waits for you comes first, whatever else it is. Pinned sessions get their own group after it and are left out of
    // the date groups; while one works or waits it shows only in "Working now" / "Needs your review", above the unpinned.
    const pinFirst = arr => arr.sort((a, b) => b.pinned - a.pinned); // stable: order otherwise kept
    const working = pinFirst(all.filter(it => !it.needsReview && it.working));
    const review = byUrgency(pinFirst(all.filter(it => !working.includes(it) && reviewish(it))));
    const pinned = all.filter(it => it.pinned && !working.includes(it) && !review.includes(it));
    const rest = all.filter(it => !it.pinned && !working.includes(it) && !review.includes(it));
    if (S.groupBy === 'project') {
      // Above the projects: everything that waits for you, from every workspace, so grouping by project loses nothing.
      const needs = S.filter === 'archived' ? [] : byUrgency(all.filter(needsYou));
      if (needs.length) groups.push({ key: '@attention', label: 'Needs you', arr: needs, kind: 'attention' });
      const by = new Map();
      for (const it of all) { const k = norm(it.cwd); (by.get(k) || by.set(k, []).get(k)).push(it); }
      for (const arr of by.values()) groups.push({ key: arr[0].cwd, label: arr[0].folder, arr: arr.sort((a, b) => b.pinned - a.pinned), cwd: arr[0].cwd, color: arr[0].color, project: projectAt(arr[0].cwd), kind: 'project' }); // stable: pinned first, order otherwise kept
      // Two folders of one name (…\coding\TrafficApp, …\Web & Apps\TrafficApp) say which is which with their parent's.
      const named = new Map(); for (const g of groups) if (g.kind === 'project') named.set(g.label, (named.get(g.label) || 0) + 1);
      for (const g of groups) if (g.kind === 'project' && named.get(g.label) > 1) { const parent = String(g.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0]; if (parent) g.label += ' · ' + parent; }
      // Folder order is the user's (dragged headers, store.ui.groupOrder), never activity: a header must not jump when a
      // session in it updates. Folders seen for the first time go on top once, then keep their place like the others.
      const rank = groupOrder(groups.filter(g => g.kind === 'project').map(g => g.cwd), new Set(every.map(it => norm(it.cwd))));
      const pos = g => g.kind === 'attention' ? -1 : rank.get(norm(g.cwd));
      groups.sort((a, b) => pos(a) - pos(b));
    } else {
      add('Needs your review', review);
      add('Pinned', pinned);
      add('Working now', working);
      const day = 86400000, startToday = new Date().setHours(0, 0, 0, 0);
      add('Today', rest.filter(it => new Date(it.at) >= startToday));
      add('Yesterday', rest.filter(it => { const t = new Date(it.at); return t < startToday && t >= startToday - day; }));
      add('Previous 7 days', rest.filter(it => { const t = new Date(it.at); return t < startToday - day && t >= startToday - 7 * day; }));
      add('Older', rest.filter(it => new Date(it.at) < startToday - 7 * day));
    }
    const sel = selKey(), collapsed = new Set(uiGet('collapsed'));
    // Rows of "Needs you" repeat a project's rows, so they get their own keys (a:) next to the project's (r:).
    const parts = groups.flatMap(g => { const shut = !q && collapsed.has(g.key); return [['g:' + g.key, groupHead(g, shut)], ...(shut ? [] : g.arr).map(it => rowHtml(it, sel, g.kind === 'attention' ? 'a' : 'r', g.kind !== 'project'))]; });
    if (!parts.length) parts.push(['empty', `<div class="empty-list">${q ? 'No sessions match your search.' : S.focus ? 'No sessions in this workspace.' : S.filter === 'archived' ? 'No archived sessions.' : S.engineFilter === 'claude' ? 'No Claude Code sessions yet. Pick Claude Code on New session, or run claude in a terminal.' : S.engineFilter === 'agy' ? 'No Antigravity CLI sessions yet. Pick Antigravity CLI on New session, or run agy in a terminal.' : S.engineFilter === 'codex' ? 'No Codex CLI sessions yet. Pick Codex CLI on New session, or run codex in a terminal.' : 'No sessions yet. Start one with “New session”.'}</div>`]);
    setKeyed(list, parts); // only rows whose markup changed are rebuilt: hover, focus, scroll and running animations survive polls
    document.querySelectorAll('#filters [data-filter]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.filter === S.filter)); b.classList.toggle('on', b.dataset.filter === S.filter); });
    syncEngineFilter();
    document.querySelectorAll('[data-groupby]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.groupby === S.groupBy)); b.classList.toggle('on', b.dataset.groupby === S.groupBy); });
    const sr = $('#sortRecent'); if (sr) sr.hidden = S.groupBy !== 'project';
    syncViewSummary();
    const fc = $('#focusChip');
    if (fc) {
      const f = S.focus && every.find(it => norm(it.cwd) === S.focus), p = S.focus && !f && S.store.projects.find(x => norm(x.path) === S.focus);
      fc.hidden = !S.focus;
      setIfChanged(fc, S.focus ? `<span class="swatch" style="--pc:${esc(f?.color || p?.color || pathColor(S.focus))}" aria-hidden="true"></span><span class="fc-name" title="${esc(f?.cwd || p?.path || '')}">${esc(f?.folder || p?.name || base(S.focus))}</span><button type="button" class="btn-reset fc-x" data-focus="" aria-label="Show all workspaces" title="Show all workspaces">✕</button>` : '');
    }
    renderConn();
  }
  // The sidebar's view button says what differs from the defaults (all engines, grouped by status), so a filtered list
  // never reads as "everything".
  function syncViewSummary() {
    const btn = $('#viewBtn'), out = $('#viewSummary');
    if (!btn || !out) return;
    const eng = { omp: 'OMP', claude: 'Claude Code', agy: 'Antigravity CLI', codex: 'Codex CLI' }[S.engineFilter], custom = !!eng || S.groupBy === 'project';
    out.textContent = `${eng || 'All engines'}, by ${S.groupBy === 'project' ? 'project' : 'status'}`;
    btn.classList.toggle('on', custom); // off: the button shows its icon alone, beside the filters (app.css)
    btn.setAttribute('aria-label', 'View options: ' + out.textContent);
  }
  let listStale = false;
  function renderConn() {
    const progress = $('#migration'), m = S.store?.migration;
    if (progress) {
      progress.hidden = !m || (m.done >= m.total && !m.damaged);
      if (!progress.hidden) progress.textContent = (m.done < m.total ? `Importing conversations · ${m.done}/${m.total}` : 'Import complete') + (m.damaged ? ` · ${m.damaged} damaged` : '');
    }
    $('#conn').className = 'conn ' + (S.online ? 'on' : S.online === false ? 'off' : '');
    $('#conn').title = S.online ? 'Connected to the local companion' : 'Companion not reachable';
    $('#conn').setAttribute('aria-label', $('#conn').title);
    renderNavBadge();
  }
  // The mobile Sessions tab counts what the sidebar's "Needs you" holds: open questions, failures and finished work to
  // review, news since you looked. Counted from the store, not items(): it runs on every poll while the drawer is shut.
  function renderNavBadge() {
    const b = $('#tabBadge');
    if (!b || !phone() || !S.store) { if (b) b.hidden = true; return; }
    const arch = archivedKeys();
    let need = attn.cli.size;
    for (const s of S.store.sessions) if (!s.hidden && (s.uiRequests?.length || ((s.status === 'review' || s.status === 'error' || attn.unseen.has(s.id)) && !arch.has('s:' + s.id)))) need++;
    const text = need > 99 ? '99+' : need ? String(need) : '';
    if (b.textContent !== text) b.textContent = text;
    b.hidden = !need;
    b.closest('.tab')?.setAttribute('aria-label', need ? `Sessions, ${need} waiting for you` : 'Sessions');
  }
  // Which page the tab bar and the sidebar footer mark as current, and html[data-view] for view-specific layout.
  function syncNav(kind) {
    const root = document.documentElement;
    if (root?.dataset && root.dataset.view !== kind) root.dataset.view = kind;
    document.querySelectorAll('[data-page]').forEach(a => { if (a.dataset.page === kind) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  }
  const ICON_FOCUS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>';
  const ICON_PLUS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  const ICON_MORE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';

  const ICON_ARCHIVE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/></svg>';
  const ICON_RESTORE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
  const ICON_PIN = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v7"/></svg>';
  const ICON_UNPIN = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v7"/><path d="M3 3l18 18"/></svg>';
  const ICON_TRASH = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12"/><path d="M9 7V4h6v3"/></svg>';
  // Archived and pinned exclude each other (the server clears one when the other is set). Undo restores the
  // previous mark: re-setting the other one when it was on, otherwise reverting this one.
  const MARKS = { archived: { path: '/archive', other: 'pinned', msg: on => on ? 'Session archived' : 'Session restored' }, pinned: { path: '/pin', other: 'archived', msg: on => on ? 'Session pinned' : 'Session unpinned' } };
  async function setMark(field, key, on, undoable) {
    const { path, other, msg } = MARKS[field];
    const prev = { archived: S.store.archived || [], pinned: S.store.pinned || [] };
    S.store[field] = on ? [...new Set([...prev[field], key])] : prev[field].filter(k => k !== key);
    if (on) S.store[other] = prev[other].filter(k => k !== key);
    renderList(); if (current().kind === 'home') renderHome();
    try {
      const r = await api(path, { key, [field]: on });
      S.store.archived = r.archived; S.store.pinned = r.pinned;
      renderList();
      if (undoable) toast(msg(on), '', { label: 'Undo', run: () => on && prev[other].includes(key) ? setMark(other, key, true, false) : setMark(field, key, !on, false) });
    } catch (e) { Object.assign(S.store, prev); renderList(); toast(e.message, 'err'); }
  }
  const setArchived = (key, archived, undoable = true) => setMark('archived', key, archived, undoable);
  const setPinned = (key, pinned, undoable = true) => setMark('pinned', key, pinned, undoable);

  // ---------- views ----------
  const main = () => $('#main');
  function route() {
    setNav(false);
    if (!S.token) return renderConnect();
    const c = current();
    syncNav(c.kind);
    const view = c.kind + ':' + (c.id || c.file || c.parent || c.engine || '');
    if (view !== S.view) {
      const prev = S.view;
      keepPlace(prev);
      S.view = view; S.lastSig = ''; S.sideCounts = null; S.slash = null; keepSpaceAccept();
      if (prev === 'screen:') leaveScreen();
      // Per-file caches only matter for recently viewed sessions; keep them bounded. The viewed preview moves to the newest end
      // first so the trim can't evict it, and a cached failure is dropped so it is fetched again.
      const pf = c.kind === 'native' ? c.file : c.kind === 'changes' && c.parent.startsWith('f:') ? c.parent.slice(2) : '';
      const pv = pf && S.previews.get(pf);
      if (pv) { S.previews.delete(pf); if (!pv.error) S.previews.set(pf, pv); }
      trim(S.previews, 20); trim(S.subs, 30); trim(S.bg, 30); trim(S.advTx, 60); trim(groupOpen, 2000); trim(rowOpen, 2000);
      build(c); void pullDraft(); checkAttention();
      // /state carries messages only for the viewed session: fetch the new one now instead of on the next poll.
      if (S.store && (stream?.active || (stateSession() && !S.store.sessions.find(x => x.id === stateSession())?.messages))) refresh();
    }
    if (!S.models && !S.modelsLoading) { S.modelsLoading = true; ensureModels().then(() => { S.lastSig = ''; renderList(); update(); if (current().kind === 'home') renderHome(); }).catch(() => {}).finally(() => { S.modelsLoading = false; }); }
    update();
    renderList();
  }
  function build(c) {
    if (c.kind === 'home') return buildHome();
    if (c.kind === 'settings') return buildSettings();
    if (c.kind === 'tools') return buildTools();
    if (c.kind === 'spend') return buildSpend();
    if (c.kind === 'screen') return buildScreen();
    main().innerHTML = `
      <div class="chat-head${c.kind === 'session' ? ' session-head' : ''}">
        <div class="topbar" id="topbar"></div>
        <div class="chat-plan" id="chatPlan" hidden></div>
        <button type="button" class="jump-latest" id="jumpLatest" data-act="jumpLatest" aria-label="Jump to the latest output" hidden><span aria-hidden="true">↓</span> <span id="jumpLatestLabel">Latest</span></button>
      </div>
      <div class="body"><div class="scroller" id="scroller"><div class="thread" id="thread"></div></div><nav class="prompt-rail" id="promptRail" aria-label="Your prompts (Alt+↑/↓)"></nav><aside class="tasks" id="tasks" hidden></aside></div>
      <div class="composer-wrap">
        <section class="btw" id="btw" aria-label="Side question" hidden><div class="btw-head" id="btwHead"></div><div class="btw-body" id="btwBody" aria-live="polite"></div><div id="btwForm"></div></section>
        <div class="extras" id="extras" hidden></div>
        <div class="sr-only" id="alertLive" aria-live="polite"></div>
        <div class="questions" id="questions" aria-live="polite" hidden></div>
        <div class="queued-messages" id="queued" hidden></div>
        <div class="status-line" id="statusLine"></div>
        <div class="cli-bar" id="cliBar" hidden></div>
        <div class="slash" id="slash" role="listbox" aria-label="Slash commands" hidden></div>
        <div class="composer">
          <div class="ghost" id="ghost" aria-hidden="true" hidden></div>
          <textarea id="input" rows="1" enterkeyhint="enter" aria-label="Message OMP" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-autocomplete="list" aria-controls="slash"${spell()}></textarea>
          <input id="imageInput" type="file" multiple hidden>
          <div class="attach-preview" id="imagePreview" hidden></div>
          <div class="composer-bar">
            <button type="button" class="btn sm ghost composer-toggle" data-act="composerToggle" aria-expanded="true" aria-controls="composerTools" aria-label="Hide composer options" title="Hide composer options"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/></svg></button>
            <span class="bar-tools" id="composerTools"><span id="modelSlot"></span><button class="btn sm ghost attach-btn" data-act="attach" type="button" aria-label="Attach images, PDFs, videos or other files" title="Attach images, PDFs, videos or other files">＋ Attach</button><span id="enhanceSlot"></span><span id="commitSlot"></span></span>
            <button type="button" class="btn ghost dismiss-keyboard" data-act="dismissKeyboard" aria-label="Dismiss keyboard" title="Dismiss keyboard"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="2" y="3" width="20" height="12" rx="2"/><path d="M6 7h.1M10 7h.1M14 7h.1M18 7h.1M8 11h8M9 19l3 2 3-2"/></svg></button>
            <span class="bar-end"><span class="hint" id="hint"></span><span id="buttons"></span></span></div>
        </div>
      </div>`;
    const input = $('#input');
    // Mobile scrolls the chips sideways; browsers skip focus-scrolling for half-visible chips, so scroll them fully in.
    $('.bar-tools')?.addEventListener('focusin', e => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    input.value = drafts.get(S.view) || '';
    fitComposer(input);
    railObserver.disconnect(); railObserver.observe($('#scroller')); railObserver.observe($('#thread'));
    stickObserver.disconnect(); stickObserver.observe($('#scroller'));
    S.reading = false; scrollStuck = true; fitStack();
    ghostObserver.disconnect(); ghostObserver.observe(input);
    if (c.kind === 'native') loadPreview(c.file);
    if (c.kind === 'sub') { $('.composer').hidden = true; const tools = $('#composerTools'); if (tools) tools.hidden = true; loadSub(c.file, true); return; }
    if (c.kind === 'changes') { $('.composer-wrap').hidden = true; $('#thread').classList.add('wide'); return; }
    loadBg(bgFile(), true);
    // Opening a chat on a phone is for reading; only a tap should summon the keyboard.
    if (!phone()) setTimeout(() => { if ($('#questions')?.hidden) input.focus(); }, 0);
  }
  // Composer drafts per view, text and attached images and PDFs, saved to the companion (debounced) so they survive reloads
  // and show up on other devices. draftSynced: view → { text, names, at } last agreed with the server, names being the
  // attachments' names (images, then PDFs). A remote change replaces the composer only while it still shows that draft;
  // an edit made here since then (text or attachments) is saved over the remote one instead.
  // draftSaving: view → its save under way; draftRetry: views whose last save failed (offline, companion error).
  const draftSynced = new Map(), draftTimers = new Map(), draftSaving = new Map(), draftRetry = new Set();
  const draftKey = view => /^(session|native):./.test(view) ? view : '';
  // A PDF still being read (attachPdf) is not part of the draft until it is ready.
  const viewImages = view => S.attachments.filter(a => a.view === view && !a.loading);
  const imageNames = list => [...list.filter(a => a.image), ...list.filter(a => a.pdf)].map(a => a.name).join('\n');
  function saveDraft(view) {
    if (!draftKey(view) || !S.token) return;
    clearTimeout(draftTimers.get(view));
    draftTimers.set(view, setTimeout(() => sendDraft(view), 700));
  }
  function sendDraft(view, opts) {
    draftTimers.delete(view);
    // One save per view at a time, so the companion stores them, and this page records them, in the order they were made.
    const saving = draftSaving.get(view);
    if (saving) return saving.then(() => sendDraft(view, opts));
    const text = Map.prototype.get.call(drafts, view) || '', list = viewImages(view), names = imageNames(list), known = draftSynced.get(view);
    const sameImages = (known?.names ?? '') === names;
    if ((known?.text ?? '') === text && sameImages) return;
    // Attachments go only when the set changed: a text edit leaves the companion's copies as they are.
    const images = sameImages ? {} : { images: list.filter(a => a.image).map(({ image, preview, name, tokens }) => ({ image, preview, name, tokens })), pdfs: list.filter(a => a.pdf).map(({ pdf, name, tokens }) => ({ pdf, name, tokens })) };
    const save = api('/draft', { key: view, text, ...images }, opts).then(r => {
      draftRetry.delete(view);
      const synced = [...(r.images || []), ...(r.pdfs || [])].join('\n');
      draftSynced.set(view, { text, names: synced, at: r.at });
      // The companion kept other images (another device changed them since the last pull): save this composer's over them.
      if (synced !== names) saveDraft(view);
    }, e => {
      // Unreachable or failing companion: saved again after the next poll that gets through (retryDrafts).
      // A refused draft (too large, session gone) would only be refused again.
      if (!e.status || e.status >= 500) draftRetry.add(view);
    }).finally(() => { if (draftSaving.get(view) === save) draftSaving.delete(view); });
    draftSaving.set(view, save);
    return save;
  }
  const retryDrafts = () => { for (const view of draftRetry) saveDraft(view); draftRetry.clear(); };
  // Sends drafts still waiting out their debounce now, e.g. before the page reloads or is hidden (opts: api's keepalive).
  const flushDrafts = opts => Promise.all([...draftTimers].map(([view, timer]) => { clearTimeout(timer); return sendDraft(view, opts); }));
  // This page holds the view's current draft: edited here and not saved yet, or agreeing with the companion's latest one.
  const draftKnown = view => {
    if (!draftKey(view) || draftTimers.has(view) || draftSaving.has(view)) return true;
    const at = S.store?.drafts?.[view] ?? null, known = draftSynced.get(view);
    return known ? known.at === at : !at;
  };
  async function pullDraft() {
    const view = S.view;
    // A running enhance is about to replace the draft: the composer stays as it is until it ends.
    if (!draftKey(view) || draftTimers.has(view) || draftSaving.has(view) || !S.store || S.enhance.has(view)) return;
    const at = S.store.drafts?.[view] ?? null, known = draftSynced.get(view);
    if (known ? known.at === at : !at) return;
    let remote = { text: '', at: null, images: [] };
    // Images this composer already holds come back by name only, without their data.
    const have = viewImages(view).map(a => '&have=' + encodeURIComponent(a.name)).join('');
    if (at) try { remote = await api('/draft?key=' + encodeURIComponent(view) + have); } catch { return; }
    // A save made or answered meanwhile is newer than this answer: the next poll compares against it.
    if (S.view !== view || draftTimers.has(view) || draftSaving.has(view) || draftSynced.get(view) !== known || S.enhance.has(view)) return;
    const list = viewImages(view), local = Map.prototype.get.call(drafts, view) || '', localNames = imageNames(list);
    const images = (remote.images || []).map(r => r.image ? { view, image: r.image, preview: r.preview, name: r.name, tokens: r.tokens } : list.find(a => a.image && a.name === r.name))
      .concat((remote.pdfs || []).map(r => r.pdf ? { view, pdf: r.pdf, name: r.name, tokens: r.tokens, pages: r.pages ?? null, bytes: r.bytes, title: r.title || '' } : list.find(a => a.pdf && a.name === r.name)));
    if (images.some(a => !a)) return; // an attachment sent by name is gone here: the next poll fetches the draft whole
    const remoteNames = imageNames(images);
    draftSynced.set(view, { text: remote.text, names: remoteNames, at: remote.at });
    if (local !== (known?.text ?? '') || localNames !== (known?.names ?? '')) { if (local !== remote.text || localNames !== remoteNames) saveDraft(view); return; }
    if (remote.text) Map.prototype.set.call(drafts, view, remote.text); else Map.prototype.delete.call(drafts, view);
    const input = $('#input');
    if (input && input.value !== remote.text) { input.value = remote.text; autosize(input); }
    if (localNames !== remoteNames) S.attachments = S.attachments.filter(a => a.view !== view || a.loading).concat(images);
    update(); renderAttachments();
  }
  class Drafts extends Map { set(k, v) { super.set(k, v); saveDraft(k); return this; } delete(k) { const had = super.delete(k); saveDraft(k); return had; } }
  const drafts = new Drafts();
  // Drafts not yet confirmed by the companion, kept in this tab's sessionStorage while the page is away (hidden, or a
  // reload over a dropped link): a discarded tab brings them back on load and saves them then. Images stay out (size).
  const DRAFT_BACKUP = 'omp-draft-backup';
  function backupDrafts() {
    const out = {};
    for (const view of new Set([...draftTimers.keys(), ...draftSaving.keys(), ...draftRetry])) { const t = Map.prototype.get.call(drafts, view); if (t) out[view] = t; }
    try { Object.keys(out).length ? sessionStorage.setItem(DRAFT_BACKUP, JSON.stringify(out)) : sessionStorage.removeItem(DRAFT_BACKUP); } catch {}
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(DRAFT_BACKUP) || '{}');
    sessionStorage.removeItem(DRAFT_BACKUP);
    if (kept && typeof kept === 'object') for (const [view, text] of Object.entries(kept)) if (draftKey(view) && typeof text === 'string' && text) drafts.set(view, text);
  } catch {}
  // The composer grows with its text up to 40% of the window. On touch screens the cap is a third of what is visible,
  // which shrinks while the on-screen keyboard is up, so a long paste never covers the conversation and the toolbar.
  const composerMax = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? (window.visualViewport?.height || window.innerHeight) / 3 : window.innerHeight * 0.4;
  // Phones (the drawer layouts' query): everything under the chat (side question, plugins, questions, queue, status, composer)
  // gets at most 35% of the visible height, or 50% of what the on-screen keyboard leaves; past that the stack scrolls with
  // the composer pinned at its bottom. The keyboard is up when the visible area is well short of the tallest seen at this width.
  const phoneMq = typeof matchMedia === 'function' ? matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 500px)') : null;
  const phone = () => !!phoneMq?.matches;
  // ---------- lean mode: phones, touch screens, data saver and slow links ----------
  // Fewer thread parts in the DOM at a time (windowParts), collapsed tool and thought bodies built only once opened
  // (activityRow), slower polls while hidden, and html.lean / html.low-data for app.css to drop costly paint effects.
  const coarseMq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
  const netInfo = typeof navigator === 'object' ? navigator.connection || null : null;
  const lowData = () => !!netInfo && (netInfo.saveData === true || /^(slow-2g|2g|3g)$/.test(netInfo.effectiveType || ''));
  const lean = () => phone() || !!coarseMq?.matches || lowData();
  function syncLean() { const r = document.documentElement?.classList; r?.toggle('lean', lean()); r?.toggle('low-data', lowData()); }
  syncLean();
  coarseMq?.addEventListener?.('change', () => { syncLean(); S.lastSig = ''; update(); });
  netInfo?.addEventListener?.('change', syncLean);
  let vvTall = 0, vvWidth = 0;
  function stackBudget() {
    const vv = window.visualViewport, h = vv?.height || window.innerHeight, w = vv?.width || innerWidth;
    if (w !== vvWidth) { vvWidth = w; vvTall = 0; }
    vvTall = Math.max(vvTall, h);
    // A question is what the user is here for: the chat yields to it.
    const asking = $('#questions')?.hidden === false;
    return Math.round(h * (asking ? 0.7 : h < vvTall * 0.8 ? 0.5 : 0.35));
  }
  const autosize = el => {
    el.style.height = 'auto';
    let cap = composerMax();
    // The phone composer's draft also stays inside the stack's budget, beside the toolbar under it.
    if (el.id === 'input' && phone()) { const box = el.closest?.('.composer'), chrome = (box?.offsetHeight || 0) - (el.offsetHeight || 0); if (chrome >= 0) cap = Math.max(44, Math.min(cap, stackBudget() - chrome - onComposer() - 8)); }
    el.style.height = Math.min(el.scrollHeight, cap) + 'px';
    if (el.id === 'input') fitStack();
  };
  // Typing is not the only thing that changes how tall a draft is: re-fit the composer when its width changes (sidebar,
  // side panels, rotation, shown again after being hidden) and when the window or the visible area (keyboard) changes the cap.
  const fitWidths = new WeakMap();
  const fitObserver = new ResizeObserver(entries => { for (const e of entries) { const w = Math.round(e.contentRect.width); if (fitWidths.get(e.target) !== w) { fitWidths.set(e.target, w); autosize(e.target); } } });
  const fitComposer = el => { autosize(el); fitObserver.disconnect(); fitObserver.observe(el); };
  // What sits on the phone composer and must stay in view with it: the status line, the queue tab, the first alert row,
  // the plugin box and strip (#extras' children). The rest of the alerts (#alertMore) take what the budget leaves.
  const outerH = el => {
    if (!el || el.hidden) return 0;
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    return (el.offsetHeight || 0) + (cs ? (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) : 0);
  };
  const onComposer = () => {
    const ex = $('#extras');
    let h = outerH($('#statusLine')) + outerH($('#queued'));
    if (ex && !ex.hidden) for (const c of ex.children || []) if (c.id !== 'alertMore') h += outerH(c);
    return h;
  };
  // The stack's budget is a share of the screen, but it never cuts into the composer and what sits on it: below that
  // floor the stack would scroll inside itself, pinned to the composer, and clip the alert rows at its top edge under
  // the chat. Over the budget the chat yields instead (.body keeps its minimum); the folded-out alert list is held to
  // what the budget leaves (--tray-max, at least two rows) and scrolls in itself.
  const fitStack = () => {
    const wrap = $('.composer-wrap');
    if (!wrap || !phone()) return;
    const budget = stackBudget(), cs = typeof getComputedStyle === 'function' ? getComputedStyle(wrap) : null;
    const floor = outerH($('.composer')) + onComposer() + (cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0);
    const more = $('#alertMore'), tray = Math.max(92, budget - floor);
    wrap.style.setProperty?.('--tray-max', Math.round(tray) + 'px');
    wrap.style.setProperty?.('--stack-max', Math.ceil(Math.max(budget, floor + (more && !more.hidden ? Math.min(more.scrollHeight || 0, tray) + 6 : 0))) + 'px');
  };
  // Mobile keyboards can pan the visual viewport without resizing the layout viewport.
  // Fit the whole chat, not just the textarea. Leave pinch zoom and other pages alone.
  let chatKeyboardOpen = false;
  function fitChatViewport() {
    const v = window.visualViewport, app = $('#app');
    if (!app) return;
    const input = document.activeElement;
    let typing = phone() && input?.id === 'input' && !(v?.scale > 1.01);
    // Android Back can restore the viewport without blurring the textarea.
    // Require a full recovery at the same width, not a toolbar resize or rotation.
    if (typing && v && v.width === vvWidth && vvTall) {
      if (chatKeyboardOpen && v.height >= vvTall * 0.95) {
        typing = false;
        input.blur();
      } else if (v.height < vvTall * 0.8) chatKeyboardOpen = true;
    } else chatKeyboardOpen = false;
    app.classList.toggle('typing', typing);
    if (typing && v) {
      app.style.setProperty('--chat-height', `${v.height}px`);
      app.style.setProperty('--chat-top', `${v.offsetTop}px`);
    }
  }
  const refit = () => { fitChatViewport(); for (const el of [$('#input'), $('#homePrompt')]) if (el) autosize(el); fitStack(); };
  window.visualViewport?.addEventListener('scroll', fitChatViewport);
  addEventListener('resize', refit);
  window.visualViewport?.addEventListener('resize', refit);
  // Crossing into or out of the phone layout changes the composer's buttons and the plugin strip's markup.
  phoneMq?.addEventListener?.('change', () => { refit(); syncLean(); S.lastSig = ''; update(); });

  // ---------- phone composer: one row, so the chat keeps the screen ----------
  // A phone shows the composer as one row (draft, options button, one or two actions) whether the session waits or works,
  // typing or not; the chips (model, attach, enhance…) open under it with the options button and fold again on send. Classes
  // on .composer-wrap switch it; nothing is re-rendered. reply: the row (not while OMP works with "Shrink the composer"
  // off, nor during a shell command); folded: chips hidden; has-draft: which of the row's actions show.
  function composerMode(s) {
    const wrap = $('.composer-wrap'), input = $('#input');
    if (!wrap || !input) return;
    const running = s && (s.status === 'running' || s.status === 'queued');
    const reply = phone() && !!s && !s._bash && (!running || S.compactComposer);
    const draft = !!input.value.trim() || attached().length > 0;
    if (S.sending.has(S.view)) wrap._toolsOpen = false;
    const folded = reply && !wrap._toolsOpen;
    const mode = `${draft}${reply}${folded}`;
    if (wrap._mode === mode) return;
    wrap._mode = mode;
    // The chat gives or takes the composer's change in height: one at the bottom stays there, others keep what they show.
    const sc = $('#scroller'), stuck = !!sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;
    wrap.classList.toggle('has-draft', draft);
    wrap.classList.toggle('reply', reply);
    wrap.classList.toggle('folded', folded);
    const tog = $('.composer-toggle');
    if (tog) { const label = folded ? 'Show model, attachments and more' : 'Hide composer options'; tog.setAttribute('aria-expanded', String(!folded)); tog.setAttribute('aria-label', label); tog.title = label; }
    autosize(input); pinStack();
    if (stuck) sc.scrollTop = sc.scrollHeight;
  }
  // Over its budget the stack scrolls; it rests at its bottom, so what sits on the composer (queue tab, plugin strip) shows
  // and older panels scroll away, unless the user scrolled it up (_scrolled, until they scroll back down), a question
  // waits for an answer up there, or the focus is in one of those panels.
  function pinStack() {
    const w = $('.composer-wrap'), a = document.activeElement;
    if (!w || !phone()) return;
    fitStack();
    if (w._scrolled || w.scrollHeight <= w.clientHeight || !$('#questions')?.hidden || (a && w.contains(a) && !$('.composer')?.contains(a))) return;
    w.scrollTop = w.scrollHeight;
  }
  const syncComposerMode = () => { if (current().kind === 'session') composerMode(S.store?.sessions.find(x => x.id === current().id)); };
  document.addEventListener('focusin', e => {
    if (e.target.id === 'input') fitChatViewport();
    if (e.target.closest?.('.composer')) syncComposerMode();
  });
  // After the focus has gone wherever it goes (a chip's picker, a menu), not in between.
  document.addEventListener('focusout', e => {
    if (e.target.id === 'input') setTimeout(fitChatViewport, 0);
    if (e.target.closest?.('.composer')) setTimeout(syncComposerMode, 0);
  });
  // Keep the keyboard and the row in place until the tap lands.
  document.addEventListener('mousedown', e => {
    if (document.activeElement?.id === 'input' && e.target.closest?.('.reply .composer-toggle, .reply .composer-send')) e.preventDefault();
  });
  function toggleComposer() {
    const wrap = $('.composer-wrap');
    if (!wrap) return;
    wrap._toolsOpen = !wrap._toolsOpen;
    syncComposerMode();
  }

  // ---------- phone reading mode: scrolled up, the stack steps aside ----------
  // Reading older output (well above the bottom) hides the plugin strip and the queue tab and shows "↓ Latest" with the
  // number of new thread parts since; back near the bottom (hysteresis, so the stack's own change can't flip it) undoes it.
  // jumpUntil: "↓ Latest" brings the stack back first and then scrolls; its own smooth scroll must not count as reading.
  let readBase = 0, jumpUntil = 0;
  function setReading(on) {
    const wrap = $('.composer-wrap'), btn = $('#jumpLatest');
    if (!!S.reading === on || !wrap || !btn) return;
    S.reading = on;
    if (on) readBase = $('#thread')?.children.length || 0;
    wrap.classList.toggle('reading', on); btn.hidden = !on;
  }
  function syncReading() {
    const sc = $('#scroller'), btn = $('#jumpLatest');
    if (!sc || !btn) return;
    const d = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    if (d < 80) { jumpUntil = 0; setReading(false); }
    else if (d > 240 && Date.now() > jumpUntil) setReading(true);
    if (!S.reading) return;
    const n = Math.max(0, ($('#thread')?.children.length || 0) - readBase), label = n ? `${n} new` : 'Latest';
    const el = $('#jumpLatestLabel');
    if (el && el.textContent !== label) { el.textContent = label; btn.setAttribute('aria-label', n ? `Jump to the latest output, ${n} new` : 'Jump to the latest output'); }
  }
  function jumpLatest() {
    const sc = $('#scroller');
    if (!sc) return;
    jumpUntil = Date.now() + 1500; userUpAt = 0; setReading(false); threadWin.pinned = false; // the next render trims "Show earlier" again
    // One scrollTo could stop short: a smooth scroll cut off by a poll re-rendering the thread, a flick's leftover momentum,
    // or a height still settling (images, math). Jump straight there and re-apply each frame until it stays at the bottom.
    let frames = 0, settled = 0;
    const step = () => {
      const d = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
      if (d > 2) { sc.scrollTop = sc.scrollHeight; settled = 0; } else settled++;
      if (settled < 6 && ++frames < 90) requestAnimationFrame(step);
      else { scrollStuck = true; syncReading(); }
    };
    step();
  }
  // The chat's box shrinks when the stack grows (composer opening, keyboard, a question arriving): one read at the bottom stays there.
  let scrollStuck = true;
  // The thumb wins: while a finger is on the chat, or just after a finger, a flick's momentum or a wheel moved it up, no
  // render and no resize pulls it back to the bottom (userScrolling). Set by the touch, wheel and scroll listeners.
  let thumbDown = false, userUpAt = 0, gestureAt = 0, lastTop = 0;
  const userScrolling = () => thumbDown || Date.now() - userUpAt < 1200;
  const stickObserver = new ResizeObserver(() => { const sc = $('#scroller'); if (sc && scrollStuck && !userScrolling()) sc.scrollTop = sc.scrollHeight; });

  const previewLoading = new Set();
  async function loadPreview(file) {
    if (S.previews.has(file) || previewLoading.has(file)) return;
    previewLoading.add(file);
    const rn = S.native.find(n => n.file === file);
    try { S.previews.set(file, await api((claudeRow(rn) ? '/claude-sessions/preview?file=' + encodeURIComponent(file) : agyRow(rn) ? '/agy-sessions/preview?id=' + encodeURIComponent(rn.agySessionId || file) : codexRow(rn) ? '/codex-sessions/preview?file=' + encodeURIComponent(file) : '/omp-sessions/preview?file=' + encodeURIComponent(file)))); }
    catch (e) { S.previews.set(file, { error: e.message, messages: [] }); }
    finally { previewLoading.delete(file); }
    S.lastSig = ''; update();
  }

  function update() {
    const c = current();
    if (!S.token || c.kind === 'home' || c.kind === 'settings' || c.kind === 'tools' || c.kind === 'spend' || c.kind === 'screen') return;
    if (c.kind === 'sub') { loadSub(c.file); renderSub(c.file); return; }
    if (c.kind === 'changes') { if (S.store) renderChanges(c); return; }
    if (!S.store) { $('#thread').innerHTML = loadingThread('Loading…'); return; }
    loadBg(bgFile());
    if (c.kind === 'session') {
      const s = S.store.sessions.find(x => x.id === c.id);
      if (!s) { $('#thread').innerHTML = '<div class="history-note">This session is not in the panel anymore.</div>'; setIfChanged($('#topbar'), ''); return; }
      renderChatPlan(s);
      renderSide(s);
      renderTopbarSession(s);
      // Another session's poll may still be in S.store; only the thread waits for this one's messages, the chrome renders now.
      if (!s.messages) { S.lastSig = ''; $('#thread').innerHTML = loadingThread('Loading…'); }
      else { loadAdvisorTx(s.sessionFile || ''); renderThread(withAdvisor(s.messages, s.sessionFile), s.status, s.id, { page: S.tx?.session === s.id ? S.tx : null, compacting: s._compacting, lastActivityAt: s.lastActivityAt, retry: s._retry, task: s._task || (s.uiRequests?.length ? 'Waiting for your answer' : undefined), history: !isClaude(s) && !isAgy(s) && !isCodex(s) && s.status !== 'running' && s.status !== 'queued' && s.messages.some(m => m.role === 'user'), ...(isClaude(s) ? { speaker: 'Claude Code' } : isAgy(s) ? { speaker: 'Antigravity CLI' } : isCodex(s) ? { speaker: 'Codex CLI' } : {}) }); }
      renderExtras(s);
      renderBtw(s);
      showNotices(s);
      renderQuestions(s);
      renderQueue(s);
      renderComposer(s);
    } else {
      const n = S.native.find(x => x.file === c.file);
      const pv = S.previews.get(c.file);
      const managed = n?.managedId && panelSessions().find(s => s.id === n.managedId);
      if (managed) { location.replace('#/s/' + managed.id); return; }
      renderSide(null);
      renderChatPlan(null);
      renderTopbarNative(n, pv, c.file);
      if (!pv) { loadPreview(c.file); $('#thread').innerHTML = '<div class="working"><span class="spinner"></span> Reading session history…</div>'; }
      else if (pv.error) $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(pv.error)}</div></div>`;
      else { loadAdvisorTx(c.file); renderThread(withAdvisor(pv.messages, c.file), 'history', c.file, pv.engine === 'claude' ? { speaker: 'Claude Code' } : pv.engine === 'agy' ? { speaker: 'Antigravity CLI' } : pv.engine === 'codex' ? { speaker: 'Codex CLI' } : {}); }
      renderExtras(null);
      renderBtw(null);
      renderQuestions(null);
      renderQueue(null);
      renderComposer(null, n || pv);
    }
  }

  // Typing only changes the composer (send button, hints); leave the thread and panels alone.
  function updateComposer() {
    const c = current();
    if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); if (s) renderComposer(s); }
    else if (c.kind === 'native') renderComposer(null, S.native.find(x => x.file === c.file) || S.previews.get(c.file));
    else if (c.kind === 'sub') renderSubComposer(c.file);
  }
  // Typing sizes the composer (a layout read) and rebuilds its buttons once per frame, however fast keys or an IME come,
  // so a keystroke never waits on laying out the page.
  let composerQueued = false;
  function composerSoon(input) {
    if (composerQueued) return;
    const run = () => { composerQueued = false; if (input.isConnected !== false) autosize(input); updateComposer(); };
    if (typeof requestAnimationFrame !== 'function' || document.hidden) return run();
    composerQueued = true; requestAnimationFrame(run);
  }

  // ---------- ghost-text word completion (OMP predict_word, engine from spelling.autocomplete) ----------
  // ghost: { id, view, text, suffix, fb }; fb is the draft/suggestion as first shown, which OMP's feedback expects.
  // spaceAccept: { view, g, value } after a space took a suggestion on touch. The next keystroke decides: backspace takes
  // it back (rejected), anything else, a send or a view switch keeps it (accepted). One feedback per suggestion either way.
  let ghost = null, ghostTimer, ghostSeq = 0, spaceAccept = null;
  const ghostLive = input => !!ghost && !!input && ghost.view === S.view && input.value === ghost.text && input.selectionStart === input.value.length && input.selectionEnd === input.value.length && !S.slash;
  const ghostFeedback = (g, accepted) => api(`/sessions/${g.id}/command`, { type: 'predict_word_feedback', ...g.fb, accepted }).catch(() => {});
  function keepSpaceAccept() { if (spaceAccept) ghostFeedback(spaceAccept.g, true); spaceAccept = null; }
  function setDraft(input, value) {
    input.value = value; input.selectionStart = input.selectionEnd = value.length;
    drafts.set(S.view, value); autosize(input); updateComposer();
  }
  function renderGhost() {
    const input = $('#input'), el = $('#ghost');
    if (!el) return;
    const on = ghostLive(input);
    el.hidden = !on;
    if (!on) return;
    el.innerHTML = esc(ghost.text) + `<i>${esc(ghost.suffix)}</i>`;
    el.style.width = input.clientWidth + 'px'; el.style.height = input.clientHeight + 'px'; el.scrollTop = input.scrollTop;
  }
  // The composer flex-shrinks the textarea (images, toolbar wrap, window resize); the ghost must keep its box.
  const ghostObserver = new ResizeObserver(() => { if (ghost) renderGhost(); });
  function predictWord(input) {
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const undo = spaceAccept; spaceAccept = null;
    if (undo && undo.view === S.view && atEnd && input.value === undo.value.slice(0, -1)) {
      ghost = null; ghostSeq++; clearTimeout(ghostTimer);
      ghostFeedback(undo.g, false); setDraft(input, undo.g.text); renderGhost();
      return;
    }
    if (undo) ghostFeedback(undo.g, true);
    const prev = ghost, typed = prev && prev.view === S.view && input.value.startsWith(prev.text) ? input.value.slice(prev.text.length) : null;
    // Typing the suggestion's own letters just shortens it.
    if (typed && prev.suffix.length > typed.length && prev.suffix.startsWith(typed)) { ghost = { ...prev, text: input.value, suffix: prev.suffix.slice(typed.length) }; renderGhost(); return; }
    // Touch keyboards have no Tab: a space typed over a live suggestion accepts it and keeps the space.
    if (typed === ' ' && atEnd && matchMedia('(hover: none)').matches) {
      ghost = null; ghostSeq++; clearTimeout(ghostTimer);
      setDraft(input, prev.text + prev.suffix + ' '); spaceAccept = { view: S.view, g: prev, value: input.value }; renderGhost();
      return;
    }
    // Feedback only for what the user did with it: typed it out (accepted) or typed past it (rejected). Backspace, clears and view switches say nothing.
    if (typed) ghostFeedback(prev, typed.startsWith(prev.suffix));
    ghost = null; renderGhost(); clearTimeout(ghostTimer);
    const c = current(), text = input.value, cursor = input.selectionStart, seq = ++ghostSeq, view = S.view;
    if (c.kind !== 'session' || cursor !== text.length || input.selectionEnd !== cursor || /^[/!]/.test(text) || !/[\p{L}\p{M}']$/u.test(text)) return;
    ghostTimer = setTimeout(async () => {
      try {
        const r = await api(`/sessions/${c.id}/command`, { type: 'predict_word', text, cursor }, { timeout: 160000 });
        if (seq !== ghostSeq || !r?.suffix) return;
        ghost = { id: c.id, view, text, suffix: r.suffix, fb: { text, cursor, suggestion: r.suffix } }; renderGhost();
      } catch { }
    }, 120);
  }
  function acceptGhost(input) {
    if (!ghostLive(input)) return false;
    const g = ghost; ghost = null; ghostSeq++;
    input.value = g.text + g.suffix; drafts.set(S.view, input.value); autosize(input);
    ghostFeedback(g, true); updateComposer(); renderGhost();
    return true;
  }
  function dismissGhost(input) {
    if (!ghostLive(input)) return false;
    ghost = null; ghostSeq++; renderGhost();
    return true;
  }

  // ---------- enhance prompt: a read-only OMP run rewrites the draft with project context ----------
  // Enhanceable: text that is not a slash or shell command, or no text with images attached (as Send accepts).
  const enhanceBlocked = (v, images) => v.trim() ? /^[/!]/.test(v.trim()) : !images;
  // Enhance modes (companion/enhance-prompts.mjs ENHANCE_MODES): fast, full and max are a ladder for software work, each
  // holding everything of the one before it; video, polish and 3d each focus on one kind of work.
  // The one picked in Settings › Enhance is S.store.enhanceMode; the Write new tests / Allow smoke runs settings
  // (S.store.enhanceTests / enhanceSmoke) apply to every mode, Preview before render (enhanceVideoReview) to Video only.
  const ENHANCE_MODES = [
    ['fast', 'Fast', 'Minimal repair: only what the task is likely to fail without, and every place the change must reach (sibling screens, platforms, native folders). No added features. Up to 6 lookups.'],
    ['full', 'Full spec', 'Everything in Fast plus the complete core experience: the surfaces it reaches, the non-obvious required behaviour, and added features for open product work. Says what and where, leaves the how to the agent. Up to 9 lookups.'],
    ['max', 'Best-in-class', 'Full spec plus distinctive features for open-ended products, UI/UX and games. For a bounded task, focus on what could go wrong without expanding scope. Up to 12 lookups.'],
    ['video', 'Video', 'A creative brief for code-driven film, motion design or animation: one direction, visual identity, motion and timing, with a reliable render. The enhancer never renders. Up to 12 lookups.'],
    ['polish', 'Polish', 'Refines existing work: the most important friction and its observable improvement, keeping its identity and behaviour. No new features. Up to 12 lookups.'],
    ['3d', '3D', 'A 3D brief: form, scale, materials, lighting, camera and delivery for a model, scene or viewer. Up to 12 lookups.'],
  ];
  const enhanceModeLabel = mode => (ENHANCE_MODES.find(m => m[0] === mode) || ENHANCE_MODES[1])[1];
  // The composer's lasting enhance control: Undo restores the pre-enhance draft, Redo puts the result back, and an offer
  // applies a result that arrived after the draft changed. It sits in the toolbar (not a toast) until the draft is sent,
  // discarded, dismissed, or replaced by another enhance, and its state is kept per view.
  function enhanceUndoControl(view) {
    const st = S.enhanceUndo.get(view);
    if (!st || S.enhance.has(view)) return '';
    const offer = st.mode === 'offer', redo = st.mode === 'redo';
    const label = offer ? 'Use enhanced' : redo ? 'Redo' : 'Undo';
    const title = offer ? 'Apply enhanced prompt' : redo ? 'Reapply enhanced prompt' : 'Restore original prompt (Ctrl+Z)';
    return `<span class="enhance-undo" role="group" aria-label="Enhance result">`
      + `<button class="btn sm ghost enhance-undo-btn" data-act="enhanceUndo" type="button" aria-label="${esc(title)}" title="${esc(title)}">${label}</button>`
      + `<button class="btn sm ghost enhance-undo-dismiss" data-act="enhanceUndoDismiss" type="button" aria-label="Dismiss the enhance result" title="Dismiss the enhance result">×</button>`
      + `</span>`;
  }
  // ✨ plus its mode picker; the picker saves the mode for every composer (same as Settings › Enhance › Mode) and hides while one runs.
  function enhanceButton(view, draft) {
    if (S.enhance.has(view)) return `<button class="btn sm ghost enhance-btn on" data-act="enhance" type="button" aria-label="Cancel enhance" title="Stop enhancing (Ctrl+Shift+E)">✕</button>`;
    const images = S.attachments.some(a => a.view === view && a.image);
    const why = S.sending.has(view) ? 'Wait until the message is sent'
      : !enhanceBlocked(draft, images) ? '' : draft.trim() ? 'Slash and shell commands are not enhanced' : 'Type a draft or attach an image to enhance';
    const mode = S.store?.enhanceMode || 'full';
    return `<button class="btn sm ghost enhance-btn" data-act="enhance" type="button" aria-label="Enhance prompt" title="${why || `Rewrite this draft with project context: ${esc(enhanceModeLabel(mode))} (Ctrl+Shift+E)`}" ${why ? 'disabled' : ''}>✨</button>`
      + `<select class="enhance-mode" data-enhmode aria-label="Enhance mode" title="Enhance mode">${ENHANCE_MODES.map(([v, t, d]) => `<option value="${v}" title="${esc(d)}" ${v === mode ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`
      + enhanceUndoControl(view);
  }
  const refreshComposer = () => {
    if (current().kind !== 'home') return updateComposer();
    const he = $('#homeEnhance');
    if (he) setIfChanged(he, enhanceButton(S.view, S.home.prompt));
    else renderHome();
  };
  // An enhance counts as running from here (✕, read-only composer, no draft pull), before its request goes out.
  function enhanceJob(view, original) {
    const job = { id: null, original, model: '', mode: S.store?.enhanceMode, step: '' };
    S.enhanceFail.delete(view); S.enhance.set(view, job); refreshComposer();
    return job;
  }
  async function startEnhance(view, body, original, job = enhanceJob(view, original)) {
    let r;
    try { r = await api('/enhance', { ...body, mode: job.mode || 'full' }, { timeout: 60000 }); }
    catch (e) {
      if (S.enhance.get(view) === job) { S.enhance.delete(view); refreshComposer(); }
      // The draft session New-session Enhance made is gone (another dashboard left it): its draft goes back to New session.
      if (e.status === 404 && S.ownDrafts.has(view)) return rescueDraft(view);
      toast(e.message, 'err'); return;
    }
    // Cancelled while the request was in flight: stop the job it just created.
    if (S.enhance.get(view) !== job) { api('/enhance/stop', { id: r.id }).catch(() => {}); return; }
    Object.assign(job, { id: r.id, model: r.model, mode: r.mode }); refreshComposer();
    pollEnhance(view);
  }
  // How long the companion may stay unreachable (no reply at all, or a 5xx/429 from a proxy) before a running enhance is
  // given up on. Only time spent trying counts: a sleeping laptop or a hidden tab coming back starts the clock over.
  const ENHANCE_UNREACHABLE_MS = 120000;
  const enhanceTransient = e => !e.auth && (!e.status || e.status >= 500 || e.status === 429);
  // Polls the view's job until it settles. A failed read is not the enhance failing: the job runs on the PC, so a link
  // that dropped (Wi-Fi ↔ cellular, a Tailscale reconnect, a suspended tab) is retried, and the result read when it is back.
  async function pollEnhance(view) {
    const job = S.enhance.get(view);
    if (!job?.id) return;
    clearTimeout(job.timer); job.timer = 0;
    if (job.polling) { job.again = true; return; }
    const at = Date.now();
    if (!job.lastContact || at - (job.lastTry || at) > 10000) job.lastContact = at;
    job.lastTry = at; job.polling = true; job.again = false;
    let r;
    try { r = await api('/enhance?id=' + encodeURIComponent(job.id)); }
    catch (e) {
      job.polling = false; job.lastTry = Date.now();
      if (S.enhance.get(view) !== job) return;
      if (enhanceTransient(e) && Date.now() - job.lastContact < ENHANCE_UNREACHABLE_MS) {
        if (!job.reconnecting) { job.reconnecting = true; refreshComposer(); }
        job.timer = setTimeout(() => pollEnhance(view), job.again ? 0 : 2000); return;
      }
      S.enhance.delete(view);
      const why = e.status === 404 ? 'This enhance is no longer on the companion (it restarted, or the result was kept too long). Run Enhance again.'
        : enhanceTransient(e) ? 'Lost contact with the companion while enhancing. Run Enhance again once it is reachable.' : e.message;
      S.enhanceFail.set(view, why); refreshComposer(); toast(why, 'err'); return;
    }
    job.polling = false; job.lastTry = Date.now();
    if (S.enhance.get(view) !== job) return;
    job.lastContact = Date.now();
    if (r.status === 'running') { job.reconnecting = false; job.step = r.step || ''; if (r.model) job.model = r.model; refreshComposer(); job.timer = setTimeout(() => pollEnhance(view), job.again ? 0 : 500); return; }
    S.enhance.delete(view);
    // A failed enhance leaves the draft exactly as it was: say why on it (the status line outlives the toast).
    if (r.status === 'error') S.enhanceFail.set(view, r.error || 'Enhance failed.');
    refreshComposer();
    if (r.status === 'done') applyEnhanced(view, job.original, r.text);
    else if (r.status === 'error') toast(S.enhanceFail.get(view), 'err');
  }
  // Back from a hidden tab, sleep or a dropped link: read every running enhance at once, with a fresh reachability clock.
  function resumeEnhance() {
    for (const [view, job] of S.enhance) if (job.id) { job.lastContact = Date.now(); pollEnhance(view); }
  }
  function applyEnhanced(view, original, text) {
    S.enhanceFail.delete(view);
    const input = S.view === view ? ($('#input') || $('#homePrompt')) : null;
    // Left the view while it ran: keep its draft (and the control) for the return, with the same offer rule.
    if (!input) {
      const draft = drafts.get(view) ?? '';
      if (draft === original) {
        drafts.set(view, text);
        S.enhanceUndo.set(view, { original, enhanced: text, mode: 'undo' });
      } else S.enhanceUndo.set(view, { original: draft, enhanced: text, mode: 'offer' });
      refreshComposer();
      return;
    }
    // The user (or an extension) changed the draft meanwhile: offer the result instead of overwriting.
    if (input.value !== original) {
      S.enhanceUndo.set(view, { original: input.value, enhanced: text, mode: 'offer' });
      refreshComposer();
      return;
    }
    replaceDraft(input, text);
    if (input.id === 'homePrompt') S.home.prompt = input.value;
    S.enhanceUndo.set(view, { original, enhanced: text, mode: 'undo' });
    refreshComposer();
  }
  // Undo/Redo/Use enhanced: swaps the composer between the enhance's two drafts and keeps the control in step. The record
  // itself lives in S.enhanceUndo, so it is still there after reading the result, switching views, or a failed enhance.
  function enhanceUndoStep() {
    const view = S.view, st = S.enhanceUndo.get(view);
    if (!st) return;
    const input = $('#input') || $('#homePrompt');
    if (!input) return;
    const back = st.mode === 'undo';
    replaceDraft(input, back ? st.original : st.enhanced);
    if (input.id === 'homePrompt') S.home.prompt = input.value;
    S.enhanceUndo.set(view, { ...st, mode: back ? 'redo' : 'undo' });
    refreshComposer();
    const field = $('#homePrompt') || $('#input');
    if (field) { autosize(field); saveDraft(view); field.focus(); }
  }
  // New session's isolation hint. The companion's worktree or folder copy is the only one a session gets: a Claude Code
  // session never makes its own (claude-runner.mjs CLAUDE_BLOCKED_TOOLS), so unchecked means the folder as it is. mode is
  // how the folder would be isolated (browse's isolation): 'worktree' in a repository with a commit, else 'copy'.
  const isoMode = l => l?.isolation || (l?.isGit ? 'worktree' : 'copy');
  const isCopyS = s => !!s?.isolated && s.isolation === 'copy';
  function isolateHint(cc, on, mode) {
    if (!on) return mode === 'copy' ? 'Works in the folder itself' : 'Works in the folder on its current branch';
    if (mode === 'copy') return 'Works in a copy of the folder (without node_modules and build output); you apply its changes to the folder afterwards' + (cc ? '. Claude Code’s own worktrees are turned off' : '');
    return cc ? 'Claude Code also runs only in this worktree; its own worktrees are turned off' : 'Works in its own omp-web/… branch and worktree folder';
  }
  // The visible hint under New session's composer while isolation is on, with a warning when the copy would pass 1 GB.
  function isoHintHtml(l, cc) {
    const mode = isoMode(l), est = S.home.estimate?.path === l.path && !S.home.estimate.loading ? S.home.estimate : null;
    const warn = mode === 'copy' && est?.big ? ` <span class="iso-warn">The copy will take about ${fmtSize(est.bytes)} (${est.files.toLocaleString('en-US')} files${est.partial ? ' or more' : ''}).</span>` : '';
    return esc(isolateHint(cc, true, mode)) + '.' + warn;
  }
  // What a copy of the picked folder would take (GET /copy-estimate), asked once per folder while isolation is on.
  function loadEstimate(l) {
    if (!l || !S.home.isolate || isoMode(l) !== 'copy' || S.home.estimate?.path === l.path) return;
    S.home.estimate = { path: l.path, loading: true };
    api('/copy-estimate?path=' + encodeURIComponent(l.path), undefined, { timeout: 20000 }).then(est => {
      if (S.home.estimate?.path !== l.path) return;
      S.home.estimate = { ...est, path: l.path };
      const h = $('#isoHint'); if (h && S.home.listing?.path === l.path) h.innerHTML = isoHintHtml(l, homeEngine() === 'claude');
    }, () => { if (S.home.estimate?.path === l.path) S.home.estimate = null; });
  }
  // Before a copy past 1 GB starts: says how big it would be; Cancel goes back to New session.
  async function confirmBigCopy(l) {
    if (!S.home.isolate || isoMode(l) !== 'copy') return true;
    let est = S.home.estimate?.path === l.path && !S.home.estimate.loading ? S.home.estimate : null;
    if (!est) est = await api('/copy-estimate?path=' + encodeURIComponent(l.path), undefined, { timeout: 20000 }).catch(() => null);
    if (!est?.big) return true;
    return confirm(`Copy ${base(l.path)} for this session?\n\nThe copy will take about ${fmtSize(est.bytes)} on disk (${est.files.toLocaleString('en-US')} files${est.partial ? ' or more' : ''}), without node_modules and build output. Cancel to go back, for example to turn isolation off.`);
  }
  // insertText keeps the swap on the browser's undo stack (Ctrl+Z); plain assignment is the fallback.
  function replaceDraft(input, text) {
    input.focus(); input.select?.();
    if (!document.execCommand?.('insertText', false, text)) input.value = text;
    input.selectionStart = input.selectionEnd = input.value.length;
    drafts.set(S.view, input.value); autosize(input); updateComposer();
  }
  // Enhance on New session: create the session in the picked folder as a draft (no prompt yet), start its OMP,
  // carry the draft and images over, and enhance there. A draft session stays until it is sent or discarded on purpose
  // (Discard draft): leaving it, closing the tab or restarting the companion keeps it, its text, attachments and the
  // enhance's result. From the click until the enhance runs, New session takes no second Enhance or Start. The draft
  // moves once the session exists, also when New session was left meanwhile: the enhance then runs there in the
  // background and its result lands in that draft; a failed start leaves the draft on New session.
  const homeStartBody = l => homeEngine() === 'claude'
    ? { path: l.path, engine: 'claude', isolate: S.home.isolate === true, model: S.home.claudeModel || S.claude?.prefs?.model || 'sonnet', ...(S.home.claudeEffort ? { thinking: S.home.claudeEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
    : homeEngine() === 'codex'
      ? { path: l.path, engine: 'codex', isolate: S.home.isolate === true, model: S.home.codexModel || S.codex?.prefs?.model || '', ...(S.home.codexEffort ? { thinking: S.home.codexEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
    : homeEngine() === 'agy'
      ? { path: l.path, engine: 'agy', isolate: S.home.isolate === true, model: S.home.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon', ...(S.home.agyEffort ? { thinking: S.home.agyEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
      : { path: l.path, isolate: S.home.isolate === true, model: S.home.model, thinking: S.home.thinking, fast: !!S.home.fast && fastOk(S.home.model), autoApprove: !!S.home.autoApprove, ...(S.home.advisor === undefined ? {} : { advisor: S.home.advisor }), ...(S.home.launch ? { launch: S.home.launch } : {}) };
  async function enhanceFromHome() {
    const l = S.home.listing, home = S.view;
    if (!l || S.sending.has(home) || enhanceBlocked(S.home.prompt, attached().filter(a => a.image).length)) return;
    if (!await confirmBigCopy(l)) return;
    S.sending.set(home, {}); renderHome();
    const end = () => { S.sending.delete(home); if (current().kind === 'home') renderHome(); };
    let s;
    try { s = await api('/quick-start', { ...homeStartBody(l), draft: true }, { timeout: 90000 }); }
    catch (e) { end(); toast(e.message, 'err'); return; }
    api('/commands?session=' + encodeURIComponent(s.id)).catch(() => {}); // starts OMP in the picked folder
    await refresh(); // the session view renders from a state that lists the session
    const view = 'session:' + s.id, { draft, moved } = moveHomeDraft(home, view, l);
    S.ownDrafts.set(view, { home, seq: stateSeq });
    // Running before the session view is built, so its draft pull keeps the composer.
    const job = enhanceJob(view, draft);
    const opened = openFromHome(home, view, draft);
    end();
    if (!opened) toast(`Enhancing in “${s.title}”: your draft moved there and stays until you send or discard it.`);
    startEnhance(view, { session: s.id, text: draft.trim(), ...imagePayload(moved.filter(a => a.image)) }, draft, job);
  }
  // What New session holds now moves to the session created from it, including text typed or images attached during the start.
  function moveHomeDraft(home, view, l) {
    const draft = S.home.prompt, moved = S.attachments.filter(a => a.view === home);
    for (const a of moved) a.view = view;
    if (draft || moved.length) drafts.set(view, draft);
    S.home.prompt = ''; rememberWsDefaults(l.path);
    return { draft, moved };
  }
  // Shows that session, unless New session was left for another view meanwhile (false).
  function openFromHome(home, view, draft) {
    if (S.view === view) { const input = $('#input'); if (input && draft) { input.value = draft; autosize(input); } update(); renderAttachments(); }
    else if (S.view === home) { location.hash = '#/s/' + view.slice('session:'.length); route(); }
    else return false;
    return true;
  }
  // Live on New session: creates the session in the picked folder without a prompt and starts the call there. Typed text and
  // attachments wait unsent in its composer. Left meanwhile, no microphone opens.
  async function startLiveFromHome() {
    const l = S.home.listing, home = S.view;
    if (!homeVoice()) return;
    if (attachLoading(attached())) return toast('Wait until the attachments finish loading.');
    if (!await confirmBigCopy(l)) return;
    if (S.home.listing !== l || S.view !== home || !homeVoice()) return;
    S.sending.set(home, {}); renderHome();
    try {
      const s = await api('/quick-start', homeStartBody(l), { timeout: 90000 });
      await refresh(); // the session view renders from a state that lists the session
      if (/^\/live(?:\s+start)?$/i.test(S.home.prompt.trim())) S.home.prompt = ''; // this call; sent later it would end it
      const view = 'session:' + s.id, { draft } = moveHomeDraft(home, view, l);
      S.enhanceUndo.delete(home);
      if (!openFromHome(home, view, draft)) toast(`“${s.title}” is ready. Open it to start Live.`);
      else if (voiceSession()) voiceAction('start');
      else toast(s.copying ? 'Start Live once the folder copy is ready.' : 'Live could not start. Try the Live button in this session.', s.copying ? undefined : 'err');
    } catch (e) { toast(e.message, 'err'); }
    S.sending.delete(home);
    if (current().kind === 'home') renderHome();
  }
  // Discard draft (the composer's status line): the only way a draft session goes besides sending it. The companion
  // removes the session with its draft, attachments, OMP process, session file and worktree or folder copy.
  const DISCARD_DRAFT_BTN = '<button class="btn sm ghost danger" data-act="discardDraft" title="Delete this draft session, its text and attachments">Discard draft</button>';
  function discardDraft(view) {
    const s = S.store?.sessions.find(x => 'session:' + x.id === view);
    if (!s?.draft || !confirm(`Discard the draft “${s.title}”? Its text and attachments are deleted, with its ${isCopyS(s) ? 'folder copy' : s.isolated ? 'worktree and branch' : 'session'}.`)) return;
    if (S.view === view) location.hash = '#/new';
    discardView(view);
  }
  function discardView(view) {
    S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view); S.ownDrafts.delete(view); drafts.delete(view); S.attachments = S.attachments.filter(a => a.view !== view);
    api(`/sessions/${encodeURIComponent(view.slice('session:'.length))}/command`, { type: 'discard' }).then(() => refresh(), e => toast(e.message, 'err'));
  }
  // A draft session New-session Enhance made, removed by someone else (discarded or removed from the panel on another
  // dashboard or the phone): its text and images go back to New session instead of staying in a view that no longer exists.
  function rescueDraft(view) {
    const { home } = S.ownDrafts.get(view);
    S.ownDrafts.delete(view); S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view);
    clearTimeout(draftTimers.get(view)); draftTimers.delete(view);
    const text = Map.prototype.get.call(drafts, view) || '';
    Map.prototype.delete.call(drafts, view); // not saved: the companion keeps no draft for a removed session
    S.home.prompt = [S.home.prompt, text].filter(t => t.trim()).join('\n\n');
    for (const a of S.attachments) if (a.view === view) a.view = home;
    toast('The draft session is gone. Your draft is back in New session.', 'err');
    if (S.view === view) { location.hash = '#/new'; route(); } else if (S.view === home) renderHome();
  }
  // Own draft sessions leave S.ownDrafts once sent (no longer drafts), and are rescued once a state requested after
  // the draft moved there no longer lists them.
  function checkOwnDrafts(seq) {
    for (const [view, own] of S.ownDrafts) {
      if (seq <= own.seq) continue;
      const s = S.store.sessions.find(x => 'session:' + x.id === view);
      if (!s || s.hidden) rescueDraft(view); else if (!s.draft) S.ownDrafts.delete(view);
    }
  }
  function enhanceCurrent() {
    const c = current(), view = S.view;
    const running = S.enhance.get(view);
    if (running) { S.enhance.delete(view); if (running.id) api('/enhance/stop', { id: running.id }).catch(() => {}); refreshComposer(); return; }
    if (c.kind === 'home') return enhanceFromHome();
    const input = $('#input');
    if (!input || enhanceBlocked(input.value, attached().filter(a => a.image).length) || S.sending.has(view)) return;
    // Enhance reads images only: PDFs stay attached and go with the message the enhanced draft becomes.
    const text = input.value.trim(), images = imagePayload(attached().filter(a => a.image));
    let body;
    if (c.kind === 'session') {
      body = { session: c.id, text, ...images };
      api('/commands?session=' + encodeURIComponent(c.id)).catch(() => {}); // starts OMP alongside, so Send is instant afterwards
    } else if (c.kind === 'native') {
      const n = S.native.find(x => x.file === c.file) || S.previews.get(c.file), ch = S.nativeChoice.get(c.file);
      if (!n?.cwd) return toast('This session has no folder to read.', 'err');
      body = { path: n.cwd, ...(agyRow(n) ? { engine: 'agy' } : codexRow(n) ? { engine: 'codex' } : {}), model: ch?.model || n.model || undefined, thinking: ch?.thinking || undefined, text, ...images };
    } else return;
    startEnhance(view, body, input.value);
  }

  function contextMeta(tokens, win, pct) {
    if (typeof pct !== 'number' && tokens && win) pct = tokens / win * 100;
    if (typeof pct !== 'number' && !tokens) return '';
    const p = typeof pct === 'number' ? Math.min(100, Math.max(0, pct)) : null;
    const tip = `Context: ${tokens ? fmtTokens(tokens) : '?'}${win ? ' of ' + fmtTokens(win) : ''} tokens`;
    return `<span class="ctx ${p >= 85 ? 'hot' : p >= 65 ? 'warm' : ''}" title="${tip}">${p != null ? `<i><b style="width:${p.toFixed(1)}%"></b></i>${Math.round(p)}%` : 'context'} ${tokens ? fmtTokens(tokens) : ''}${win ? ' / ' + fmtTokens(win) : ''}</span>`;
  }
  // Long paths keep their first and last two folders: C:\…\GitHub\omp-companion. The full path is the tooltip and the copy.
  const midPath = p => { const s = String(p || ''), sep = s.includes('\\') ? '\\' : '/', parts = s.split(/[\\/]/).filter(Boolean); return parts.length > 4 ? (s.startsWith(sep) ? sep : '') + parts[0] + sep + '…' + sep + parts.slice(-2).join(sep) : s; };
  // `cwd` belongs to a workspace: its colour and name lead the meta line, so you know which project this is at a glance.
  function metaHtml(cwd, extra, ws) {
    const p = ws === false || !cwd ? null : projectAt(cwd), name = p?.name || (ws === false || !cwd ? '' : base(cwd));
    return `<div class="meta">${name ? `<span class="ws-chip" style="--pc:${esc(p?.color || pathColor(cwd))}" title="${esc('Workspace ' + name)}">${esc(name)}</span>` : ''}${extra}<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(cwd)}" title="Copy ${esc(cwd)}" aria-label="Copy path ${esc(cwd)}">${esc(midPath(cwd))}</button></div>`;
  }
  // A prompt may sit on an earlier page, or have been trimmed by an older companion.
  const hasPrompt = s => !!s.hasPrompt || !!s.promptTrimmed || !!s.messages?.some(m => m.role === 'user');
  // ---------- Claude Code ----------
  // The second engine (companion/claude-runner.mjs): a session with engine 'claude' runs the Claude Code CLI. S.claude is
  // GET /api/claude: { found, path, version, login, reason, prefs: { defaultEngine, model, permissionMode }, mcp }.
  S.claude = null; S.claudeMcp = null;
  S.agy = null; S.agyMcp = null;
  // The fourth engine (companion/codex-runner.mjs): GET /api/codex is { found, path, version, outdated, login, reason, home,
  // prefs: { defaultEngine, model, effort, permissionMode }, models, mcp, config }.
  S.codex = null; S.codexMcp = null; S.codexCfg = null;
  // Sidebar engine filter (All / OMP / Claude Code / Antigravity CLI / Codex CLI), kept in this browser.
  S.engineFilter = (() => { try { return localStorage.getItem('omp-engine-filter') || 'all'; } catch { return 'all'; } })();
  const syncEngineFilter = () => document.querySelectorAll('[data-engine-filter]').forEach(b => { const on = b.dataset.engineFilter === S.engineFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const isClaude = s => s?.engine === 'claude';
  const isAgy = s => s?.engine === 'agy';
  const CLAUDE_MODES = [['default', 'Ask before edits'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan (read-only)'], ['bypassPermissions', 'Bypass permissions']];
  const claudeModeLabel = m => (CLAUDE_MODES.find(x => x[0] === m) || [m, 'Ask before edits'])[1];
  const claudeMode = s => s._claudeMode || s.claudePermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.claude?.prefs?.permissionMode || 'default';
  const CLAUDE_MODEL_RE = /^[\w.:-]{1,80}$/;
  const claudeModelLabel = m => ({ opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' })[m] || String(m || 'Sonnet').replace(/^anthropic\//, '');
  // Dollars: four decimals under $1, so a reported cost of a fraction of a cent never reads as $0.00.
  const usd4 = n => n > 0 && n < 0.0001 ? '<$0.0001' : '$' + n.toFixed(n > 0 && n < 1 ? 4 : 2);
  const AGY_MODES = [['default', 'Ask before edits'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan (read-only)'], ['bypassPermissions', 'Bypass permissions']];
  const agyModeLabel = m => (AGY_MODES.find(x => x[0] === m) || [m, 'Accept edits'])[1];
  const agyMode = s => s._agyMode || s.agyPermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.agy?.prefs?.permissionMode || 'acceptEdits';
  const AGY_MODEL_RE = /^[\w.:-]{1,80}$/;
  const agyModelLabel = m => {
    const found = (S.agy?.models || []).find(x => x.id === m);
    if (found?.label) return found.label;
    return String(m || 'Gemini 4 Carbon').replace(/^antigravity-cli\//, '');
  };
  const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
  const agyEffortOf = t => AGY_EFFORTS.includes(t) ? t : '';
  const agyEffortShown = t => agyEffortOf(t) || agyEffortOf(S.agy?.prefs?.effort);
  const agyModelLabelFull = (m, t) => { const e = agyEffortShown(t); return agyModelLabel(m) + (e ? ' · ' + e : ''); };
  const agyModelChip = (m, t) => `<button class="model-chip" data-act="model" title="Choose the Antigravity model and effort" aria-haspopup="dialog"><span aria-hidden="true">◆</span> <span>${esc(agyModelLabelFull(m, t))}</span> <span aria-hidden="true">▾</span></button>`;
  const agyBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Antigravity CLI" title="Antigravity CLI session">Antigravity CLI</span>';
  // Codex CLI: the panel's four modes become Codex's approval policy and sandbox (codex-runner.mjs codexModePolicy).
  const isCodex = s => s?.engine === 'codex';
  const CODEX_MODES = [['default', 'Ask', 'Asks before running untrusted commands; edits stay in the workspace sandbox'], ['acceptEdits', 'Auto', 'Works in the workspace sandbox and asks only to go beyond it (Codex’s default)'], ['plan', 'Plan', 'Read-only: Codex plans before it changes anything'], ['bypassPermissions', 'Full access', 'No sandbox; the companion approves everything except git branch and worktree changes']];
  const codexModeLabel = m => (CODEX_MODES.find(x => x[0] === m) || [m, 'Auto'])[1];
  const codexMode = s => s._codexMode || s.codexPermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.codex?.prefs?.permissionMode || 'acceptEdits';
  const CODEX_MODEL_RE = /^[\w.:\/-]{1,120}$/;
  const codexDefaultModel = () => (S.codex?.models || []).find(m => m.isDefault) || null;
  const codexModelLabel = m => {
    const id = String(m || '').replace(/^(codex-cli|codex)\//, '');
    if (!id) { const d = S.codex?.config?.values?.model || S.codex?.config?.effective?.model || codexDefaultModel()?.id; return d ? codexModelLabel(d) + ' (default)' : 'Codex default'; }
    const found = (S.codex?.models || []).find(x => x.id === id);
    return found?.label || id;
  };
  // Codex's reasoning efforts (none … ultra); each model lists the ones it takes. '' is the default: Settings › Codex CLI ›
  // Default effort, else the model's own.
  const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const codexEffortOf = t => t === 'off' ? 'none' : CODEX_EFFORTS.includes(t) ? t : '';
  const codexEffortShown = t => codexEffortOf(t) || codexEffortOf(S.codex?.prefs?.effort);
  const codexModelLabelFull = (m, t) => { const e = codexEffortShown(t); return codexModelLabel(m) + (e ? ' · ' + e : ''); };
  const codexModelChip = (m, t) => `<button class="model-chip" data-act="model" title="Choose the Codex model and reasoning effort" aria-haspopup="dialog"><span aria-hidden="true">◆</span> <span>${esc(codexModelLabelFull(m, t))}</span> <span aria-hidden="true">▾</span></button>`;
  const codexBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Codex CLI" title="Codex CLI session">Codex CLI</span>';
  const codexRow = n => n?.engine === 'codex';
  // The tightest of Codex's rate-limit windows (5-hour, weekly) once one runs low: the header warns before a turn fails.
  const codexRatePill = s => {
    const ws = (s.codexRate?.accounts || []).flatMap(a => a.windows || []).filter(w => w.amount?.unit === 'percent');
    const low = ws.filter(w => w.status !== 'ok').sort((a, b) => (a.amount.remaining ?? 100) - (b.amount.remaining ?? 100))[0];
    if (!low) return '';
    const left = Math.max(0, Math.round(low.amount.remaining ?? 0)), when = low.resetsAt ? ' · resets ' + new Date(low.resetsAt).toLocaleString() : '';
    return `<button type="button" class="btn-reset pill ${low.status === 'exhausted' ? 'error' : 'review'}" data-act="usage" title="${esc('Codex CLI ' + low.label + ' limit' + when)}">${esc(low.label)} ${left}% left</button>`;
  };
  const codexIdOfRow = n => n?.codexThreadId || n?.id || '';
  try {
    S.home.claudeModel ||= localStorage.getItem('omp-claude-model') || '';
    S.home.claudeEffort ||= localStorage.getItem('omp-claude-effort') || '';
    S.home.agyModel ||= localStorage.getItem('omp-agy-model') || '';
    S.home.agyEffort ||= localStorage.getItem('omp-agy-effort') || '';
    S.home.codexModel ||= localStorage.getItem('omp-codex-model') || '';
    S.home.codexEffort ||= localStorage.getItem('omp-codex-effort') || '';
  } catch {}
  let claudeLoad = null, agyLoad = null, codexLoad = null;
  // force: the companion looks for the CLI again (Re-check), without a restart.
  function loadClaude(force) {
    if (claudeLoad && !force) return claudeLoad;
    claudeLoad = api(force ? '/claude/recheck' : '/claude', force ? {} : undefined).then(d => { S.claude = d; return d; }, e => { S.claude = { found: false, reason: e.message, prefs: S.claude?.prefs }; claudeLoad = null; return S.claude; })
      .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
    return claudeLoad;
  }
  function loadAgy(force) {
    if (agyLoad && !force) return agyLoad;
    agyLoad = api(force ? '/agy/recheck' : '/agy', force ? {} : undefined).then(d => { S.agy = d; return d; }, e => { S.agy = { found: false, reason: e.message, prefs: S.agy?.prefs }; agyLoad = null; return S.agy; })
      .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
    return agyLoad;
  }
  function loadCodex(force) {
    if (codexLoad && !force) return codexLoad;
    codexLoad = api(force ? '/codex/recheck' : '/codex', force ? {} : undefined, { timeout: 60000 }).then(d => { S.codex = d; S.codexCfg = d.config || S.codexCfg; return d; }, e => { S.codex = { found: false, reason: e.message, prefs: S.codex?.prefs }; codexLoad = null; return S.codex; })
      .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
    return codexLoad;
  }
  // Codex can run sessions: found, new enough and signed in (a sign-in Codex could not confirm does not block).
  const codexOff = c => !!c && (!c.found || c.outdated || c.login?.loggedIn === false);
  // New session's engine: the last one picked in this browser, else Settings › Default engine.
  const homeEngine = () => {
    let e = S.home.engine; if (!e) try { e = localStorage.getItem('omp-engine') || ''; } catch {}
    e ||= S.claude?.prefs?.defaultEngine || 'omp';
    if (e === 'claude' && S.claude && !S.claude.found) return 'omp';
    if (e === 'agy' && S.agy && (!S.agy.found || S.agy.login?.loggedIn === false)) return 'omp';
    if (e === 'codex' && codexOff(S.codex)) return 'omp';
    return e;
  };
  function pickEngine(e) {
    if (e === 'claude' && S.claude && !S.claude.found) return;
    if (e === 'agy' && S.agy && (!S.agy.found || S.agy.login?.loggedIn === false)) return;
    if (e === 'codex' && codexOff(S.codex)) return;
    S.home.engine = e; try { localStorage.setItem('omp-engine', e); } catch {}
    renderHome(); $('[data-engine-pick][aria-checked="true"]')?.focus();
  }
  const claudeNotice = c => !c ? '' : !c.found ? `<div class="engine-note" role="status"><span>Claude Code CLI not found. Install it, then press Re-check.</span><button type="button" class="btn sm" data-act="claudeRecheck">Re-check</button></div>`
    : c.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Claude Code is not logged in. Run <code>claude</code> once in a terminal to log in.</span><button type="button" class="btn sm" data-act="claudeRecheck">Re-check</button></div>` : '';
  const agyNotice = a => !a ? '' : !a.found ? `<div class="engine-note" role="status"><span>Antigravity CLI (<code>agy</code>) not found. Install it, then press Re-check.</span><button type="button" class="btn sm" data-act="agyRecheck">Re-check</button></div>`
    : a.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Antigravity CLI is not signed in. Run <code>agy</code> once in a terminal to sign in.</span><button type="button" class="btn sm" data-act="agyRecheck">Re-check</button></div>` : '';
  const codexNotice = c => !c ? '' : !c.found ? `<div class="engine-note" role="status"><span>Codex CLI (<code>codex</code>) not found. Install it (<code>npm install -g @openai/codex</code>), then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>`
    : c.outdated ? `<div class="engine-note" role="status"><span>Codex CLI ${esc(c.version || '')} is too old for the panel (needs ${esc(c.minVersion || '')} or newer). Run <code>codex update</code>, then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>`
    : c.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Codex CLI is not signed in. Run <code>codex login</code> in a terminal, then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>` : '';
  function engineHtml() {
    const e = homeEngine(), claudeOff = S.claude && !S.claude.found, agyOff = S.agy && (!S.agy.found || S.agy.login?.loggedIn === false);
    const seg = (v, label, dis, tip) => `<button type="button" role="radio" class="seg${e === v ? ' on' : ''}" data-engine-pick="${v}" aria-checked="${e === v}" tabindex="${e === v ? 0 : -1}"${dis ? ` disabled title="${esc(tip || label + ' unavailable')}"` : ''}>${label}</button>`;
    // The picked engine's problem shows in full; the others' fold into one line, so they don't stand between folder and prompt.
    const notices = { claude: claudeNotice(S.claude), agy: agyNotice(S.agy), codex: codexNotice(S.codex) }, others = Object.entries(notices).filter(([k, h]) => h && k !== e);
    return `<div class="engine-pick"><span class="engine-label" id="engineLabel">Engine</span><div class="segmented" role="radiogroup" aria-labelledby="engineLabel">${seg('omp', 'OMP')}${seg('claude', 'Claude Code', claudeOff, 'Claude Code CLI not found')}${seg('agy', 'Antigravity CLI', agyOff, S.agy && !S.agy.found ? 'Antigravity CLI not found' : 'Antigravity CLI not signed in')}${seg('codex', 'Codex CLI', codexOff(S.codex), !S.codex?.found ? 'Codex CLI not found' : S.codex.outdated ? 'Codex CLI needs an update' : 'Codex CLI not signed in')}</div></div>${notices[e] || ''}${others.length ? `<details class="engine-more" data-key="engines-off"><summary>${others.length === 1 ? '1 other engine needs' : others.length + ' other engines need'} setup</summary>${others.map(x => x[1]).join('')}</details>` : ''}`;
  }
  // Claude Code's --effort levels (claude-runner.mjs EFFORT; OMP's minimal is Claude's low). '' is the default: Settings ›
  // Claude Code › Default effort, else Claude Code's own.
  const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const claudeEffortOf = t => t === 'minimal' ? 'low' : CLAUDE_EFFORTS.includes(t) ? t : '';
  const claudeEffortShown = t => claudeEffortOf(t) || claudeEffortOf(S.claude?.prefs?.effort);
  const claudeModelLabelFull = (m, t) => { const e = claudeEffortShown(t); return claudeModelLabel(m) + (e ? ' · ' + e : ''); };
  const claudeModelChip = (m, t) => `<button class="model-chip" data-act="model" title="Choose the Claude model and effort" aria-haspopup="dialog"><span aria-hidden="true">◆</span> <span>${esc(claudeModelLabelFull(m, t))}</span> <span aria-hidden="true">▾</span></button>`;
  const claudeBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Claude Code" title="Claude Code session">Claude Code</span>';
  const ompBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: OMP" title="OMP session">OMP</span>';
  // The model picker of a Claude Code session, New session with Claude Code, or a Claude Code history row: Claude's aliases or
  // a full model id. A change while idle applies to the next turn.
  function openClaudeModel(target) {
    const s = target.s, cur = s ? (s.claudeModel || s.model) : target.file ? (S.nativeChoice.get(target.file)?.model || target.model || 'sonnet') : (S.home.claudeModel || S.claude?.prefs?.model || 'sonnet');
    const curEffort = claudeEffortOf(s ? s.thinkingChoice : target.file ? S.nativeChoice.get(target.file)?.thinking : S.home.claudeEffort);
    const defEffort = claudeEffortOf(S.claude?.prefs?.effort);
    const known = [['opus', 'most capable'], ['sonnet', 'balanced'], ['haiku', 'fastest']], isKnown = known.some(k => k[0] === cur);
    const busy = s && ['running', 'queued'].includes(s.status);
    modal('Claude model and effort', `<form id="claudeModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Claude model" class="claude-models">${known.map(([m, d]) => `<label class="check"><input type="radio" name="cm" value="${m}" ${cur === m ? 'checked' : ''}> ${claudeModelLabel(m)} <small class="muted">${d}</small></label>`).join('')}
      <label class="check"><input type="radio" name="cm" value="" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. claude-opus-5-5" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="80">
      <div role="radiogroup" aria-label="Effort" class="claude-models claude-effort"><span class="set-name">Effort</span>
        <label class="check"><input type="radio" name="ce" value="" ${curEffort ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : 'Claude Code’s own'}</small></label>
        ${CLAUDE_EFFORTS.map(e => `<label class="check"><input type="radio" name="ce" value="${e}" ${curEffort === e ? 'checked' : ''}> ${e}</label>`).join('')}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
    const f = $('#claudeModelForm');
    f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=cm][value=""]').checked = true; });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = f.elements.cm.value || f.elements.custom.value.trim();
      if (!CLAUDE_MODEL_RE.test(v)) { toast('Use opus, sonnet, haiku or a full model id (letters, digits, and . : - _).', 'err'); return; }
      closeModal();
      const eff = f.elements.ce.value;
      if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
      if (!s) { S.home.claudeModel = v; S.home.claudeEffort = eff; try { localStorage.setItem('omp-claude-model', v); localStorage.setItem('omp-claude-effort', eff); } catch {} renderHome(); return; }
      // Effort goes only when it changed: a new level restarts claude (with --resume) before the next turn.
      const body = { type: 'set_model', model: v, ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
      if (await sessionAction(body)) toast('Claude model: ' + claudeModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
    });
  }
  function openAgyModel(target) {
    const s = target.s, cur = s ? (s.agyModel || s.model) : target.file ? (S.nativeChoice.get(target.file)?.model || target.model || 'gemini-4-carbon') : (S.home.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon');
    const curEffort = agyEffortOf(s ? s.thinkingChoice : target.file ? S.nativeChoice.get(target.file)?.thinking : S.home.agyEffort);
    const defEffort = agyEffortOf(S.agy?.prefs?.effort);
    const list = S.agy?.models?.length ? S.agy.models : [
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
    ];
    const isKnown = list.some(m => m.id === cur);
    const busy = s && ['running', 'queued'].includes(s.status);
    modal('Antigravity model and effort', `<form id="agyModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Antigravity model" class="claude-models">${list.map(m => `<label class="check"><input type="radio" name="am" value="${esc(m.id)}" ${cur === m.id ? 'checked' : ''}> ${esc(m.label || m.id)} <small class="muted">${esc(m.id)}</small></label>`).join('')}
      <label class="check"><input type="radio" name="am" value="" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. gemini-4-carbon" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="80">
      <div role="radiogroup" aria-label="Effort" class="claude-models claude-effort"><span class="set-name">Effort</span>
        <label class="check"><input type="radio" name="ae" value="" ${curEffort ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : 'Antigravity’s own'}</small></label>
        ${AGY_EFFORTS.map(e => `<label class="check"><input type="radio" name="ae" value="${e}" ${curEffort === e ? 'checked' : ''}> ${e}</label>`).join('')}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
    const f = $('#agyModelForm');
    f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=am][value=""]').checked = true; });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = f.elements.am.value || f.elements.custom.value.trim();
      if (!AGY_MODEL_RE.test(v)) { toast('Invalid model id.', 'err'); return; }
      closeModal();
      const eff = f.elements.ae.value;
      if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
      if (!s) { S.home.agyModel = v; S.home.agyEffort = eff; try { localStorage.setItem('omp-agy-model', v); localStorage.setItem('omp-agy-effort', eff); } catch {} renderHome(); return; }
      const body = { type: 'set_model', model: v, ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
      if (await sessionAction(body)) toast('Antigravity model: ' + agyModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
    });
  }
  // Codex CLI's model and reasoning effort: the models Codex lists (model/list), each with the efforts it takes; '' leaves
  // Codex's own default (config.toml, else the account's). Applies from the next turn.
  function openCodexModel(target) {
    const s = target.s, choice = target.file ? S.nativeChoice.get(target.file) : null;
    const cur = String(s ? (s.codexModel ?? s.model ?? '') : target.file ? (choice?.model ?? target.model ?? '') : (S.home.codexModel || S.codex?.prefs?.model || '')).replace(/^(codex-cli|codex)\//, '');
    const curEffort = codexEffortOf(s ? s.thinkingChoice : target.file ? choice?.thinking : S.home.codexEffort);
    const defEffort = codexEffortOf(S.codex?.prefs?.effort);
    const list = S.codex?.models?.length ? S.codex.models : [];
    const isKnown = !cur || list.some(m => m.id === cur);
    const busy = s && ['running', 'queued'].includes(s.status);
    const def = codexDefaultModel(), cfgModel = S.codex?.config?.values?.model || '';
    const effortsFor = id => { const m = list.find(x => x.id === id) || (!id ? list.find(x => x.id === cfgModel) || def : null); return m?.efforts?.length ? m.efforts.filter(e => CODEX_EFFORTS.includes(e)) : ['low', 'medium', 'high', 'xhigh']; };
    const effortRows = (id, sel) => { const m = list.find(x => x.id === id) || (!id ? def : null), own = m?.defaultEffort;
      return `<label class="check"><input type="radio" name="ce" value="" ${sel ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : own ? esc(own) + ', the model’s own' : 'Codex’s own'}</small></label>`
        + effortsFor(id).map(e => `<label class="check"><input type="radio" name="ce" value="${e}" ${sel === e ? 'checked' : ''}> ${e}</label>`).join(''); };
    modal('Codex model and effort', `<form id="codexModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Codex model" class="claude-models">
      <label class="check"><input type="radio" name="cm" value="" ${!cur ? 'checked' : ''}> Codex default <small class="muted">${esc(cfgModel || def?.label || def?.id || 'from config.toml')}</small></label>
      ${list.map(m => `<label class="check" title="${esc(m.description || '')}"><input type="radio" name="cm" value="${esc(m.id)}" ${cur === m.id ? 'checked' : ''}> ${esc(m.label || m.id)} <small class="muted">${esc(m.id)}</small></label>`).join('')}
      <label class="check"><input type="radio" name="cm" value="__custom" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. gpt-6.3-astra" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="120">
      <div role="radiogroup" aria-label="Reasoning effort" class="claude-models claude-effort" id="codexEfforts"><span class="set-name">Reasoning effort</span>${effortRows(isKnown ? cur : '', curEffort)}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}${!list.length ? ' Codex did not list its models (not found or not signed in): type a model id.' : ''}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
    const f = $('#codexModelForm');
    const picked = () => f.elements.cm.value === '__custom' ? f.elements.custom.value.trim() : f.elements.cm.value;
    const redraw = () => { const keep = f.elements.ce.value; $('#codexEfforts').innerHTML = '<span class="set-name">Reasoning effort</span>' + effortRows(picked(), effortsFor(picked()).includes(keep) ? keep : ''); };
    f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=cm][value="__custom"]').checked = true; });
    f.querySelectorAll('input[name=cm]').forEach(r => r.addEventListener('change', redraw));
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = picked();
      if (v && !CODEX_MODEL_RE.test(v)) { toast('Invalid model id.', 'err'); return; }
      if (f.elements.cm.value === '__custom' && !v) { toast('Type a model id, or pick Codex default.', 'err'); return; }
      closeModal();
      const eff = f.elements.ce.value;
      if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
      if (!s) { S.home.codexModel = v; S.home.codexEffort = eff; try { localStorage.setItem('omp-codex-model', v); localStorage.setItem('omp-codex-effort', eff); } catch {} renderHome(); return; }
      const body = { type: 'set_model', ...(v ? { model: v } : cur ? { model: 'default' } : {}), ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
      if (!body.model && !body.thinking) return;
      if (await sessionAction(body)) toast('Codex model: ' + codexModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
    });
  }
  const cyclePermission = () => sessionAction({ type: 'permission_mode', cycle: true });
  // A Claude Code / Antigravity CLI session's ⋯ menu: what only OMP has goes; permission modes and Continue/terminal items come in.
  const CLAUDE_HIDDEN_ACTS = ['tree', 'btwOpen', 'cycleModel', 'cycleThinking', 'editLast', 'regenerate', 'branch', 'handoff', 'switchSession', 'export', 'stats', 'share', 'login', 'accounts'];
  const CLAUDE_HIDDEN_PREFS = ['fast', 'autoCompaction', 'autoRetry', 'steeringMode', 'followUpMode', 'interruptMode', 'slowMode', 'cacheWarming'];
  // Fills the session menu's per-engine places: the permission modes as a group named after the current one, and the resume,
  // takeover and Continue items.
  function engineMenu(html, word, modes, mode, resume, extra = '') {
    const group = menuGroup(`${word}: ${esc(modes.find(([m]) => m === mode)?.[1] || mode)}`, modes.map(([m, label, tip]) => `<button data-act="permSet" data-mode="${m}" aria-pressed="${mode === m}"${tip ? ` title="${esc(tip)}"` : ''}><span class="check" aria-hidden="true">${mode === m ? '✓' : ''}</span>${word}: ${esc(label)}</button>`).join(''));
    return html.replace('<!--mode-->', () => extra + group).replace('<!--resume-->', () => resume);
  }
  function claudeMenu(html, s, idle) {
    html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
      .replace('Start a fresh OMP session (/new)…', 'Start a fresh Claude Code session (/clear)…');
    const mode = claudeMode(s), resume = s.claudeSessionId ? `cd "${s.cwd}" && claude --resume=${s.claudeSessionId}` : '', live = cliLiveOfSession(s);
    return engineMenu(html, 'Permission', CLAUDE_MODES, mode,
      (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (claude --resume)</button>` : '')
      + (live ? takeoverItems(live) : s.claudeSessionId ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
      + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button><button data-act="continueAgy">Continue in Antigravity CLI…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : ''));
  }
  function agyMenu(html, s, idle) {
    html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
      .replace('Start a fresh OMP session (/new)…', 'Start a fresh Antigravity CLI session (/clear)…');
    const mode = agyMode(s), resume = s.agySessionId ? `cd "${s.cwd}" && agy --resume=${s.agySessionId}` : '', live = cliLiveOfSession(s);
    return engineMenu(html, 'Permission', AGY_MODES, mode,
      (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (agy --resume)</button>` : '')
      + (live ? takeoverItems(live) : s.agySessionId ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
      + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : ''));
  }
  // A Codex CLI session's ⋯ menu: Codex's four modes, its terminal resume command, takeover and Continue items, /review.
  function codexMenu(html, s, idle) {
    html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
      .replace('Start a fresh OMP session (/new)…', 'Start a fresh Codex CLI thread (/clear)…');
    const mode = codexMode(s), id = s.codexThreadId, resume = id ? `cd "${s.cwd}" && codex resume ${id}` : '', live = cliLiveOfSession(s);
    return engineMenu(html, 'Mode', CODEX_MODES, mode,
      (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (codex resume)</button>` : '')
      + (id ? `<button data-copy-text="${esc(id)}">Copy Codex thread ID</button>` : '')
      + (live ? takeoverItems(live) : id ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
      + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button>' : ''),
      idle && hasPrompt(s) ? '<button data-act="codexReview">Review uncommitted changes (/review)</button>' : '');
  }
  // A turn's cost, tokens and time (claude-runner.mjs result frames), under a Claude Code reply.
  const turnMeta = t => t ? `<span class="turn-meta" title="This turn: cost, tokens and time">${[t.cost > 0 ? usd4(t.cost) : '', t.tokens > 0 ? fmtTokens(t.tokens) + ' tokens' : '', t.ms ? (t.ms < 60000 ? Math.round(t.ms / 1000) + 's' : Math.round(t.ms / 60000) + 'm') : ''].filter(Boolean).join(' · ')}</span>` : '';
  const claudeRow = n => n?.engine === 'claude';
  const agyRow = n => n?.engine === 'agy';
  // ---------- Sessions open in a terminal: Claude Code (GET /api/claude-live; companion/claude-live.mjs) and OMP (GET
  // /api/omp-live; companion/omp-live.mjs) ----------
  // A session a process outside the panel has open: { engine: 'omp' (absent: Claude Code), status: 'busy' | 'idle', since,
  // pid, name, startedAt, lastWrite, pendingTool, cwd, uncertain (OMP: which process is matched by start time), noProcess
  // (OMP: no process list, only a transcript written just now), takeover: 'idle' | 'running' | 'error', takeoverError }.
  // Claude Code's by session id, OMP's by session file. Both polled every 2 s (pollLive). A live key names either in the
  // takeovers this page waits for and the "news since you looked" marks: the Claude Code session id, or 'o:' + file.
  const cliLiveOf = id => (id && S.live.sessions?.[id]) || null;
  const agyLiveOf = id => (id && S.agyLive.sessions?.[id]) || null;
  const codexLiveOf = id => (id && S.codexLive.sessions?.[id]) || null;
  // OMP's by file: as the companion wrote the path, else the same path in another case (Windows paths are case-blind).
  function ompLiveOf(file) {
    if (!file) return null;
    const m = S.ompLive.sessions || {};
    if (m[file]) return m[file];
    const k = norm(file); for (const f in m) if (norm(f) === k) return m[f];
    return null;
  }
  const liveOfRow = n => !n ? null : claudeRow(n) ? cliLiveOf(n.id) : agyRow(n) ? agyLiveOf(n.id || n.agySessionId) : codexRow(n) ? codexLiveOf(codexIdOfRow(n)) : ompLiveOf(n.file);
  const liveKeyOfRow = n => !n ? '' : claudeRow(n) ? n.id : agyRow(n) ? 'a:' + (n.id || n.agySessionId) : codexRow(n) ? 'x:' + codexIdOfRow(n) : 'o:' + n.file;
  const liveName = v => v?.engine === 'omp' ? 'OMP' : v?.engine === 'agy' ? 'Antigravity CLI' : v?.engine === 'codex' ? 'Codex CLI' : 'Claude Code';
  const liveOfKey = k => k.startsWith('o:') ? ompLiveOf(k.slice(2)) : k.startsWith('a:') ? agyLiveOf(k.slice(2)) : k.startsWith('x:') ? codexLiveOf(k.slice(2)) : cliLiveOf(k);
  const sameLiveKey = (a, b) => a.startsWith('o:') ? norm(a) === norm(b) : a === b;
  // A terminal has a session open: the poll runs every 2 s while the page shows (loop), for its badge and transcript.
  const liveAny = () => Object.keys(S.live.sessions || {}).length > 0 || Object.keys(S.agyLive.sessions || {}).length > 0 || Object.keys(S.codexLive.sessions || {}).length > 0 || Object.keys(S.ompLive.sessions || {}).length > 0;
  // A panel session's: the live poll leads once it answered, the store's own _cliLive (which also says whether the panel
  // runs it too: conflict) covers the first seconds and the conflict.
  function cliLiveOfSession(s) {
    if (!s) return null;
    if (isClaude(s)) {
      if (!s.claudeSessionId) return null;
      const v = S.liveReady ? cliLiveOf(s.claudeSessionId) : s._cliLive || null;
      return v ? { ...v, conflict: !!s._cliLive?.conflict } : null;
    }
    if (isAgy(s)) {
      if (!s.agySessionId) return null;
      const v = S.agyLiveReady ? agyLiveOf(s.agySessionId) : s._cliLive || null;
      return v ? { ...v, engine: 'agy', conflict: !!s._cliLive?.conflict } : null;
    }
    if (isCodex(s)) {
      if (!s.codexThreadId) return null;
      const v = S.codexLiveReady ? codexLiveOf(s.codexThreadId) : s._codexLive || null;
      return v ? { ...v, engine: 'codex', conflict: !!s._codexLive?.conflict } : null;
    }
    if (!s.sessionFile) return null;
    const v = S.ompLiveReady ? ompLiveOf(s.sessionFile) : s._cliLive || null;
    return v ? { ...v, engine: 'omp', conflict: !!s._cliLive?.conflict } : null;
  }
  const liveKeyOfSession = s => !s ? '' : isClaude(s) ? s.claudeSessionId || '' : isAgy(s) ? (s.agySessionId ? 'a:' + s.agySessionId : '') : isCodex(s) ? (s.codexThreadId ? 'x:' + s.codexThreadId : '') : s.sessionFile ? 'o:' + s.sessionFile : '';
  // Minutes since, for the row badge: renders come every 2 s while one is live, so seconds would rebuild rows needlessly.
  const liveFor = iso => { const m = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 60000); return isNaN(m) ? '' : m < 1 ? '<1 min' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
  const liveAgo = iso => { const s = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 1000); return isNaN(s) ? '' : s < 60 ? s + ' s ago' : agoText(iso); };
  const liveShort = v => v.takeover === 'running' ? 'Taking over…' : v.pendingTool ? 'May be waiting for you · ' + v.pendingTool : v.noProcess ? (v.status === 'busy' ? 'Written just now · working' : 'Written just now') : v.status === 'busy' ? STATUS.cliBusy + ' · ' + liveFor(v.since) : STATUS.cliIdle + ' · idle';
  function liveTip(v) {
    const quiet = v.status === 'busy' && v.lastWrite && Date.now() - Date.parse(v.lastWrite) > 120000;
    const proc = v.noProcess ? 'Terminal process not found: the transcript was written just now' : `PID ${v.pid}${v.startedAt ? ', started ' + clock(v.startedAt) : ''}${v.uncertain ? ' (matched by start time, not certain)' : ''}`;
    return [`Open in ${liveName(v)} in a terminal${v.name ? ': ' + v.name : ''}`, proc, v.cwd ? 'Folder: ' + v.cwd : '', `${v.status === 'busy' ? 'Working' : 'Idle'} since ${clock(v.since)}`,
      v.lastWrite ? 'Last written ' + liveAgo(v.lastWrite) : '', v.pendingTool ? 'May be waiting for you in the terminal: ' + v.pendingTool : '',
      quiet ? 'Quiet for a while: nothing written for over 2 minutes' : '', v.takeover === 'idle' ? 'Takes over here once this turn ends' : '',
      v.takeoverError ? 'Takeover failed: ' + v.takeoverError : ''].filter(Boolean).join('\n');
  }
  const liveBadge = (v, pill = false) => `<span class="cli-live ${v.pendingTool ? 'ask' : v.status}${pill ? ' pill' : ''}${S.online === false ? ' stale' : ''}" title="${esc(liveTip(v))}"><span class="pulse" aria-hidden="true"></span><span class="cli-live-t">${esc(liveShort(v))}${v.takeover === 'idle' ? ' · takeover queued' : ''}${v.takeoverError ? ' · takeover failed' : ''}</span></span>`;
  // A history row's live fields: its badge, "Working now" while the terminal works, news since you looked, and "Taken
  // over" for two minutes after a takeover moved it into the panel.
  function cliRow(n, sel) {
    const live = liveOfRow(n), key = liveKeyOfRow(n);
    return { live, working: live?.status === 'busy', cliId: key, unseen: 'f:' + n.file !== sel && attn.cli.get(key) || '', takenOver: !live && !!takenOf(n) };
  }
  // A takeover done in the last two minutes: { id: the panel session, at }.
  const takenOf = n => !n ? null : claudeRow(n) ? S.live.taken?.[n.id] || null : agyRow(n) ? S.agyLive.taken?.[n.id || n.agySessionId] || null : codexRow(n) ? S.codexLive.taken?.[codexIdOfRow(n)] || null : (() => { const m = S.ompLive.taken || {}, k = norm(n.file); for (const f in m) if (norm(f) === k) return m[f]; return null; })();
  const takeoverButton = v => `<button class="btn sm primary takeover-btn" data-act="takeover" aria-label="Take over the session from the terminal" title="Close ${liveName(v)} in the terminal and continue here"><span aria-hidden="true">⇄</span> <span class="lbl">${v.takeover === 'idle' ? 'Takes over when done' : 'Take over'}</span></button>`;
  const takeoverItems = v => (v.takeover === 'idle' || v.takeover === 'error' ? '<button data-act="takeoverCancel">Cancel takeover</button>' : v.status === 'busy' && !v.uncertain && !v.noProcess ? '<button data-act="takeoverIdle">Take over when this turn ends</button>' : '') + '<button data-act="takeover">Take over now…</button>';
  // What Take over acts on: the viewed history row's transcript, or the viewed panel session's Claude Code, Antigravity CLI, or OMP session.
  function takeoverTarget() {
    const c = current();
    if (c.kind === 'native') {
      const n = S.native.find(x => x.file === c.file) || S.previews.get(c.file); if (!n) return null;
      if (claudeRow(n) || n.engine === 'claude') return { engine: 'claude', file: c.file, id: n.id, key: n.id, live: cliLiveOf(n.id), title: n.title };
      if (agyRow(n) || n.engine === 'agy') { const id = n.id || n.agySessionId; return { engine: 'agy', file: c.file, id, key: 'a:' + id, live: agyLiveOf(id), title: n.title }; }
      if (codexRow(n) || n.engine === 'codex') { const id = codexIdOfRow(n); return { engine: 'codex', file: c.file, id, key: 'x:' + id, live: codexLiveOf(id), title: n.title }; }
      return { engine: 'omp', file: c.file, key: 'o:' + c.file, live: ompLiveOf(c.file), title: n.title };
    }
    const s = c.kind === 'session' && S.store?.sessions.find(x => x.id === c.id);
    if (!s) return null;
    if (isAgy(s)) {
      if (!s.agySessionId) return null;
      return { engine: 'agy', id: s.agySessionId, key: 'a:' + s.agySessionId, live: cliLiveOfSession(s), title: s.title };
    }
    if (isCodex(s)) {
      if (!s.codexThreadId) return null;
      return { engine: 'codex', id: s.codexThreadId, key: 'x:' + s.codexThreadId, live: cliLiveOfSession(s), title: s.title };
    }
    if (!isClaude(s)) return s.sessionFile ? { engine: 'omp', sessionId: s.id, key: 'o:' + s.sessionFile, live: cliLiveOfSession(s), title: s.title } : null;
    if (!s.claudeSessionId) return null;
    return { engine: 'claude', file: S.native.find(n => claudeRow(n) && n.id === s.claudeSessionId)?.file || '', id: s.claudeSessionId, key: s.claudeSessionId, live: cliLiveOfSession(s), title: s.title };
  }
  const takeoverBody = t => t.engine === 'omp' ? (t.file ? { file: t.file } : { sessionId: t.sessionId }) : t.engine === 'agy' ? { agySessionId: t.id } : t.engine === 'codex' ? { codexThreadId: t.id } : t.file ? { file: t.file } : { claudeSessionId: t.id };
  const takeoverApi = t => t.engine === 'omp' ? '/omp-sessions/takeover' : t.engine === 'agy' ? '/agy-sessions/takeover' : t.engine === 'codex' ? '/codex-sessions/takeover' : '/claude-sessions/takeover';
  function openTakeover() {
    const t = takeoverTarget(); if (!t) return;
    const v = t.live; if (!v) return doTakeover(t, 'now');
    const name = liveName(v), omp = t.engine === 'omp', agy = t.engine === 'agy', codex = t.engine === 'codex', busy = v.status === 'busy';
    // Smart default: one button while the terminal is idle (or the match needs a confirmed PID), two while it works.
    const two = busy && v.takeover !== 'idle' && !v.uncertain && !v.noProcess;
    const lead = v.noProcess ? `The ${name} process that wrote this session could not be found (the process list could not be read). The session opens here; nothing is closed, so quit ${omp ? 'omp' : agy ? 'agy' : codex ? 'codex' : 'claude'} in the terminal yourself if it still runs.`
      : busy ? `${name} is working on this session right now. Taking over now closes it in the terminal at once and cuts off the step it is on; taking over when done waits for its turn to end.`
      : omp ? 'OMP closes in the terminal and the session continues here, from the same session file.'
      : agy ? 'Antigravity CLI closes in the terminal and the session continues here, with its model, permission mode and approvals managed from this panel.'
      : codex ? 'Codex CLI closes in the terminal and the thread continues here, with its model, effort, mode and approvals managed from this panel.'
      : 'Claude Code closes in the terminal and the session continues here, with its model, permission mode and approvals managed from this panel.';
    const unsure = v.uncertain ? `<p class="cli-unsure"><b>Check the process first:</b> which terminal omp has this session is matched by start time, not certain. Closing PID ${v.pid}${v.cwd ? ' in ' + esc(v.cwd) : ''}.</p>` : '';
    const win = omp && !v.noProcess ? '<p class="muted">On Windows the terminal process is closed outright, without a chance to save; elsewhere it is asked to quit first.</p>' : '';
    const proc = v.noProcess ? 'Terminal process not found' : `Terminal${v.name ? ': ' + esc(v.name) : ''} · PID ${v.pid}${v.startedAt ? ' · started ' + esc(clock(v.startedAt)) : ''}`;
    const label = v.noProcess ? 'Open here' : v.uncertain ? 'Close PID ' + v.pid + ' and take over' : 'Take over';
    const m = modal('Take over from the terminal', `<p>${lead}</p>${unsure}<p class="muted">${proc}${v.pendingTool ? ' · may be waiting for you: ' + esc(v.pendingTool) : ''}</p>${win}<div class="question-actions takeover-actions" data-takeover-keys>${two ? '<button class="btn primary" data-act="takeoverGo" data-when="idle" title="Enter">Take over when done</button><button class="btn" data-act="takeoverGo" data-when="now" title="Shift+Enter">Take over now</button>' : `<button class="btn primary" data-act="takeoverGo" data-when="now" title="Enter">${label}</button>`}<button class="btn" data-modal-close title="Esc">Cancel</button></div>`);
    // Only on the dialog just opened: modal() refuses while another dialog is busy, and that one must not take it.
    if (m) m._takeover = t;
  }
  async function doTakeover(t, when) {
    if (S.takingOver) return toast('A takeover is already in progress.', 'err');
    S.takingOver = true;
    try {
      const r = await api(takeoverApi(t), { ...takeoverBody(t), when, ...(t.live?.uncertain ? { pid: t.live.pid } : {}) }, { timeout: 45000 });
      if (r?.pending) { S.takeoverAsked.add(t.key); toast(`Takes over when ${liveName(t.live)} finishes its turn in the terminal`); S.liveAt = 0; await refresh(); return; }
      S.takeoverAsked.delete(t.key); toast(t.live?.noProcess ? 'Opened here: the terminal process was not found' : 'Taken over from the terminal'); S.liveAt = 0; await refreshNative();
      if (r?.id) location.hash = '#/s/' + r.id;
    } catch (e) { toast(e.message, 'err'); }
    finally { S.takingOver = false; }
  }
  async function cancelTakeover(t) {
    try { await api(takeoverApi(t) + '/cancel', takeoverBody(t)); S.takeoverAsked.delete(t.key); toast('Takeover cancelled'); S.liveAt = 0; await refresh(); }
    catch (e) { toast(e.message, 'err'); }
  }
  // The terminal again: the panel stops its turn (if any) and the resume command goes to the clipboard (claude --resume,
  // or omp --resume with the session file).
  async function handBack(s) {
    const busy = s.status === 'running' || s.status === 'queued', name = isClaude(s) ? 'Claude Code' : isAgy(s) ? 'Antigravity CLI' : isCodex(s) ? 'Codex CLI' : 'OMP';
    if (busy && !confirm(`${name} is working here. Stop it and hand the session back to the terminal?`)) return;
    if (busy && !await sessionAction({ type: 'abort' })) return;
    copy(isClaude(s) ? `cd "${s.cwd}" && claude --resume=${s.claudeSessionId}` : isAgy(s) ? `cd "${s.cwd}" && agy --resume=${s.agySessionId}` : isCodex(s) ? `cd "${s.cwd}" && codex resume ${s.codexThreadId}` : `cd "${s.cwd}" && omp --resume "${s.sessionFile}"`, 'Command copied: paste it in a terminal');
  }
  // The read-only bar that stands in for the composer while a terminal has the session. Focused, Enter takes over when
  // done (now while the terminal is idle), Shift+Enter now, Esc leaves it.
  function renderCliBar(v) {
    const bar = $('#cliBar'), wrap = $('.composer-wrap');
    if (!bar || !wrap) return;
    wrap.classList.toggle('cli-locked', !!v); bar.hidden = !v;
    if (!v) { setIfChanged(bar, ''); return; }
    const queued = v.takeover === 'idle', name = liveName(v);
    setIfChanged(bar, `<div class="cli-bar-text" tabindex="0" data-clibar role="note" aria-label="Read-only: open in ${name} in a terminal. Enter takes over when done, Shift+Enter now."><span class="long">${v.noProcess ? 'OMP wrote this session in a terminal just now.' : v.status === 'busy' ? name + ' is working on this session in a terminal.' : 'This session is open in ' + name + ' in a terminal.'} Take it over to write here.</span><span class="short">${v.status === 'busy' ? 'Working in a terminal' : 'Open in a terminal'}</span>${v.pendingTool ? `<span class="cli-ask">May be waiting for you there: ${esc(v.pendingTool)}</span>` : ''}${v.uncertain ? `<span class="cli-queued">Terminal process matched by start time: PID ${v.pid}</span>` : ''}${queued ? '<span class="cli-queued">Takes over here once its turn ends.</span>' : ''}${v.takeoverError ? `<span class="cli-err">Takeover failed: ${esc(v.takeoverError)}</span>` : ''}</div>${queued || v.takeoverError ? '<button class="btn" data-act="takeoverCancel">Cancel takeover</button>' : ''}<button class="btn primary takeover-btn" data-act="takeover" aria-label="Take over the session from the terminal">Take over</button>`);
  }
  // Polite announcements of terminal sessions starting and finishing (the badges themselves re-render).
  function announce(text) {
    let el = $('#liveAnnounce');
    if (!el) { el = document.createElement('div'); el.id = 'liveAnnounce'; el.className = 'sr-only'; el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
    el.textContent = text;
  }
  // A live key's title: its history row's, its panel session's, or the terminal session's own name.
  function liveTitle(key, v) {
    if (key.startsWith('x:')) { const id = key.slice(2); return S.native.find(n => codexRow(n) && codexIdOfRow(n) === id)?.title || S.store?.sessions.find(s => s.codexThreadId === id)?.title || v?.name || 'Codex CLI session'; }
    if (key.startsWith('o:')) { const f = norm(key.slice(2)); return S.native.find(n => !claudeRow(n) && !agyRow(n) && !codexRow(n) && norm(n.file) === f)?.title || S.store?.sessions.find(s => s.sessionFile && norm(s.sessionFile) === f)?.title || 'OMP session'; }
    if (key.startsWith('a:')) { const id = key.slice(2); return S.native.find(n => agyRow(n) && (n.id === id || n.agySessionId === id))?.title || S.store?.sessions.find(s => s.agySessionId === id)?.title || v?.name || 'Antigravity CLI session'; }
    return S.native.find(n => claudeRow(n) && n.id === key)?.title || S.store?.sessions.find(s => s.claudeSessionId === key)?.title || v?.name || 'Claude Code session';
  }
  // The live key of the view, if it is one.
  function viewedCliId() {
    const c = current();
    if (c.kind === 'native') return liveKeyOfRow(S.native.find(x => x.file === c.file) || S.previews.get(c.file));
    return c.kind === 'session' ? liveKeyOfSession(S.store?.sessions.find(x => x.id === c.id)) : '';
  }
  // The history row or panel session a live key belongs to, as a hash.
  function liveHash(key) {
    if (key.startsWith('x:')) { const id = key.slice(2), row = S.native.find(x => codexRow(x) && codexIdOfRow(x) === id); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
    if (key.startsWith('o:')) { const f = norm(key.slice(2)), row = S.native.find(x => !claudeRow(x) && !agyRow(x) && !codexRow(x) && norm(x.file) === f); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
    if (key.startsWith('a:')) { const id = key.slice(2), row = S.native.find(x => agyRow(x) && (x.id === id || x.agySessionId === id)); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
    const row = S.native.find(x => claudeRow(x) && x.id === key); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : '';
  }
  function liveEnded(key, p, seen) {
    const title = liveTitle(key, p), name = liveName(p);
    announce(name + ' finished in a terminal: ' + title);
    if (seen || Date.now() - Date.parse(p.since) < 10000) return; // a short step is not news
    attn.cli.set(key, 'done');
    if (isDesktop || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try { const n = new Notification(name + ' finished in a terminal: ' + title, { body: 'OMP Control Room', tag: 'omp-cli-' + key, icon: '/favicon.svg?v=2' }); n.onclick = () => { window.focus(); const h = liveHash(key); if (h) location.hash = h; n.close(); }; } catch {}
  }
  // What changed between two answers of one engine's poll; pfx turns its ids into live keys ('' or 'o:').
  function onLive(prev, next, pfx = '') {
    const looking = !document.hidden && (document.hasFocus?.() ?? true), viewing = looking ? viewedCliId() : '';
    const same = (a, b) => pfx ? norm(a) === norm(b) : a === b;
    for (const [id, p] of Object.entries(prev.sessions || {})) { const v = next.sessions[id], key = pfx + id; if (p.status === 'busy' && v?.status !== 'busy') liveEnded(key, p, same(key, viewing)); }
    for (const [id, v] of Object.entries(next.sessions)) {
      const p = prev.sessions?.[id], key = pfx + id;
      if (v.status === 'busy' && p?.status !== 'busy') { attn.cli.delete(key); if (p || prev.rev) announce(liveName(v) + ' is working in a terminal: ' + liveTitle(key, v)); }
      if (v.takeoverError && p?.takeoverError !== v.takeoverError) toast('Takeover failed: ' + v.takeoverError, 'err');
    }
    // A takeover that waited for the turn: the history list needs the new panel session, and the view moves there.
    for (const [id, x] of Object.entries(next.taken || {})) {
      if (prev.taken?.[id]) continue;
      S.nativeAt = 0;
      const key = pfx + id, asked = [...S.takeoverAsked].find(k => same(k, key));
      if (!asked) continue;
      S.takeoverAsked.delete(asked);
      toast('Taken over from the terminal', '', { label: 'Open', run: () => { location.hash = '#/s/' + x.id; } });
      if (same(key, viewedCliId()) && current().kind === 'native') location.hash = '#/s/' + x.id;
    }
  }
  // Per engine, the sequence of the newest request answered: an answer that arrives after a newer one (a poll still on its
  // way while a takeover re-polled) is older than what is shown and must not lock or unlock the composer again.
  const liveShown = {};
  let liveSeq = 0;
  // GET /api/claude-live and /api/omp-live with their ETags, at most every 1.8 s; resolves whether anything changed (null:
  // not due yet).
  function pollLive() {
    if (!S.token || Date.now() - S.liveAt < 1800) return null;
    S.liveAt = Date.now();
    const one = (path, tagKey, stateKey, readyKey, pfx) => { const seq = ++liveSeq; return api(path, undefined, { etag: S[tagKey], timeout: 10000 }).then(d => {
      if (seq < (liveShown[stateKey] || 0)) return false;
      liveShown[stateKey] = seq;
      if (!d) return false;
      const next = { rev: d.rev || 0, sessions: d.sessions || {}, taken: d.taken || {} }, prev = S[stateKey];
      // An answer without an ETag (an older companion, a proxy) can repeat itself: only a change renders.
      if (S[readyKey] && JSON.stringify(next) === JSON.stringify(prev)) return false;
      S[stateKey] = next; S[readyKey] = true;
      onLive(prev, next, pfx); return true;
    }, () => false); };
    return Promise.all([one('/claude-live', 'liveTag', 'live', 'liveReady', ''), one('/agy-live', 'agyLiveTag', 'agyLive', 'agyLiveReady', 'a:'), one('/codex-live', 'codexLiveTag', 'codexLive', 'codexLiveReady', 'x:'), one('/omp-live', 'ompLiveTag', 'ompLive', 'ompLiveReady', 'o:')]).then(r => r.some(Boolean));
  }
  // The viewed history row while a terminal has it (and once more after): its transcript again, a 304 while the file and
  // its terminal state are unchanged. Resolves whether it changed.
  async function refreshLivePreview() {
    const c = current();
    if (c.kind !== 'native' || !S.previews.has(c.file) || previewLoading.has(c.file) || Date.now() - (S.previewAt || 0) < 1500) return false;
    const pv = S.previews.get(c.file);
    if (pv.error) return false;
    const claude = pv.engine === 'claude', agy = pv.engine === 'agy', codex = pv.engine === 'codex';
    const live = claude ? !!cliLiveOf(pv.id) : agy ? !!agyLiveOf(pv.id || pv.agySessionId) : codex ? !!codexLiveOf(pv.codexThreadId || pv.id) : !!ompLiveOf(c.file);
    if (!live && !S.previewLive.has(c.file)) return false;
    if (live) S.previewLive.add(c.file); else S.previewLive.delete(c.file);
    S.previewAt = Date.now();
    const tag = S.previewTags.get(c.file) || { tag: pv.tag || '' }; S.previewTags.set(c.file, tag);
    try { const next = await api((claude ? '/claude-sessions/preview?file=' : agy ? '/agy-sessions/preview?id=' : codex ? '/codex-sessions/preview?file=' : '/omp-sessions/preview?file=') + encodeURIComponent(agy ? (pv.id || pv.agySessionId || c.file) : c.file), undefined, { etag: tag }); if (!next) return false; S.previews.set(c.file, next); S.lastSig = ''; return true; }
    catch { return false; }
  }
  function claudeSection() {
    const q = settingsQuery(), c = S.claude, p = c?.prefs || {};
    if (!c) { loadClaude(); return !q.length || matchesQuery('claude code second engine cli', q) ? '<section class="set-group" id="sg-claude"><h2>Claude Code <small>second engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Claude Code CLI…</div></section>' : ''; }
    // Each row filters itself by the search (its name, description and keys) and by Changed only (opts.changed);
    // opts.text replaces the description in the match when it carries text that is not the setting's (session titles).
    const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`claude ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="cl-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
    const login = c.login ? (c.login.loggedIn ? 'Logged in' + (c.login.method ? ' · ' + esc(c.login.method) : '') + (c.login.plan ? ' · ' + esc(c.login.plan) : '') : 'Not logged in. Run <code>claude</code> once in a terminal to log in.') : 'Unknown';
    const mcpList = S.claudeMcp?.servers || null, last = c.mcp;
    const mcp = mcpList ? (mcpList.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target)}">${esc(m.status)}</span></li>`).join('') + '</ul>' : 'No MCP servers are configured for Claude Code.')
      : last?.servers?.length ? `Loaded by <i>${esc(last.title || 'the last Claude Code session')}</i>: ${last.servers.map(m => `<span class="tag">${esc(m.name)}${m.status && m.status !== 'connected' ? ' · ' + esc(m.status) : ''}</span>`).join(' ')}`
      : 'Which MCP servers a Claude Code session loads (claude mcp list). They are shared with Claude Code in a terminal.';
    const mcpNames = 'Which MCP servers a Claude Code session loads. ' + (mcpList || last?.servers || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
    const rows = [
      row('cli', 'Claude Code CLI', c.found ? `<code class="ellipsis" title="${esc(c.path || '')}">${esc(c.path || '')}</code>${c.version ? ' · ' + esc(c.version) : ''}` : 'Claude Code CLI not found. Install it, then press Re-check.', '<button class="btn sm" data-act="claudeRecheck">Re-check</button>', 'cli version path re-check recheck install binary'),
      row('login', 'Login', login, '', 'login logged account plan subscription method'),
      row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-claudepref="defaultEngine" aria-labelledby="cl-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy antigravity new session', { changed: p.defaultEngine === 'claude' || p.defaultEngine === 'agy' }),
      row('model', 'Default model', 'opus, sonnet, haiku or a full model id, for new Claude Code sessions.', `<input data-claudepref="model" aria-labelledby="cl-model-name" list="claudeModels" value="${esc(p.model || 'sonnet')}" spellcheck="false" autocomplete="off" maxlength="80"><datalist id="claudeModels"><option value="opus"><option value="sonnet"><option value="haiku"></datalist>`, 'model opus sonnet haiku', { changed: p.model && p.model !== 'sonnet' }),
      row('effort', 'Default effort', 'Claude Code’s --effort for sessions that have not picked one in their model menu. Claude Code’s own default leaves it out. A change applies from each session’s next turn.', `<select data-claudepref="effort" aria-labelledby="cl-effort-name"><option value="" ${claudeEffortOf(p.effort) ? '' : 'selected'}>Claude Code’s default</option>${CLAUDE_EFFORTS.map(e => `<option value="${e}" ${claudeEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + CLAUDE_EFFORTS.join(' '), { changed: !!p.effort }),
      row('mode', 'Default permission mode', 'What Claude Code may do without asking. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-claudepref="permissionMode" aria-labelledby="cl-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (ask before edits)</option>${CLAUDE_MODES.map(([m, l]) => `<option value="${m}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals ' + CLAUDE_MODES.flat().join(' '), { changed: !!p.permissionMode }),
      row('codemode', 'Code mode (experimental)', 'Claude Code’s experimental code mode: Claude works through scripts that call its tools, so sessions begun in code mode (the desktop app’s, say) resume here as they were. Headless, Claude Code allows it only for SDK-style runs, so these sessions are left out of its resume lists while it is on. A change applies from each session’s next turn.', `<label class="check"><input type="checkbox" data-claudepref="codeMode" aria-labelledby="cl-codemode-name" ${p.codeMode !== false ? 'checked' : ''}> On</label>`, 'code mode code-mode codemode experimental scripts headless sdk', { changed: p.codeMode === false }),
      row('listing', 'Sessions show up in', p.codeMode !== false ? 'With code mode off: how Claude Code records the sessions started here, so you can resume them elsewhere. While code mode is on they are recorded as headless runs.' : 'How Claude Code records the sessions started here, so you can resume them elsewhere. A change applies from each session’s next turn.', `<select data-claudepref="listing" aria-labelledby="cl-listing-name" ${p.codeMode !== false ? 'disabled' : ''}><option value="claude-desktop" ${(p.listing || 'claude-desktop') === 'claude-desktop' ? 'selected' : ''}>Claude desktop app</option><option value="cli" ${p.listing === 'cli' ? 'selected' : ''}>Terminal: claude --resume and /resume</option><option value="sdk-cli" ${p.listing === 'sdk-cli' ? 'selected' : ''}>Hidden (headless runs)</option></select>`, 'sessions listing resume desktop app terminal hidden headless', { changed: !!p.listing && p.listing !== 'claude-desktop' }),
      row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="claudeMcp" ${S.claudeMcp?.loading || !c.found ? 'disabled' : ''}>${S.claudeMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers claude mcp list check status', { text: mcpNames }),
    ].join(''), settings = claudeSettingsHtml(row);
    if (!rows && !settings) return '';
    return `<section class="set-group" id="sg-claude"><h2>Claude Code <small>second engine · Claude Code’s own CLI</small></h2>${rows}${settings}</section>`;
  }
// Claude Code's own settings.json (shared with its terminal and desktop app): a form for well-known keys and a raw editor.
  S.claudeSettings = null; let claudeSettingsLoad = null;
  function loadClaudeSettings(force) {
    if (claudeSettingsLoad && !force) return claudeSettingsLoad;
    claudeSettingsLoad = api('/claude/settings').then(d => { S.claudeSettings = d; }, e => { S.claudeSettings = { error: e.message }; })
      .then(() => { claudeSettingsLoad = null; if (current().kind === 'settings') renderSettings(); });
    return claudeSettingsLoad;
  }
  async function saveClaudeSetting(body, done) {
    try { S.claudeSettings = await api('/claude/settings', { base: S.claudeSettings?.base || '', ...body }); S.claudeRaw = undefined; toast(done || 'Saved Claude Code settings.json'); }
    catch (e) { toast(e.message, 'err'); if (/changed settings\.json/.test(e.message)) await loadClaudeSettings(true); }
    renderSettings();
  }
  function claudeSettingValue(el) {
    const k = el.dataset.claudeset;
    if (el.type === 'checkbox') return el.checked;
    if (el.tagName === 'TEXTAREA') return el.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (k === 'cleanupPeriodDays') return el.value.trim() === '' ? null : Number(el.value);
    return el.value.trim();
  }
  function claudeSettingsHtml(row) {
    const cs = S.claudeSettings, q = settingsQuery();
    if (!cs) { loadClaudeSettings(); return !q.length || matchesQuery('claude code settings.json', q) ? '<div class="working"><span class="spinner"></span> Reading Claude Code’s settings.json…</div>' : ''; }
    if (cs.error) return `<div class="ul-err">${esc(cs.error)}</div>`;
    const v = cs.settings || {}, pm = v.permissions || {}, dis = cs.invalid ? 'disabled' : '';
    const list = k => esc((Array.isArray(pm[k]) ? pm[k] : []).join('\n'));
    const ta = (k, ph) => `<textarea data-claudeset="permissions.${k}" aria-labelledby="cl-p${k}-name" rows="3" spellcheck="false" placeholder="${ph}" ${dis}>${list(k)}</textarea>`;
    const tog = (id, key, on) => `<label class="check"><input type="checkbox" data-claudeset="${key}" aria-labelledby="cl-${id}-name" ${on ? 'checked' : ''} ${dis}> On</label>`;
    const sel = (id, key, opts) => `<select data-claudeset="${key}" aria-labelledby="cl-${id}-name" ${dis}><option value="" ${opts.some(([o]) => o === v[key]) ? '' : 'selected'}>Claude Code’s default</option>${opts.map(([o, l]) => `<option value="${o}" ${v[key] === o ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    // A row counts as changed while one of its keys is set; Reset (shown only then) removes them, so Claude Code's own default applies again.
    const has = (...keys) => keys.some(k => k.split('.').reduce((o, p) => o?.[p], v) !== undefined);
    const reset = (name, ...keys) => has(...keys) ? `<button class="btn sm ghost" data-act="claudeSetReset" data-keys="${keys.join(' ')}" aria-label="Reset ${esc(name)}" ${dis}>Reset</button>` : '';
    const pro = /^pro$/i.test(S.claude?.login?.plan || '');
    const wfEnvOff = Object.entries(v.env && typeof v.env === 'object' ? v.env : {}).some(([k, x]) => k.toUpperCase() === 'CLAUDE_CODE_DISABLE_WORKFLOWS' && /^(1|true|yes|on)$/i.test(String(x).trim()));
    const raw = S.claudeRaw ?? cs.text;
    // A settings.json row: matched also by its JSON keys, changed while one of them is set.
    const srow = (id, name, desc, ctl, keys, ...json) => row(id, name, desc, ctl, `settings.json ${json.join(' ')} ${keys}`, { changed: has(...json) });
    const sub = (title, rows) => rows.join('') ? `<h3 class="set-sub">${title}</h3>${rows.join('')}` : '';
    // The raw editor stays while it holds unsaved text or the file is invalid (it is where that gets fixed).
    const rawShown = S.claudeRaw !== undefined || cs.invalid || !S.set.changed && matchesQuery('claude code settings.json raw edit json file env hooks plugins backup', q);
    const invalid = cs.invalid ? `<div class="ul-err">${esc(cs.invalid)} Fix it below in Edit settings.json.</div>` : '';
    const rows = [
      [
        srow('smodel', 'Model', 'Claude Code’s default model (model). Panel sessions pass their own --model, so this is for terminal and desktop sessions.', `<input data-claudeset="model" aria-labelledby="cl-smodel-name" list="claudeModels" value="${esc(v.model || '')}" placeholder="Claude Code’s default" spellcheck="false" autocomplete="off" maxlength="80" ${dis}>`, 'opus sonnet haiku', 'model'),
        srow('smode', 'Default permission mode', 'permissions.defaultMode: the mode Claude Code starts in (Shift+Tab cycles it). Settings › Claude Code › Default permission mode above wins for panel sessions that set one.', `<select data-claudeset="permissions.defaultMode" aria-labelledby="cl-smode-name" ${dis}><option value="" ${!pm.defaultMode ? 'selected' : ''}>Not set (ask before edits)</option>${CLAUDE_MODES.map(([m, l]) => `<option value="${m}" ${pm.defaultMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode ' + CLAUDE_MODES.flat().join(' '), 'permissions.defaultMode'),
        srow('sthink', 'Extended thinking', 'alwaysThinkingEnabled: think before answering by default.', `<label class="check"><input type="checkbox" data-claudeset="alwaysThinkingEnabled" aria-labelledby="cl-sthink-name" ${v.alwaysThinkingEnabled ? 'checked' : ''} ${dis}> On</label>`, 'thinking extended think', 'alwaysThinkingEnabled'),
        srow('scompact', 'Auto-compact', 'autoCompactEnabled: compact the conversation when the context fills up.', `<label class="check"><input type="checkbox" data-claudeset="autoCompactEnabled" aria-labelledby="cl-scompact-name" ${v.autoCompactEnabled !== false ? 'checked' : ''} ${dis}> On</label>`, 'compact context auto-compact', 'autoCompactEnabled'),
        srow('sstyle', 'Output style', 'outputStyle: for example Default, Explanatory or Learning, or one of your own.', `<input data-claudeset="outputStyle" aria-labelledby="cl-sstyle-name" list="claudeStyles" value="${esc(v.outputStyle || '')}" placeholder="Default" spellcheck="false" maxlength="60" ${dis}><datalist id="claudeStyles"><option value="Default"><option value="Explanatory"><option value="Learning"></datalist>`, 'output style explanatory learning', 'outputStyle'),
        srow('sclean', 'Keep transcripts', 'cleanupPeriodDays: Claude Code deletes sessions older than this many days (default 30).', `<input type="number" min="1" max="36500" step="1" data-claudeset="cleanupPeriodDays" aria-labelledby="cl-sclean-name" value="${esc(v.cleanupPeriodDays ?? '')}" placeholder="30" ${dis}>`, 'transcripts cleanup days delete history sessions', 'cleanupPeriodDays'),
        srow('pallow', 'Allowed tools', 'permissions.allow: rules Claude Code runs without asking, one per line, e.g. Bash(npm test:*) or Edit.', ta('allow', 'Bash(npm test:*)'), 'permissions allow tools rules', 'permissions.allow'),
        srow('pask', 'Always ask', 'permissions.ask: rules that always ask first, one per line.', ta('ask', 'Bash(git push:*)'), 'permissions ask tools rules', 'permissions.ask'),
        srow('pdeny', 'Denied tools', 'permissions.deny: rules Claude Code may never run, one per line, e.g. Read(./.env).', ta('deny', 'Read(./.env)'), 'permissions deny tools rules', 'permissions.deny'),
        srow('padditionalDirectories', 'Extra folders', 'permissions.additionalDirectories: folders outside the project Claude Code may work in, one per line.', ta('additionalDirectories', 'D:/shared'), 'permissions folders directories', 'permissions.additionalDirectories'),
      ].join(''),
      sub('Workflows &amp; agents', [
        srow('sworkflows', 'Dynamic workflows', `enableWorkflows: lets Claude run a task as a dynamic workflow that splits it over many subagents working in parallel, which uses tokens quickly (/workflows shows and stops them). Default: on, off on Pro plans. A session reads it when it starts.${wfEnvOff ? ' The env block sets CLAUDE_CODE_DISABLE_WORKFLOWS, which keeps them off.' : ''}`, tog('sworkflows', 'enableWorkflows', v.disableWorkflows === true ? false : v.enableWorkflows ?? !pro) + reset('Dynamic workflows', 'enableWorkflows', 'disableWorkflows'), 'agents subagents parallel', 'enableWorkflows', 'disableWorkflows'),
        srow('swfsize', 'Dynamic workflow size', `workflowSizeGuideline: how many agents a dynamic workflow should aim for. A guideline, not a limit. Default: medium${pro ? ' (small on your Pro plan)' : ', small on Pro plans'}.`, sel('swfsize', 'workflowSizeGuideline', [['small', 'Small: fewer than 5 agents'], ['medium', 'Medium: fewer than 10'], ['large', 'Large: fewer than 50'], ['unrestricted', 'No guideline']]) + reset('Dynamic workflow size', 'workflowSizeGuideline'), 'workflows agents subagents guideline', 'workflowSizeGuideline'),
        srow('sultracode', 'Ultracode keyword', 'workflowKeywordTriggerEnabled: the word “ultracode” in a prompt runs that turn as a dynamic workflow (default on).', tog('sultracode', 'workflowKeywordTriggerEnabled', v.workflowKeywordTriggerEnabled !== false) + reset('Ultracode keyword', 'workflowKeywordTriggerEnabled'), 'ultracode keyword trigger prompt', 'workflowKeywordTriggerEnabled'),
      ]),
      sub('Interface', [
        srow('slang', 'Language', 'language: the language Claude answers and takes voice dictation in, e.g. japanese or spanish.', `<input data-claudeset="language" aria-labelledby="cl-slang-name" value="${esc(typeof v.language === 'string' ? v.language : '')}" placeholder="Claude Code’s default" spellcheck="false" autocomplete="off" maxlength="40" ${dis}>` + reset('Language', 'language'), 'language voice dictation', 'language'),
        srow('stips', 'Show tips', 'spinnerTipsEnabled: show tips while Claude is working (default on).', tog('stips', 'spinnerTipsEnabled', v.spinnerTipsEnabled !== false) + reset('Show tips', 'spinnerTipsEnabled'), 'spinner tips', 'spinnerTipsEnabled'),
        srow('smotion', 'Reduce motion', 'prefersReducedMotion: turn off the spinner shimmer, flashes and other animations (default off).', tog('smotion', 'prefersReducedMotion', v.prefersReducedMotion === true) + reset('Reduce motion', 'prefersReducedMotion'), 'reduce motion animations spinner', 'prefersReducedMotion'),
        srow('sstatus', 'Status line command', 'statusLine.command: a shell command whose output Claude Code shows under the prompt in a terminal. Clearing it removes the whole statusLine.', `<input data-claudeset="statusLine.command" aria-labelledby="cl-sstatus-name" value="${esc(typeof v.statusLine?.command === 'string' ? v.statusLine.command : '')}" placeholder="None" spellcheck="false" autocomplete="off" maxlength="2000" ${dis}>` + reset('Status line command', 'statusLine.command'), 'status line statusline command', 'statusLine.command'),
      ]),
      sub('Git &amp; files', [
        srow('sgitinstr', 'Git instructions', 'includeGitInstructions: give Claude its built-in commit and pull request instructions (default on).', tog('sgitinstr', 'includeGitInstructions', v.includeGitInstructions !== false) + reset('Git instructions', 'includeGitInstructions'), 'git instructions commit pull request', 'includeGitInstructions'),
        srow('sgitignore', 'Respect .gitignore', 'respectGitignore: the @ file picker leaves out files .gitignore ignores (default on).', tog('sgitignore', 'respectGitignore', v.respectGitignore !== false) + reset('Respect .gitignore', 'respectGitignore'), '.gitignore git ignore files picker', 'respectGitignore'),
      ]),
      sub('MCP, login &amp; updates', [
        srow('smcpall', 'Approve project MCP servers', 'enableAllProjectMcpServers: start every MCP server a project’s .mcp.json lists without asking (default off).', tog('smcpall', 'enableAllProjectMcpServers', v.enableAllProjectMcpServers === true) + reset('Approve project MCP servers', 'enableAllProjectMcpServers'), 'mcp servers project .mcp.json approve', 'enableAllProjectMcpServers'),
        srow('sloginmethod', 'Login method', 'forceLoginMethod: the only way Claude Code offers to log in. Claude Code’s default offers all of them.', sel('sloginmethod', 'forceLoginMethod', [['claudeai', 'Claude subscription'], ['console', 'Console (API billing)'], ['gateway', 'Cloud gateway']]) + reset('Login method', 'forceLoginMethod'), 'login method subscription console gateway', 'forceLoginMethod'),
        srow('supdates', 'Update channel', 'autoUpdatesChannel: which releases Claude Code updates itself to (default latest).', sel('supdates', 'autoUpdatesChannel', [['latest', 'Latest'], ['stable', 'Stable'], ['rc', 'Release candidates']]) + reset('Update channel', 'autoUpdatesChannel'), 'updates channel release latest stable', 'autoUpdatesChannel'),
      ]),
    ].join('') + (rawShown ? `
      <details class="claude-raw" ${S.claudeRaw !== undefined || cs.invalid ? 'open' : ''}><summary>Edit settings.json</summary>
        <p class="set-desc">The whole file, including keys the form above does not show (env, hooks, plugins…). It must stay a JSON object; the previous version is kept as settings.json.omp-backup.</p>
        <textarea id="claudeRaw" rows="14" spellcheck="false" aria-label="Claude Code settings.json">${esc(raw)}</textarea>
        <div class="claude-raw-bar"><button class="btn sm" data-act="claudeRawSave">Save settings.json</button>${S.claudeRaw !== undefined ? '<button class="btn sm ghost" data-act="claudeRawReset">Discard changes</button>' : ''}<button class="btn sm ghost" data-act="claudeSettingsReload">Reload</button></div>
      </details>` : '');
    // Nothing matched: no heading, only the invalid-file error, which shows whatever the search.
    if (!rows) return invalid;
    return `<h3 class="set-sub" id="sg-claude-settings">Claude Code settings <small><code class="ellipsis" title="${esc(cs.file)}">${esc(cs.file)}</code></small></h3>
      <p class="set-desc">These apply to Claude Code everywhere: these sessions, a terminal and the desktop app. A session reads them when it starts.</p>
      ${invalid}${rows}`;
  }
  async function saveClaudePref(key, value) {
    if (key === 'model' && !CLAUDE_MODEL_RE.test(value)) { toast('Use opus, sonnet, haiku or a full model id.', 'err'); renderSettings(); return; }
    try { const p = await api('/claude/prefs', { [key]: value }); S.claude = { ...S.claude, prefs: p }; toast('Saved Claude Code settings'); }
    catch (e) { toast(e.message, 'err'); }
    renderSettings();
  }
  async function checkClaudeMcp() {
    S.claudeMcp = { ...S.claudeMcp, loading: true }; renderSettings();
    try { S.claudeMcp = await api('/claude/mcp', undefined, { timeout: 100000 }); } catch (e) { S.claudeMcp = null; toast(e.message, 'err'); }
    if (current().kind === 'settings') renderSettings();
  }
  function agySection() {
    const q = settingsQuery(), a = S.agy, p = a?.prefs || {};
    if (!a) { loadAgy(); return !q.length || matchesQuery('antigravity cli agy third engine', q) ? '<section class="set-group" id="sg-agy"><h2>Antigravity CLI <small>third engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Antigravity CLI…</div></section>' : ''; }
    const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`agy antigravity ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="ag-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
    const login = a.login ? (a.login.loggedIn ? 'Signed in' + (a.login.account ? ' · ' + esc(a.login.account) : '') + (a.login.method ? ' · ' + esc(a.login.method) : '') : 'Not signed in. Run <code>agy</code> once in a terminal to sign in.') : 'Unknown';
    const mcpList = S.agyMcp?.servers || null, last = a.mcp;
    const mcp = mcpList ? (mcpList.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.status || '')}</span></li>`).join('') + '</ul>' : 'No MCP servers are configured for Antigravity CLI.')
      : Array.isArray(last) && last.length ? '<ul class="claude-mcp">' + last.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.status || '')}</span></li>`).join('') + '</ul>'
      : last?.servers?.length ? `Loaded by <i>${esc(last.title || 'the last Antigravity CLI session')}</i>: ${last.servers.map(m => `<span class="tag">${esc(m.name)}${m.status && m.status !== 'connected' ? ' · ' + esc(m.status) : ''}</span>`).join(' ')}`
      : 'Which MCP servers an Antigravity CLI session loads (agy mcp list).';
    const mcpNames = 'Which MCP servers an Antigravity CLI session loads. ' + (mcpList || (Array.isArray(last) ? last : last?.servers) || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
    const models = a.models || [];
    const rows = [
      row('cli', 'Antigravity CLI', a.found ? `<code class="ellipsis" title="${esc(a.path || '')}">${esc(a.path || '')}</code>${a.version ? ' · ' + esc(a.version) : ''}` : 'Antigravity CLI (<code>agy</code>) not found. Install it, then press Re-check.', '<button class="btn sm" data-act="agyRecheck">Re-check</button>', 'cli version path re-check recheck install binary agy', { changed: false }),
      row('login', 'Sign in', login, '', 'login signed account method', { changed: false }),
      row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-agypref="defaultEngine" aria-labelledby="ag-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy antigravity new session', { changed: p.defaultEngine === 'agy' || p.defaultEngine === 'claude' }),
      row('model', 'Default model', 'Antigravity model id for new Antigravity CLI sessions.', `<input data-agypref="model" aria-labelledby="ag-model-name" list="agyModels" value="${esc(p.model || 'gemini-4-carbon')}" spellcheck="false" autocomplete="off" maxlength="80"><datalist id="agyModels">${models.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('')}</datalist>`, 'model gemini claude gpt', { changed: p.model && p.model !== 'gemini-4-carbon' }),
      row('effort', 'Default effort', 'Reasoning effort for sessions that have not picked one in their model menu.', `<select data-agypref="effort" aria-labelledby="ag-effort-name"><option value="" ${agyEffortOf(p.effort) ? '' : 'selected'}>Antigravity’s default</option>${AGY_EFFORTS.map(e => `<option value="${e}" ${agyEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + AGY_EFFORTS.join(' '), { changed: !!p.effort }),
      row('mode', 'Default permission mode', 'What Antigravity CLI may do without asking. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-agypref="permissionMode" aria-labelledby="ag-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (accept edits)</option>${AGY_MODES.map(([m, l]) => `<option value="${m}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals ' + AGY_MODES.flat().join(' '), { changed: !!p.permissionMode }),
      row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="agyMcp" ${S.agyMcp?.loading || !a.found ? 'disabled' : ''}>${S.agyMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers agy mcp list check status', { text: mcpNames }),
    ].join('');
    if (!rows) return '';
    return `<section class="set-group" id="sg-agy"><h2>Antigravity CLI <small>third engine · <code>agy</code> CLI</small></h2>${rows}</section>`;
  }
  async function saveAgyPref(key, value) {
    if (key === 'model' && !AGY_MODEL_RE.test(value)) { toast('Invalid Antigravity model id.', 'err'); renderSettings(); return; }
    try { const p = await api('/agy/prefs', { [key]: value }); S.agy = { ...S.agy, prefs: p }; if (S.claude?.prefs && key === 'defaultEngine') S.claude.prefs.defaultEngine = p.defaultEngine; toast('Saved Antigravity CLI settings'); }
    catch (e) { toast(e.message, 'err'); }
    renderSettings();
  }
  async function checkAgyMcp() {
    S.agyMcp = { ...S.agyMcp, loading: true }; renderSettings();
    try { S.agyMcp = await api('/agy/mcp', undefined, { timeout: 100000 }); } catch (e) { S.agyMcp = null; toast(e.message, 'err'); }
    if (current().kind === 'settings') renderSettings();
  }
  // Settings › Codex CLI: the panel's defaults for new Codex sessions (store.codex), the CLI itself, and Codex's own
  // config.toml (shared with `codex` in a terminal), written through Codex's own writer with a backup; a file changed
  // underneath since it was read is refused (409) and read again.
  const CODEX_CFG = [
    ['model', 'Model', 'The model Codex uses when a session has not picked one (top-level model).', 'text'],
    ['model_reasoning_effort', 'Reasoning effort', 'Codex’s own default effort.', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']],
    ['model_reasoning_summary', 'Reasoning summaries', 'How much of its reasoning Codex summarizes into the transcript.', ['auto', 'concise', 'detailed', 'none']],
    ['model_verbosity', 'Verbosity', 'How long Codex’s replies run (models that take it).', ['low', 'medium', 'high']],
    ['approval_policy', 'Approval policy', 'In a terminal: when Codex asks before running a command. Panel sessions follow their mode (Ask, Auto, Plan, Full access).', ['untrusted', 'on-request', 'on-failure', 'never']],
    ['sandbox_mode', 'Sandbox', 'In a terminal: what commands may touch. Panel sessions follow their mode.', ['read-only', 'workspace-write', 'danger-full-access']],
    ['sandbox_workspace_write.network_access', 'Network in the sandbox', 'Whether sandboxed commands may use the network (panel sessions too).', 'bool'],
    ['web_search', 'Web search', 'Codex’s web search tool.', ['disabled', 'cached', 'live']],
    ['tools.view_image', 'View images', 'Whether Codex may look at image files in the workspace.', 'bool'],
    ['hide_agent_reasoning', 'Hide reasoning', 'Leaves reasoning out of Codex’s event stream (the panel shows none then).', 'bool'],
    ['show_raw_agent_reasoning', 'Raw reasoning', 'Shows the model’s raw reasoning where it provides one.', 'bool'],
    ['file_opener', 'File links open in', 'The editor Codex links cited files to.', ['vscode', 'vscode-insiders', 'windsurf', 'cursor', 'none']],
  ];
  function codexSection() {
    const q = settingsQuery(), c = S.codex, p = c?.prefs || {};
    if (!c) { loadCodex(); return !q.length || matchesQuery('codex cli openai fourth engine', q) ? '<section class="set-group" id="sg-codex"><h2>Codex CLI <small>fourth engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Codex CLI…</div></section>' : ''; }
    const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`codex openai ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="cx-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
    const lg = c.login || {};
    const login = !c.found ? 'Unknown: the Codex CLI was not found.' : lg.loggedIn ? 'Signed in' + (lg.method ? ' with ' + esc(lg.method) : '') + (lg.plan ? ' · ' + esc(lg.plan) + ' plan' : '') + (lg.account ? ' · ' + esc(lg.account) : '') : lg.loggedIn === false ? 'Not signed in. Run <code>codex login</code> in a terminal, then press Re-check.' : 'Could not confirm: ' + esc(lg.error || 'codex login status did not answer');
    const mcpList = S.codexMcp?.servers || (Array.isArray(c.mcp) ? c.mcp : null);
    const mcp = (mcpList?.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.type ? m.type + ' · ' : '')}${esc(m.status || '')}${m.auth && m.auth !== 'unsupported' ? ' · ' + esc(m.auth) : ''}</span> <button type="button" class="btn-reset link" data-act="codexMcpRemove" data-name="${esc(m.name)}" aria-label="Remove MCP server ${esc(m.name)}">Remove</button></li>`).join('') + '</ul>' : 'No MCP servers are configured for Codex CLI.')
      + `<form class="codex-mcp-add" id="codexMcpAdd"><input name="name" aria-label="Server name" placeholder="Name" maxlength="64" pattern="[A-Za-z0-9][\\w.\\-]{0,63}" required spellcheck="false" autocomplete="off"><input name="target" aria-label="Command or URL" placeholder="npx -y @scope/server  or  https://…/mcp" maxlength="1000" required spellcheck="false" autocomplete="off"><button class="btn sm" type="submit" ${!c.found || S.codexMcp?.loading ? 'disabled' : ''}>Add</button></form>`;
    const mcpNames = 'Which MCP servers a Codex CLI session loads. ' + (mcpList || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
    const models = c.models || [], cfg = S.codexCfg || c.config || {}, vals = cfg.values || {}, eff = cfg.effective || {};
    const cfgRow = ([key, name, desc, kind]) => {
      const set = Object.hasOwn(vals, key), cur = set ? vals[key] : undefined, shown = eff[key];
      const def = shown !== undefined && !set ? ` (${String(shown)})` : '';
      const id = 'cfg-' + key.replace(/\W/g, '-'), lab = `aria-labelledby="cx-${id}-name"`, busy = S.codexCfgBusy ? 'disabled' : '';
      let ctl;
      if (kind === 'text') ctl = `<input data-codexcfg="${esc(key)}" ${lab} list="codexModels" value="${esc(set ? String(cur) : '')}" placeholder="${esc(shown !== undefined ? String(shown) : 'Codex default')}" spellcheck="false" autocomplete="off" maxlength="120" ${busy}>`;
      else { const opts = kind === 'bool' ? [['true', 'On'], ['false', 'Off']] : kind.map(v => [v, v]);
        ctl = `<select data-codexcfg="${esc(key)}" data-kind="${kind === 'bool' ? 'bool' : 'str'}" ${lab} ${busy}><option value="" ${set ? '' : 'selected'}>Codex default${esc(def)}</option>${opts.map(([v, l]) => `<option value="${v}" ${set && String(cur) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`; }
      const reset = set ? `<button type="button" class="btn sm ghost" data-act="codexCfgReset" data-key="${esc(key)}" title="Remove ${esc(key)} from config.toml: Codex’s default applies" ${busy}>Reset</button>` : '';
      return row(id, name, `${desc} <code>${esc(key)}</code>`, ctl + reset, 'config.toml config toml ' + key, { changed: set });
    };
    const rows = [
      row('cli', 'Codex CLI', c.found ? `<code class="ellipsis" title="${esc(c.path || '')}">${esc(c.path || '')}</code>${c.version ? ' · ' + esc(c.version) : ''}${c.outdated ? ` · <b>too old</b>: needs ${esc(c.minVersion || '')} or newer (<code>codex update</code>)` : ''}` : 'Codex CLI (<code>codex</code>) not found on PATH or in the usual install folders. Install it (<code>npm install -g @openai/codex</code>) or set CODEX_BIN, then press Re-check.', '<button class="btn sm" data-act="codexRecheck">Re-check</button>', 'cli version path re-check recheck install binary update codex_bin', { changed: false }),
      row('login', 'Sign in', login, '', 'login signed account plan chatgpt api key', { changed: false }),
      row('home', 'Codex home', `<code class="ellipsis" title="${esc(c.home || '')}">${esc(c.home || '~/.codex')}</code> · sessions, config.toml and auth (CODEX_HOME)`, '', 'home codex_home folder sessions', { changed: false }),
      row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-codexpref="defaultEngine" aria-labelledby="cx-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy codex new session', { changed: p.defaultEngine && p.defaultEngine !== 'omp' }),
      row('model', 'Default model', 'The model new Codex CLI sessions start on. Empty: Codex’s own default (config.toml’s model, else the account’s).', `<input data-codexpref="model" aria-labelledby="cx-model-name" list="codexModels" value="${esc(p.model || '')}" placeholder="${esc(codexModelLabel(''))}" spellcheck="false" autocomplete="off" maxlength="120"><datalist id="codexModels">${models.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('')}</datalist>`, 'model gpt ' + models.map(m => m.id).join(' '), { changed: !!p.model }),
      row('effort', 'Default effort', 'Reasoning effort for sessions that have not picked one in their model menu; a level a model does not take becomes the nearest it does.', `<select data-codexpref="effort" aria-labelledby="cx-effort-name"><option value="" ${codexEffortOf(p.effort) ? '' : 'selected'}>Codex’s default</option>${CODEX_EFFORTS.map(e => `<option value="${e}" ${codexEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + CODEX_EFFORTS.join(' '), { changed: !!p.effort }),
      row('mode', 'Default mode', 'What Codex may do without asking: its approval policy and sandbox. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-codexpref="permissionMode" aria-labelledby="cx-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (Auto)</option>${CODEX_MODES.map(([m, l, tip]) => `<option value="${m}" title="${esc(tip)}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals sandbox ' + CODEX_MODES.flat().join(' '), { changed: !!p.permissionMode }),
      row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="codexMcp" ${S.codexMcp?.loading || !c.found ? 'disabled' : ''}>${S.codexMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers codex mcp list add remove', { text: mcpNames }),
    ].join('');
    const cfgRows = c.found ? CODEX_CFG.map(cfgRow).join('') : '';
    const cfgHead = cfgRows ? `<h3 class="set-sub">config.toml <small class="muted"><code class="ellipsis" title="${esc(cfg.file || '')}">${esc(cfg.file || '')}</code>${cfg.exists === false ? ' · not created yet' : ''} · shared with <code>codex</code> in a terminal; each change keeps a copy as config.toml.omp-backup</small></h3>${cfg.invalid ? `<div class="msg err" role="alert">${esc(cfg.invalid)}</div>` : ''}${cfg.note ? `<p class="muted">${esc(cfg.note)}</p>` : ''}` : '';
    if (!rows && !cfgRows) return '';
    return `<section class="set-group" id="sg-codex"><h2>Codex CLI <small>fourth engine · <code>codex</code> CLI</small></h2>${rows}${cfgHead}${cfgRows}</section>`;
  }
  async function saveCodexPref(key, value) {
    if (key === 'model' && value && !CODEX_MODEL_RE.test(value)) { toast('Invalid Codex model id.', 'err'); renderSettings(); return; }
    try { const p = await api('/codex/prefs', { [key]: value }); S.codex = { ...S.codex, prefs: p }; if (key === 'defaultEngine') { if (S.claude?.prefs) S.claude.prefs.defaultEngine = p.defaultEngine; if (S.agy?.prefs) S.agy.prefs.defaultEngine = p.defaultEngine; } toast('Saved Codex CLI settings'); }
    catch (e) { toast(e.message, 'err'); }
    renderSettings();
  }
  // One config.toml key: a value, or null to remove it (Codex's default). Refused when the file changed since it was read.
  async function saveCodexConfig(key, value) {
    const cfg = S.codexCfg || S.codex?.config;
    if (!cfg?.base && cfg?.base !== '') { toast('Reload Settings: config.toml was not read yet.', 'err'); return; }
    if (key === 'model' && value !== null && !CODEX_MODEL_RE.test(value)) { toast('Invalid model id.', 'err'); renderSettings(); return; }
    S.codexCfgBusy = true; renderSettings();
    try { S.codexCfg = await api('/codex/settings', { base: cfg.base, set: { [key]: value } }, { timeout: 30000 }); toast(value === null ? `Reset ${key} to Codex’s default` : `Saved ${key} in config.toml`); }
    catch (e) { toast(e.message, 'err'); if (/changed since/i.test(e.message)) S.codexCfg = await api('/codex/settings').catch(() => S.codexCfg); }
    finally { S.codexCfgBusy = false; if (current().kind === 'settings') renderSettings(); }
  }
  async function checkCodexMcp() {
    S.codexMcp = { ...S.codexMcp, loading: true }; renderSettings();
    try { S.codexMcp = await api('/codex/mcp', undefined, { timeout: 100000 }); } catch (e) { S.codexMcp = null; toast(e.message, 'err'); }
    if (current().kind === 'settings') renderSettings();
  }
  async function codexMcpChange(body) {
    S.codexMcp = { ...S.codexMcp, loading: true }; renderSettings();
    try { S.codexMcp = await api('/codex/mcp', body, { timeout: 100000 }); toast(body.action === 'add' ? `Added MCP server ${body.name}` : `Removed MCP server ${body.name}`); }
    catch (e) { S.codexMcp = { ...S.codexMcp, loading: false }; toast(e.message, 'err'); }
    if (current().kind === 'settings') renderSettings();
  }
  async function continueEngine(s, engine) {
    const text = engine === 'omp' ? 'Continue this conversation in OMP? Its transcript is imported into OMP’s history and the next message runs on OMP.'
      : engine === 'agy' ? 'Continue this conversation in Antigravity CLI? The next message starts an Antigravity CLI session from a summary of this one.'
      : engine === 'codex' ? 'Continue this conversation in Codex CLI? The next message starts a Codex CLI thread from a summary of this one.'
      : 'Continue this conversation in Claude Code? The next message starts a Claude Code session from a summary of this one.';
    if (!confirm(text)) return;
    try { await api(engine === 'omp' ? '/sessions/continue-omp' : engine === 'agy' ? '/sessions/continue-agy' : engine === 'codex' ? '/sessions/continue-codex' : '/sessions/continue-claude', { id: s.id }, { timeout: 150000 }); await refresh(); refreshNative(); toast(engine === 'omp' ? 'Continues in OMP' : engine === 'agy' ? 'Continues in Antigravity CLI' : engine === 'codex' ? 'Continues in Codex CLI' : 'Continues in Claude Code'); }
    catch (e) { toast(e.message, 'err'); }
  }
  const menuGroup = (label, items) => `<details class="menu-group" data-key="mg:${label}"><summary>${label}</summary>${items}</details>`;
  function phonePlanItem(s) {
    const mode = s.planMode, supported = mode?.available === true;
    const plan = (supported || s._planSupported === true && mode?.available !== false) && s._planSupported !== false && mode?.available !== false;
    const busy = S.planBusy.has(s.id) || ['running', 'queued'].includes(s.status) || s._task || s._bash;
    const on = supported && !!mode.enabled;
    return plan ? `<button class="phone-only" data-plan-toggle="${esc(s.id)}" aria-pressed="${on}" title="Toggle native plan mode (Alt+Shift+P)" ${busy ? 'disabled' : ''}><span class="check" aria-hidden="true">${on ? '✓' : ''}</span>Plan mode (read-only planning)</button>` : '';
  }
  // The session's cost with what its subagents cost (subagentCost, companion/history.mjs: their transcripts, nested ones
  // included). Claude Code sessions have none: their turn cost already covers their subagents.
  function sessionCostMeta(s) {
    const own = s.cost > 0 ? s.cost : 0, subs = s.subagentCost > 0 ? s.subagentCost : 0;
    const tip = subs ? `Session cost: ${usd4(own)} for this session + ${usd4(subs)} for its subagents` : 'Session cost';
    return `<span title="${esc(tip)}">${usd4(own + subs)}</span>`;
  }
  function renderTopbarSession(s) {
    const p = projectOf(s), cc = isClaude(s), ag = isAgy(s), cx = isCodex(s), live = cliLiveOfSession(s);
    const asking = s.uiRequests?.length > 0;
    const state = asking ? '<span class="pill ask">Waiting for answer</span>' : `<span class="pill ${s.status}">${s.status === 'running' ? '<span class="spinner" style="width:10px;height:10px"></span>' : ''}${esc(STATUS[s.status] || s.status)}</span>`;
    const extra = [
      state,
      live ? liveBadge(live, true) : '',
      live?.conflict && (s.status === 'running' || s.status === 'queued') ? `<button type="button" class="btn-reset pill error" data-act="abort" title="${cc ? 'Claude Code' : ag ? 'Antigravity CLI' : cx ? 'Codex CLI' : 'OMP'} runs this session here and in a terminal at once, so its transcript can fork. Stop the turn here.">Open here and in a terminal: may fork · Stop here</button>` : '',
      s.branch && s.branch !== 'workspace' ? `<span${isCopyS(s) ? ` title="${esc('Folder copy of ' + (s.copyOf || p?.path || 'the project folder') + ' at ' + s.cwd)}"` : ''}>⎇ ${esc(s.branch)}${s.isolated ? isCopyS(s) ? ' (copy)' : ' (worktree)' : ''}</span>` : '',
      s.copying ? `<button type="button" class="btn-reset pill" data-act="copyCancel" title="Stop copying the folder and remove this session">Copying the folder · Cancel</button>` : '',
      cc ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Claude model and effort"><span aria-hidden="true">◆</span> ${esc(claudeModelLabelFull(s.claudeModel || s.model, s.thinkingChoice))}</button>`
      : ag ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Antigravity model and effort"><span aria-hidden="true">◆</span> ${esc(agyModelLabelFull(s.agyModel || s.model, s.thinkingChoice))}</button>`
      : cx ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Codex model and reasoning effort"><span aria-hidden="true">◆</span> ${esc(codexModelLabelFull(s.codexModel || s.model, s.thinkingChoice))}</button><button type="button" class="btn-reset pill${codexMode(s) === 'bypassPermissions' ? ' error' : ''}" data-act="permMode" title="${esc((CODEX_MODES.find(x => x[0] === codexMode(s)) || [])[2] || '')} · Shift+Tab cycles">${esc(codexModeLabel(codexMode(s)))}</button>`
      : sessionModel(s) ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change model"><span aria-hidden="true">◆</span> ${esc(modelLabel(sessionModel(s), s.thinking))}</button>` : '',
      // A cost shows with or without a token count: some engines report what a turn cost but not its tokens.
      s.tokens || s.cost > 0 || s.subagentCost > 0 || s.advisor?.cost > 0 ? `<span class="meta-usage">${[s.tokens ? fmtTokens(s.tokens) + ' tokens' : '', s.cost > 0 || s.subagentCost > 0 || s.advisor?.cost > 0 ? sessionCostMeta(s) : ''].filter(Boolean).join(' · ')}${s.advisor?.cost > 0 ? ` + <span title="Advisor cost">${usd4(s.advisor.cost)}</span>` : ''}</span>` : '',
      contextMeta(s.contextTokens, s.contextWindow || modelInfo(sessionModel(s))?.contextWindow, s.contextPercent),
      (cc || ag || cx) && s._turnCost > 0 ? `<span title="Cost of the last turn${cx ? ' (Codex’s own estimate)' : ''}">turn ${usd4(s._turnCost)}</span>` : '',
      cx ? codexRatePill(s) + codexDiagPill(s) : cc || ag ? '' : ompWarnPill(s),
      s.fast?.active ? '<span class="pill" title="Fast mode is active">⚡ Fast</span>' : '',
      s.goal?.objective ? `<span class="goal" title="${esc(`Goal (${s.goal.status}): ${s.goal.objective}`)}">🎯 ${esc(s.goal.objective.slice(0, 60))}</span>` : '',
      offlinePill(), autoShutdownPill(), workTime(s),
    ].join('');
    const usage = `<button class="btn sm ghost" data-act="usage" title="Live provider quota for the selected model" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>`;
    const btn = [changesButton(s.messages || [], 's:' + s.id)];
    const side = sideButton();
    if (!phone()) btn.push(side, usage);
    const meta = metaHtml(p?.path || s.cwd, extra);
    const engine = cc ? claudeBadge() : ag ? agyBadge() : cx ? codexBadge() : ompBadge();
    const summary = phone() ? `<div class="session-state">${engine}${offlinePill() || state}${s.planMode?.enabled ? '<span>Read-only plan</span>' : ''}</div>` : meta;
    if (live) btn.unshift(takeoverButton(live));
    // Phones have Mark done under the thumb: in the empty composer, and first in this menu while a draft holds that place.
    const done = completable(s);
    if (done && !phone()) btn.push(`<button class="btn sm${s.status === 'review' ? ' primary' : ''}" data-act="complete" aria-label="Mark done">✓ <span class="lbl">Mark done</span></button>`);
    const idle = s.status !== 'running' && s.status !== 'queued';
    const pref = (key, on, label, yes = true, no = false) => `<button data-pref="${key}" data-value="${esc(JSON.stringify(on ? no : yes))}" aria-pressed="${!!on}"><span class="check" aria-hidden="true">${on ? '✓' : ''}</span>${esc(label)}</button>`;
    // Stop lives in the composer (■) while a turn runs; the menu keeps it too, so the bar spends no room on a duplicate.
    // What is used often stays in the open; the rest folds into named groups. <!--mode--> and <!--resume--> are filled per engine.
    const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="title-line">${phone() ? '' : engine}<h1 title="${esc(s.title)}">${esc(s.title)}</h1></div>${summary}</div>
      <div class="actions">${btn.join('')}
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${idle ? '' : '<button class="danger" data-act="abort">■ Stop the current turn</button>'}
          ${phone() && done ? '<button data-act="complete">✓ Mark done</button>' : ''}
          <button data-act="rename">Rename session…</button>
          <button data-act="lastReply">Copy last reply</button>
          <button data-act="btwOpen">Ask a side question (/btw)…</button>
          <button data-act="newHere">New session in this folder</button>
          ${phone() ? `${side ? '<button data-act="side">Background tasks and advisors</button>' : ''}<button data-act="usage" aria-haspopup="dialog">Provider usage</button>${s.planMode?.enabled ? `<button data-plan-review="${esc(s.id)}" ${S.planBusy.has(s.id) || !idle || s._task || s._bash ? 'disabled' : ''}>Reopen plan review</button>` : ''}` : ''}${phonePlanItem(s)}
          ${phone() ? `<div class="session-details">${meta}</div>` : '<div class="menu-sep"></div>'}
          <!--mode-->
          ${menuGroup('Conversation', `
          ${idle ? '<button data-act="compact">Compact context…</button>' : ''}
          <button data-act="tree">Session tree…</button>
          ${idle && hasPrompt(s) ? '<button data-act="editLast">Edit last message…</button><button data-act="regenerate">Regenerate last reply</button>' : ''}
          ${idle ? '<button data-act="branch">Branch from an earlier message…</button><button data-act="handoff">Hand off to a fresh session…</button><button data-act="newSession">Start a fresh OMP session (/new)…</button><button data-act="switchSession">Switch to another saved session…</button>' : ''}
          ${voiceAvailable(s) ? `<button data-act="voice" data-voice="${s._live ? 'stop' : 'start'}">${s._live ? 'End live voice call' : 'Start live voice on the companion computer'} (/live)</button>` : ''}`)}
          ${menuGroup('Folder and git', `
          <button data-act="commit">Commit changes in this folder…</button>
          <button data-act="gitHistory">Branch &amp; recent commits</button>
          ${isCopyS(s) ? '<button data-act="worktree">Finish copy (apply, delete)…</button>' : s.isolated && s.branch?.startsWith('omp-web/') ? '<button data-act="worktree">Finish worktree (merge, push, delete)…</button>' : ''}
          <button data-act="terminal" data-path="${esc(s.cwd)}">Open terminal in this folder</button>
          <button data-copy-text="${esc(s.cwd)}">Copy working directory</button>`)}
          ${menuGroup('Continue elsewhere', `<!--resume-->
          ${cc || ag || cx ? '' : (live ? takeoverItems(live) : s.sessionFile ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
            + (idle && s.provider === 'anthropic' && hasPrompt(s) ? '<button data-act="continueClaude">Continue in Claude Code…</button>' : '')
            + (idle && hasPrompt(s) ? '<button data-act="continueAgy">Continue in Antigravity CLI…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : '')}
          ${s.sessionFile ? `<button data-copy-text="omp --resume &quot;${esc(s.sessionFile)}&quot;">Copy terminal resume command</button><button data-copy-text="${esc(s.sessionFile)}">Copy OMP session file path</button>` : ''}`)}
          ${menuGroup('Share and stats', `
          <button data-act="export">Export as HTML</button>
          ${s.sessionFile ? '<button data-act="share">Share session…</button>' : ''}
          <button data-act="stats">Session stats</button>`)}
          ${menuGroup('Model and options', `
          <button data-act="cycleModel">Next model (OMP cycle)</button>
          <button data-act="cycleThinking">Next thinking level</button>
          ${idle ? `<button data-act="launch">Launch options…${launchCount(s.launch) ? ` <small>${launchCount(s.launch)} set</small>` : ''}</button>` : ''}
          ${pref('fast', s.fast?.enabled, 'Fast mode')}
          ${pref('autoCompaction', s.autoCompaction !== false, 'Auto-compact when context is full')}
          ${pref('autoRetry', s.prefs?.autoRetry !== false, 'Retry failed requests automatically')}
          ${pref('steeringMode', s.modes?.steering === 'all', 'Deliver all steers at once', 'all', 'one-at-a-time')}
          ${pref('followUpMode', (s.modes?.followUp || s.prefs?.followUpMode) === 'all', 'Send all queued follow-ups together', 'all', 'one-at-a-time')}
          ${pref('interruptMode', s.modes?.interrupt === 'wait', 'Hold steers until the turn ends', 'wait', 'immediate')}
          ${s._slow?.supported ? pref('slowMode', s._slow.enabled, s._slow.scope === 'global' ? 'Slow mode: continue at low priority after the Claude session limit (all sessions)' : 'Slow mode: flex service tier') : ''}
          ${s._cacheWarming ? [['off', 'Cache warming off'], ['streaming', 'Cache warming while tools run'], ['idle', 'Cache warming, also while idle']].map(([m, label]) => `<button data-pref="cacheWarming" data-value="${esc(JSON.stringify(m))}" aria-pressed="${s._cacheWarming === m}"><span class="check" aria-hidden="true">${s._cacheWarming === m ? '✓' : ''}</span>${esc(label)}</button>`).join('') : ''}`)}
          ${menuGroup('Display', `
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          <button class="phone-only" data-act="compactPref" aria-pressed="${S.compactComposer}"><span class="check" aria-hidden="true">${S.compactComposer ? '✓' : ''}</span>Shrink the composer while OMP works</button>
          <button class="phone-only" data-act="mathSize" aria-haspopup="dialog" aria-controls="mathSize">Formula size…</button>`)}
          ${menuGroup('Accounts, updates and PC', `
          <button data-act="login">Log in to a provider…</button>
          <button data-act="accounts">Choose provider accounts…</button>
          ${S.store?.canAppUpdate ? '<button data-act="appUpdate">Check for updates and update</button>' : ''}
          ${S.store?.canRestart ? '<button data-act="restartCompanion">Restart companion…</button>' : ''}
          ${S.store?.canRestart ? `<button data-act="autoRestart" aria-pressed="${!!S.store?.autoRestart?.on}"><span class="check" aria-hidden="true">${S.store?.autoRestart?.on ? '✓' : ''}</span>Restart companion when all work is done</button>` : ''}
          ${S.store?.sessionHost && !S.store.sessionHost.fixed ? `<button data-act="sessionHost" aria-pressed="${!!S.store.sessionHost.on}"><span class="check" aria-hidden="true">${S.store.sessionHost.on ? '✓' : ''}</span>Keep sessions running during a restart</button>` : ''}
          <button class="danger" data-act="shutdownPc">Shut down PC…</button>
          <button class="danger" data-act="autoShutdown" aria-pressed="${!!S.store?.autoShutdown?.on}"><span class="check" aria-hidden="true">${S.store?.autoShutdown?.on ? '✓' : ''}</span>Shut down PC when all work is done</button>`)}
          ${idle ? '<div class="menu-sep"></div><button class="danger" data-act="hide">Remove from panel</button>' : ''}
        </div></div>
      </div>`;
    // An engine that lacks everything in a group shows no empty group.
    setIfChanged($('#topbar'), (cc ? claudeMenu(html, s, idle) : ag ? agyMenu(html, s, idle) : cx ? codexMenu(html, s, idle) : html).replace(/<!--\w+-->/g, '').replace(/<details class="menu-group"[^>]*><summary>[^<]*<\/summary>\s*<\/details>/g, ''));
  }
  // A fork's parent (OMP's resume list shows "Forked from"), a link to it when it is in the history list.
  const forkedFrom = n => {
    if (!n?.parent) return '';
    const label = 'Forked from ' + (n.parentTitle || base(n.parent)), p = S.native.find(x => norm(x.file) === norm(n.parent));
    return p ? `<a class="fork" href="${esc(itemHash('f:' + p.file))}" title="${esc(p.file)}">${esc(label)}</a>` : `<span class="fork" title="${esc(n.parent)}">${esc(label)}</span>`;
  };
  function renderTopbarNative(n, pv, file) {
    if (claudeRow(n) || pv?.engine === 'claude') {
      const title = n?.title || pv?.title || 'Claude Code session', cwd = n?.cwd || pv?.cwd || '', id = n?.id || pv?.id || '', count = n?.messages ?? pv?.messages?.length;
      const resume = id ? `cd "${cwd}" && claude --resume=${id}` : '', live = cliLiveOf(id);
      const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="title-line">${claudeBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) + (live.name ? `<span title="The terminal session's name">In terminal: ${esc(live.name)}</span>` : '') : '<span class="pill">Claude Code history</span>'}${n?.model ? `<span>◆ ${esc(claudeModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-model="${esc(n?.model || '')}" title="Claude Code's quota windows, then OMP's anthropic report" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Claude Code (add to panel)'}</button>
          <button data-act="claudeImport">Import into OMP history</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (claude --resume)</button>` : ''}
          <button data-copy-text="${esc(cwd)}">Copy working directory</button>
          <button data-copy-text="${esc(file)}">Copy Claude Code transcript path</button>
        </div></div>
      </div>`;
      setIfChanged($('#topbar'), html);
      return;
    }
    if (agyRow(n) || pv?.engine === 'agy') {
      const title = n?.title || pv?.title || 'Antigravity CLI session', cwd = n?.cwd || pv?.cwd || '', id = n?.id || n?.agySessionId || pv?.id || pv?.agySessionId || '', count = n?.messages ?? pv?.messages?.length;
      const resume = id ? `cd "${cwd}" && agy --resume=${id}` : '', live = agyLiveOf(id);
      const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="title-line">${agyBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) + (live.name ? `<span title="The terminal session's name">In terminal: ${esc(live.name)}</span>` : '') : '<span class="pill">Antigravity CLI history</span>'}${n?.model ? `<span>◆ ${esc(agyModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-engine="agy" data-model="${esc(n?.model || '')}" title="Antigravity CLI quotas" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Antigravity CLI (add to panel)'}</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (agy --resume)</button>` : ''}
          ${cwd ? `<button data-copy-text="${esc(cwd)}">Copy working directory</button>` : ''}
          ${id ? `<button data-copy-text="${esc(id)}">Copy Antigravity session ID</button>` : ''}
        </div></div>
      </div>`;
      setIfChanged($('#topbar'), html);
      return;
    }
    if (codexRow(n) || pv?.engine === 'codex') {
      const title = n?.title || pv?.title || 'Codex CLI session', cwd = n?.cwd || pv?.cwd || '', id = codexIdOfRow(n) || pv?.codexThreadId || pv?.id || '', count = n?.messages ?? pv?.messages?.length;
      const resume = id ? `cd "${cwd}" && codex resume ${id}` : '', live = codexLiveOf(id);
      const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="title-line">${codexBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) : '<span class="pill">Codex CLI history</span>'}${n?.model ? `<span>◆ ${esc(codexModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-engine="codex" data-model="${esc(n?.model || '')}" title="Codex CLI's 5-hour and weekly limits" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Codex CLI (add to panel)'}</button>
          <button data-act="codexImport">Import into OMP history</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (codex resume)</button>` : ''}
          ${cwd ? `<button data-copy-text="${esc(cwd)}">Copy working directory</button>` : ''}
          ${id ? `<button data-copy-text="${esc(id)}">Copy Codex thread ID</button>` : ''}
          <button data-copy-text="${esc(file)}">Copy Codex rollout path</button>
        </div></div>
      </div>`;
      setIfChanged($('#topbar'), html);
      return;
    }
    const title = n?.title || pv?.title || 'OMP session';
    const cwd = n?.cwd || pv?.cwd || '', live = ompLiveOf(file);
    const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="title-line">${ompBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) : '<span class="pill">OMP history</span>'}${forkedFrom(n)}${n?.model ? `<span>◆ ${esc(modelLabel(n.model, n.thinking))}</span>` : ''}${contextMeta(pv?.contextTokens, modelInfo(n?.model || pv?.model)?.contextWindow)}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Add to panel without a message'}</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          <button data-copy-text="${esc(cwd)}">Copy working directory</button>
          <button data-copy-text="${esc(file)}">Copy OMP session file path</button>
          <button data-copy-text="omp --resume &quot;${esc(file)}&quot;">Copy terminal resume command</button>
        </div></div>
      </div>`;
    setIfChanged($('#topbar'), html);
  }
  // Polls fail silently; phone users never see the sidebar dot, so say it in the view's meta line.
  const offlinePill = () => S.online === false ? '<span class="pill error">Offline — retrying</span>' : S.role === 'read' ? '<span class="pill">Read-only</span>' : '';
  // "Shut down PC when all work is done" or "Restart companion when all work is done" (never both) while armed: in the view's meta line (phones) and the sidebar; clicking cancels it.
  const workLeft = () => (S.store?.sessions || []).filter(isWorking).length;
  function autoShutdownPill() {
    const a = S.store?.autoShutdown, r = S.store?.autoRestart;
    if (r?.firing) return '<span class="pill queued">Restarting the companion…</span>';
    if (r?.on) return '<button type="button" class="btn-reset pill queued" data-act="autoRestartOff" title="Cancel the automatic restart">Companion restarts when work is done ✕</button>';
    if (a?.firing) return '<span class="pill error">Shutting down the PC…</span>';
    return a?.on ? `<button type="button" class="btn-reset pill queued" data-act="autoShutdownOff" title="Cancel the automatic shutdown">PC shuts down when work is done ✕</button>` : '';
  }
  let autoShutdownSeen = null; try { autoShutdownSeen = localStorage.getItem('omp-auto-shutdown-error'); } catch {}
  let autoRestartSeen = null; try { autoRestartSeen = localStorage.getItem('omp-auto-restart-error'); } catch {}
  function renderAutoShutdown() {
    const a = S.store?.autoShutdown, r = S.store?.autoRestart, el = $('#autoShutdown'), n = workLeft();
    // A refused automatic shutdown is reported once per browser, like the toast of a refused Shut down PC.
    if (a?.error && a.error.at !== autoShutdownSeen) { autoShutdownSeen = a.error.at; try { localStorage.setItem('omp-auto-shutdown-error', a.error.at); } catch {} toast(a.error.message, 'err'); }
    if (r?.error && r.error.at !== autoRestartSeen) { autoRestartSeen = r.error.at; try { localStorage.setItem('omp-auto-restart-error', r.error.at); } catch {} toast('The companion could not restart: ' + r.error.message, 'err'); }
    if (!el) return;
    const restarting = !!(r?.on || r?.firing), left = n ? ` · ${n} ${n === 1 ? 'session' : 'sessions'} working` : '';
    el.classList.toggle('restart', restarting);
    setIfChanged(el, r?.firing ? '<span>Restarting the companion…</span>'
      : r?.on ? `<span title="Waits until no session is running or queued and no live call, compaction, handoff or shell command is in progress.">Companion restarts when all work is done${left}</span><button type="button" class="link" data-act="autoRestartOff">Cancel</button>`
      : a?.firing ? '<span>Shutting down the PC…</span>'
      : a?.on ? `<span title="Waits until no session is running or queued and no live call, compaction, handoff or shell command is in progress. Queued messages of a stopped session wait for your next message and don't hold it.">PC shuts down when all work is done${left}</span><button type="button" class="link" data-act="autoShutdownOff">Cancel</button>` : '');
    el.hidden = !a?.on && !a?.firing && !restarting;
  }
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
  function setIfChanged(el, html) {
    if (el._html === html) return;
    const active = document.activeElement;
    const sel = (active?.tagName === 'SELECT' && el.contains(active) ? active : null) || el.querySelector('select.enhance-mode[data-enhmode]');
    if (sel && patchAroundSelect(el, sel, html)) { el._html = html; return; }
    const open = el.querySelector('.menu.open'), top = open?.querySelector('.menu-pop')?.scrollTop;
    swapHtml(el, html); el._html = html;
    const menu = open && el.querySelector('.menu');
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
  function setKeyed(el, parts) {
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
  const touched = new Set();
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
  function keepFocus(root, render) {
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
  function swapHtml(el, html) {
    const keep = uiState(el, false);
    keepFocus(el, () => { el.innerHTML = html; });
    restoreUi(el, keep);
  }

  // ---------- activity: tool calls and thinking ----------
  // Legacy server records look like "name  {args}" or "Done · name  output" / "Error · name  output".
  function parseTool(text) {
    const m = text.match(/^(Done|Error) · (\S+)\s{2}([\s\S]*)$/);
    if (m) return { kind: 'result', ok: m[1] === 'Done', name: m[2], body: m[3] };
    const i = text.indexOf('  ');
    return { kind: 'call', name: i > 0 ? text.slice(0, i) : text, body: i > 0 ? text.slice(i + 2) : '' };
  }
  const baseName = p => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
  const line1 = x => String(x || '').split('\n')[0];
  // One-line past-tense description of a tool call: k = summary bucket, v = verb, b = bold object, d = plain detail, c = code detail.
  function toolLine(t, a) {
    const n = t.name;
    if (!a && (n === 'bash' || n === 'task')) a = clippedArgs(t.args);
    const p = a && (a.path || a.file_path || a.file || a.filePath), files = realFiles(t);
    if (n === 'read' && p) return { k: 'read', v: 'Read', b: baseName(p).replace(/:.*$/, ''), keys: [String(p).replace(/(?<=[^\\/]):[^\\/]*$/, '')] };
    if (n === 'delete' && p) return { k: 'edit', v: 'Deleted', b: baseName(p), keys: [p] };
    if (n === 'move' && p) return { k: 'edit', v: 'Moved', b: baseName(p), d: a.to ? '→ ' + baseName(a.to) : '', keys: [p] };
    if (files.length) {
      // One verb for what the call did to every file it touched: created, wrote over, deleted or edited.
      const ops = new Set(files.map(f => f.op === 'create' ? 'Created' : f.op === 'write' ? 'Wrote' : f.op === 'delete' ? 'Deleted' : 'Edited'));
      return { k: 'edit', v: ops.size === 1 ? [...ops][0] : 'Edited', b: [...new Set(files.map(f => baseName(f.path)))].join(', '), keys: files.map(f => f.path) };
    }
    // An edit or write with no diff yet (running) or none at all (failed) still names its file.
    if ((n === 'edit' || n === 'write') && p) return { k: 'other', v: n === 'edit' ? 'Edit' : 'Write', b: baseName(p), name: n };
    if (['grep', 'glob', 'find'].includes(n)) {
      const what = line1(a?.pattern || a?.query), where = (a?.path && what) ? ' in ' + shortPath(a.path) : '';
      return { k: 'search', v: n === 'find' && !what ? 'Listed' : 'Searched', d: (what || line1(a?.path && shortPath(a.path))) + where };
    }
    if (n === 'web_search') return { k: 'web', v: 'Searched the web for', d: line1(a?.query) };
    if (n === 'bash') return { k: 'run', v: 'Ran', c: line1(a?.command) };
    if (n === 'eval') return { k: 'run', v: 'Ran code', d: t.intent };
    if (n === 'task') return { k: 'task', v: 'Delegated', b: keyArg(n, a) || 'a task' };
    const verb = { todo: 'Updated the plan', write: 'Wrote', ask: 'Asked', fetch: 'Fetched', web_fetch: 'Fetched', wait: 'Waited' }[n];
    return verb ? { k: 'other', v: verb, d: t.intent || keyArg(n, a), name: n } : { k: 'other', v: 'Used', b: n, d: t.intent || keyArg(n, a), name: n };
  }
  const plural = (n, one, many) => n === 1 ? one : `${n} ${many}`;
  function groupPhrase(lines) {
    const by = new Map();
    for (const l of lines) { if (!by.has(l.k)) by.set(l.k, []); by.get(l.k).push(l); }
    const uniq = ls => new Set(ls.flatMap(l => l.keys)).size;
    const text = [...by].map(([k, ls]) => ({
      think: 'thought',
      search: 'searched code',
      web: 'searched the web',
      read: `read ${plural(uniq(ls), '1 file', 'files')}`,
      edit: `edited ${plural(uniq(ls), '1 file', 'files')}`,
      run: `ran ${plural(ls.length, 'a command', 'commands')}`,
      task: `delegated ${plural(ls.length, 'a task', 'tasks')}`,
      other: `used ${[...new Set(ls.map(l => l.name))].join(', ')}`,
    })[k]).join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  const fmtMs = ms => {
    if (!ms && ms !== 0) return '';
    if (ms < 1000) return ms + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + 's';
    const seconds = Math.round(ms / 1000), hours = Math.floor(seconds / 3600);
    return (hours ? hours + 'h ' : '') + Math.floor(seconds % 3600 / 60) + 'm ' + seconds % 60 + 's';
  };
  const argsCache = new Map();
  const parseArgs = s => { if (s && typeof s === 'object') return s; return memo(argsCache, String(s), () => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; } }); };
  // The server clips args at 6,000 chars, which leaves invalid JSON: recover the bash command and task names for the summary and subagent buttons.
  const jsonStr = s => { try { return JSON.parse('"' + s.replace(/\\(u[\da-fA-F]{0,3})?$/, '') + '"'); } catch { return s; } };
  function clippedArgs(s) {
    if (typeof s !== 'string') return null;
    const cmd = s.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)/);
    const names = [...s.matchAll(/"name"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(m => ({ name: jsonStr(m[1]) }));
    return cmd || names.length ? { ...(cmd ? { command: jsonStr(cmd[1]) } : {}), ...(names.length ? { tasks: names } : {}) } : null;
  }
  // callId: the tool call that started them (a Claude Code subagent is known by it, not by a name).
  const subtasks = (v, callId = '') => `<div class="subtasks">${v.map(x => `<div class="subtask"><div><b>${esc(x?.name || x?.id || 'task')}</b>${x?.description ? ` <span class="muted">${esc(x.description)}</span>` : ''}</div><button class="btn sm ghost" data-subname="${esc(x?.name || '')}" data-subcall="${esc(callId)}">Open subagent →</button></div>`).join('')}</div>`;
  const shortPath = p => { const parts = String(p).split(/[\\/]/).filter(Boolean); return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : String(p); };
  function keyArg(name, a) {
    if (!a) return '';
    const p = a.path || a.file_path || a.file || a.filePath;
    if (p) return shortPath(p);
    if (typeof a.command === 'string') return a.command.split('\n')[0];
    if (Array.isArray(a.tasks)) return a.tasks.map(t => t?.name).filter(Boolean).join(', ');
    for (const k of ['pattern', 'query', 'url', 'glob', 'code', 'op', 'id']) if (typeof a[k] === 'string') return a[k].split('\n')[0];
    return '';
  }
  const extLang = p => (String(p || '').match(/\.(\w+)$/) || [])[1] || '';
  const looksDiff = s => /^(@@|[-+]{3} |\*\*\* Begin Patch)/m.test(s) && /^[-+]/m.test(s);
  function codeBox(label, code, lang, extra = '') {
    return `<div class="codeblock"><div class="bar"><span>${esc(label)}</span>${extra}<button class="copy" data-copy>Copy</button></div><pre><code>${highlight(code, lang)}</code></pre></div>`;
  }
  function toolBody(t, a) {
    const out = [];
    const files = realFiles(t);
    for (const f of files) out.push(fileDiff(f));
    if (a) {
      const small = [];
      for (const [k, v] of Object.entries(a)) {
        if (k === 'i' || k === 'intent' || v === undefined || v === '') continue;
        if (files.length && (k === 'content' || (t.name === 'edit' && typeof v === 'string' && v.includes('\n')))) { out.push(`<details class="raw"><summary>Raw ${esc(k)}</summary>${codeBox(k, v, looksDiff(v) ? 'diff' : '')}</details>`); continue; }
        if (files.length && (k === 'path' || k === 'file_path')) continue;
        if (k === 'command' && typeof v === 'string') { out.push(codeBox(t.name === 'eval' ? 'code' : 'command', v, t.name === 'bash' ? 'bash' : '', a.async ? '<span class="tag">background</span>' : '')); continue; }
        if (k === 'tasks' && Array.isArray(v)) { out.push(subtasks(v, t.callId)); continue; }
        if (typeof v === 'string' && (v.includes('\n') || v.length > 120)) {
          const lang = /diff|patch/i.test(k) || looksDiff(v) || (t.name === 'edit' && /^[-+]/m.test(v)) ? 'diff' : extLang(a.path || a.file_path);
          out.push(codeBox(k, v, lang));
          continue;
        }
        if (v && typeof v === 'object') { out.push(codeBox(k, JSON.stringify(v, null, 2), 'json')); continue; }
        // File paths open in the editor; "src/x.ts:40-60" (read's range syntax) opens at line 40.
        if (typeof v === 'string' && /^(path|file_path|file|filePath)$/.test(k) && v && !/^[a-z][\w+.-]+:\/\//i.test(v)) { const m = v.match(/(?<=[^\\/]):([^\\/]*)$/), p = m && !/^[a-z]$/i.test(v.slice(0, m.index)) ? v.slice(0, m.index) : v; small.push(`<span><i>${esc(k)}</i> ${openLink(p, p === v ? '' : +(m[1].match(/\d+/)?.[0] || 0) || '', esc(v))}</span>`); continue; }
        small.push(`<span><i>${esc(k)}</i> ${esc(String(v))}</span>`);
      }
      if (small.length) out.unshift(`<div class="kv">${small.join('')}</div>`);
    } else if (t.args && t.args !== '{}') {
      out.push(codeBox('arguments', t.args, 'json'));
      const c = t.name === 'task' && clippedArgs(t.args);
      if (c?.tasks) out.push(subtasks(c.tasks, t.callId));
    }
    if (t.images?.length || t.imageIssue) out.push(toolImagesHtml(t, a));
    if (t.result && !(files.length && t.status !== 'error')) out.push(`<div class="result ${t.status === 'error' ? 'bad' : ''}"><div class="bar"><span>${t.status === 'error' ? 'Error' : 'Output'}</span></div><pre>${looksDiff(t.result) ? highlight(t.result, 'diff') : esc(t.result)}</pre></div>`);
    if (t.result && files.length && t.status !== 'error') out.push(`<details class="raw"><summary>Tool output</summary><pre class="fd-raw">${esc(t.result)}</pre></details>`);
    return out.join('') || '<div class="muted" style="padding:4px 0">No details.</div>';
  }
  // ---------- tool-result images ----------
  // A card's images (an image read, or any tool whose output carried images; the companion stores them by ID): each with
  // its name, pixel size and file size, full size in the lightbox on click, and for a read an Open file action. A card whose
  // image can't be shown (too large, an SVG, the file gone) says why instead (t.imageIssue).
  const fmtBytes = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
  const imageMeta = (w, h, size) => [w && h ? `${w} × ${h}` : '', size ? fmtBytes(size) : ''].filter(Boolean).join(' · ');
  // The file a read named, without read's line-range suffix: what Open file opens.
  const readFile = (t, a) => { const p = t.name === 'read' && a && (a.path || a.file_path || a.file || a.filePath); return typeof p === 'string' && p && !/^[a-z][\w+.-]+:\/\//i.test(p) ? p.replace(/(?<=[^\\/]):\d+(?:-\d*)?$/, '') : ''; };
  const IMAGE_ICON = '<svg class="ti-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor"/><circle cx="5.5" cy="6.5" r="1.3" fill="currentColor"/><path d="M2 12l4-4 3 3 2-2 3 3" fill="none" stroke="currentColor" stroke-linejoin="round"/></svg>';
  function toolImagesHtml(t, a) {
    const file = readFile(t, a), open = file ? openLink(file, '', 'Open file', 'ti-open-file') : '';
    if (!t.images?.length) return `<div class="tool-image-issue" role="note">${IMAGE_ICON}<span class="ti-why">${esc(t.imageIssue)}</span>${open}</div>`;
    const many = t.images.length > 1;
    return `<div class="tool-images${many ? ' many' : ''}" role="group" aria-label="${many ? `${t.images.length} images` : 'Image'} from ${esc(t.name || 'tool')} output">${t.images.map((img, i) => {
      const name = img.name || (!many && file ? baseName(file) : `Image ${i + 1}`);
      const w = +img.w || 0, h = +img.h || 0, dims = w && h ? ` width="${w}" height="${h}"` : '';
      return `<figure class="tool-image"><button type="button" class="btn-reset ti-view" data-lightbox aria-label="View ${esc(name)} full size"><img data-tool-image="${esc(img.id)}"${dims} loading="lazy" decoding="async" alt="${esc(name)}"></button>`
        + `<figcaption><span class="ti-name" title="${esc(name)}">${esc(name)}</span><span class="ti-meta" data-ti-meta>${esc(imageMeta(w, h, +img.size || 0))}</span>${many ? '' : open}</figcaption></figure>`;
    }).join('')}${many && open ? `<div class="ti-actions">${open}</div>` : ''}</div>`;
  }
  // The collapsed card's header shows its first three images small, so they are seen without opening it.
  const toolThumbs = t => t.images?.length
    ? `<span class="ti-thumbs" aria-hidden="true">${t.images.slice(0, 3).map(img => `<img data-tool-image="${esc(img.id)}" alt="" decoding="async">`).join('')}${t.images.length > 3 ? `<span class="ti-more">+${t.images.length - 3}</span>` : ''}</span><span class="sr-only">, ${plural(t.images.length, '1 image', 'images')}</span>`
    : t.imageIssue ? `<span class="ti-thumbs ti-none" title="${esc(t.imageIssue)}">${IMAGE_ICON}<span class="sr-only">, image not shown</span></span>` : '';
  // Tool-result images come from /api/tool-image, which needs the Authorization header, so the <img> gets an object URL.
  // Only images in open rows (or a row's header) load; the 40 most recently shown stay cached. A transient failure offers a
  // retry; one the companion no longer stores ('gone') says so.
  const toolImageUrls = new Map(), toolImageBytes = new Map();
  function toolImageUrl(id) {
    let p = toolImageUrls.get(id);
    if (p) { toolImageUrls.delete(id); toolImageUrls.set(id, p); return p; }
    p = fetch('/api/tool-image?id=' + encodeURIComponent(id), { headers: { ...clientHeaders, Authorization: 'Bearer ' + S.token } })
      .then(async r => { if (!r.ok) return r.status === 404 ? 'gone' : null; const b = await r.blob(); toolImageBytes.set(id, b.size); trim(toolImageBytes, 200); return URL.createObjectURL(b); }, () => null);
    p.then(u => { if (!u && toolImageUrls.get(id) === p) toolImageUrls.delete(id); });
    toolImageUrls.set(id, p);
    for (const [k, old] of toolImageUrls) { if (toolImageUrls.size <= 40) break; toolImageUrls.delete(k); old.then(u => u?.startsWith('blob:') && URL.revokeObjectURL(u)); }
    return p;
  }
  // Hidden: inside a closed <details> other than in that details' own header.
  const imageHidden = img => { for (let d = img.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) if (img.closest('summary')?.parentElement !== d) return true; return false; };
  // Header thumbnails load once they come near the view: a long transcript's closed cards don't all fetch at once.
  const thumbsSeen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { thumbsSeen.unobserve(e.target); e.target.dataset.seen = '1'; showToolImage(e.target); } }, { rootMargin: '300px 0px' }) : null;
  // A failed image is fetched again on the next render (or the user's Retry, force), keeping its failed state until it loads.
  function showToolImage(img, force) {
    if (!img.isConnected || imageHidden(img)) return;
    if (!img.dataset.seen && img.parentElement?.classList.contains('ti-thumbs')) { thumbsSeen?.observe(img); return; }
    const btn = img.closest('.ti-view');
    if (btn && !img.dataset.state && !img.getAttribute('src')) img.dataset.state = 'loading';
    if (force && img.dataset.state === 'failed') { img.dataset.state = 'loading'; btn?.querySelector('.ti-state')?.remove(); }
    toolImageUrl(img.dataset.toolImage).then(u => {
      if (!img.isConnected) return;
      delete img.dataset.state;
      if (u === 'gone') {
        const fig = img.closest('.tool-image'), note = document.createElement('div');
        note.className = 'ti-gone'; note.setAttribute('role', 'note'); note.textContent = 'This image is no longer stored on the companion.';
        const shot = img.closest('.msg-image-btn');
        if (shot) { note.className = 'msg-image-label'; note.textContent = 'Image attached (no longer stored on the companion)'; shot.replaceWith(note); }
        else if (fig) fig.querySelector('.ti-view')?.replaceWith(note);
        else img.remove();
      } else if (!u) {
        if (!btn) return;
        img.dataset.state = 'failed';
        btn.dataset.label ??= btn.getAttribute('aria-label') || '';
        btn.setAttribute('aria-label', 'Couldn’t load the image. Retry');
        if (!btn.querySelector('.ti-state')) { const s = document.createElement('span'); s.className = 'ti-state'; s.setAttribute('aria-hidden', 'true'); s.textContent = 'Couldn’t load the image. Retry'; btn.appendChild(s); }
      } else if (img.getAttribute('src') !== u) {
        btn?.querySelector('.ti-state')?.remove();
        if (btn?.dataset.label !== undefined) { btn.setAttribute('aria-label', btn.dataset.label); delete btn.dataset.label; }
        const meta = img.closest('.tool-image')?.querySelector('[data-ti-meta]');
        if (meta && !meta.textContent) img.addEventListener('load', () => { if (!meta.textContent) meta.textContent = imageMeta(img.naturalWidth, img.naturalHeight, toolImageBytes.get(img.dataset.toolImage)); }, { once: true });
        img.src = u;
      }
    });
  }
  function showToolImages(root) { for (const img of root?.querySelectorAll?.('img[data-tool-image]') || []) showToolImage(img); }
  // The thread's images are listed per part element and markup: a poll keeps most parts' elements, so it visits every image
  // in document order, as a scan would, without walking the whole thread (tens of thousands of nodes) to find them.
  const partImages = new WeakMap();
  function showThreadImages(el) {
    if (!el._nodes) return showToolImages(el);
    el._nodes.forEach((n, i) => {
      const h = el._parts[i][1];
      let c = partImages.get(n);
      if (c?.h !== h) partImages.set(n, c = { h, imgs: [...(n.querySelectorAll?.('img[data-tool-image]') || [])] });
      for (const img of c.imgs) showToolImage(img);
    });
  }
  // Group state survives re-renders; values only exist when the user overrides the default.
  const groupOpen = new Map(), rowOpen = new Map(), bodyCache = new Map();
  // Every row body is rendered eagerly, collapsed or not, so Chrome's find-in-page can search closed <details>; the body
  // cache (1000) covers the server's 600-message cap. Lean screens (phones, touch, slow links) instead build a closed
  // row's body, and a closed settled group's rows, only once it is opened (lazyHtml, filled by the toggle listener): on a
  // long session the closed tool output and diffs were most of the thread's markup, parsed and laid out on every switch.
  const lazyParts = new Map(); // data-lazy key → builder of the markup it stands for
  const lazyHtml = (key, open, build) => {
    if (open || !lean()) return ['', build()];
    lazyParts.delete(key); lazyParts.set(key, build); trim(lazyParts, 2000);
    return [` data-lazy="${esc(key)}"`, ''];
  };
  // A closed lean body opened: built now, in place. One whose builder is gone renders the view again (the toggle changed
  // its part's ctx, so that part is rebuilt open).
  function fillLazy(d) {
    const box = [...(d.children || [])].find(c => c.dataset?.lazy);
    if (!box) return;
    const build = lazyParts.get(box.dataset.lazy);
    if (!build) { S.lastSig = ''; update(); return; }
    box.innerHTML = build(); box.removeAttribute('data-lazy');
  }
  const thinkTitle = text => {
    const line = String(text).split('\n').map(l => l.replace(/[*_#`>]/g, '').trim()).find(Boolean) || 'Thinking';
    return line.length > 110 ? line.slice(0, 110) + '…' : line;
  };
  // A steer OMP hasn't read yet; the server keeps these at the end of the transcript until OMP echoes them.
  const unreadSteer = m => m.role === 'user' && (m.steer === 'pending' || m.steer === 'received');
  function activityRow(m, live, lastInLive, L) {
    const rid = m.id;
    if (m.role === 'thinking') {
      const def = live && lastInLive;
      const open = rowOpen.has(rid) ? rowOpen.get(rid) : def;
      const [lazy, body] = lazyHtml('r:' + rid, open, () => md(m.text));
      return `<details class="row think" data-rid="${esc(rid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>
        <summary><span class="ln">Thought <span class="ds">${esc(thinkTitle(m.text))}</span></span>${def ? '<span class="spinner"></span>' : ''}</summary>
        <div class="row-body md thought"${lazy}>${body}</div></details>`;
    }
    const t = m.tool;
    const a = parseArgs(t.args);
    const running = t.status === 'running' && live;
    const bad = t.status === 'error';
    const edits = realFiles(t).length ? diffStat(realFiles(t)) : null;
    const def = !!edits;
    const open = rowOpen.has(rid) ? rowOpen.get(rid) : def;
    const bg = a?.async === true;
    const tip = [t.intent, t.ms ? fmtMs(t.ms) : ''].filter(Boolean).join(' · ');
    const [lazy, body] = lazyHtml('r:' + rid, open, () => memo(bodyCache, [rid, t.status, t.args?.length, t.result?.length, t.result?.slice(-64), realFiles(t).map(f => f.path + ':' + (f.diff?.length || 0)).join(), t.images?.map(i => i.id + ':' + (i.w || '') + ':' + (i.size || '')).join(), t.imageIssue || '', diffMode()].join('|'), () => toolBody({ ...t, callId: String(rid).replace(/^tool-/, '') }, a), 1000));
    return `<details class="row tool ${bad ? 'bad' : ''} ${edits ? 'edit' : ''}" data-rid="${esc(rid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>
      <summary title="${esc(tip)}"><span class="ln">${esc(L.v)}${L.b ? ` <b>${esc(L.b)}</b>` : ''}${L.d ? ` <span class="ds">${esc(L.d)}</span>` : ''}${L.c ? ` <code>${esc(L.c.slice(0, 120))}</code>` : ''}</span>
      ${toolThumbs(t)}${bg ? '<span class="tag">background</span>' : ''}${edits ? `<span class="fd-stat"><span class="plus">+${edits.adds}</span> <span class="minus">−${edits.dels}</span></span>` : ''}${running ? '<span class="spinner"></span>' : bad ? '<span class="bad">✕<span class="sr-only">failed</span></span>' : ''}</summary>
      <div class="row-body"${lazy}>${body}</div></details>`;
  }
  function legacyTools(group) {
    // Pair legacy "call"/"result" text records into tool objects.
    const out = [];
    for (const g of group) {
      if (g.tool || g.role === 'thinking') { out.push(g); continue; }
      const p = parseTool(g.text || '');
      if (p.kind === 'result') {
        const call = [...out].reverse().find(x => x.tool && x.tool.name === p.name && !x.tool.result);
        if (call) { call.tool = { ...call.tool, result: p.body, status: p.ok ? 'done' : 'error' }; continue; }
        out.push({ ...g, tool: { name: p.name, intent: '', args: '', result: p.body, status: p.ok ? 'done' : 'error' } });
      } else out.push({ ...g, tool: { name: p.name, intent: '', args: p.body, status: 'done' } });
    }
    return out;
  }
  // Thread parts reuse their markup while they are built from the same message objects and the same ctx. mergeTx keeps
  // unchanged messages across polls and nothing edits one in place (a change replaces it), so identity stands for content;
  // ctx holds every other input of the part's markup, written next to its builder. An input missing from a ctx leaves the
  // part stale until its messages change. With localStorage omp-debug-parts=1 every hit is rebuilt and a stale one logged.
  // A reused part keeps the times of its first render, so a time-zone change shows on messages as they change.
  let debugParts = false; try { debugParts = localStorage.getItem('omp-debug-parts') === '1'; } catch {}
  // One set of caches per thread owner, for the last 3 viewed (the shown one and S.txPrev's): keyed by message objects alone,
  // they kept the markup of every transcript S.subs (30) and S.previews (20) still hold, ~2.5 MB per 300 messages.
  const partSets = new Map();
  let groupParts, rowParts, msgParts;
  const useParts = owner => { const c = partSets.get(owner) || [new WeakMap(), new WeakMap(), new WeakMap()]; partSets.delete(owner); partSets.set(owner, c); trim(partSets, 3); [groupParts, rowParts, msgParts] = c; };
  useParts('');
  function cachedPart(cache, members, ctx, build) {
    const c = cache.get(members[0]);
    if (c && c.ctx === ctx && c.members.length === members.length && c.members.every((m, i) => m === members[i])) {
      if (debugParts) { const fresh = build(); if (fresh !== c.html) console.error('Stale thread part', { ctx, cached: c.html, fresh }); }
      return c.html;
    }
    const html = build();
    cache.set(members[0], { members, ctx, html });
    return html;
  }
  // Every input of an activity row's markup besides its message (see cachedPart).
  const rowCtx = (m, live, lastInLive) => [live ? 1 : 0, lastInLive ? 1 : 0, rowOpen.get(m.id), diffMode(), lean() ? 1 : 0].join('|');
  // The group's markup, and its pieces as setKeyed's nest (the live group is patched in place, row by row).
  function activityParts(group, live) {
    const rows = legacyTools(group);
    const gid = group[0].id;
    const lines = rows.map(r => r.tool ? toolLine(r.tool, parseArgs(r.tool.args)) : { k: 'think' });
    const failed = rows.filter(r => r.tool?.status === 'error').length;
    const changed = rows.flatMap(r => realFiles(r.tool));
    const cst = changed.length ? diffStat(changed) : null;
    const lastRow = rows[rows.length - 1];
    const now = live ? (lastRow.tool ? (lastRow.tool.intent || keyArg(lastRow.tool.name, parseArgs(lastRow.tool.args)) || lastRow.tool.name) : 'Thinking') : '';
    const def = S.expandAll || live;
    const open = groupOpen.has(gid) ? groupOpen.get(gid) : def;
    const head = `<details class="activity ${live ? 'live' : ''}" data-gid="${esc(gid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>`;
    // A closed group's header shows its rows' images too.
    const shots = rows.flatMap(r => r.tool?.images || []);
    const sum = `${live ? '<span class="spinner"></span>' : ''}<span class="lbl">${esc(groupPhrase(lines))}</span>${shots.length ? toolThumbs({ images: shots }) : ''}${cst ? `<span class="fd-stat" title="${esc([...new Set(changed.map(f => f.path))].join('\n'))}"><span class="plus">+${cst.adds}</span> <span class="minus">−${cst.dels}</span></span>` : ''}${failed ? `<span class="bad">${failed} failed</span>` : ''}${live ? `<span class="now">${esc(now)}</span>` : ''}`;
    const kids = () => rows.map((r, j) => [r.id, cachedPart(rowParts, [r], rowCtx(r, live, j === rows.length - 1), () => activityRow(r, live, j === rows.length - 1, lines[j]))]);
    // The live group is open and patched row by row: its rows always go out. A closed settled one on a lean screen waits.
    if (live) { const k = kids(); return { head, sum, kids: k, html: `${head}
      <summary>${sum}</summary>
      <div class="rows">${k.map(x => x[1]).join('')}</div></details>` }; }
    const [lazy, body] = lazyHtml('g:' + gid, open, () => kids().map(x => x[1]).join(''));
    return { head, sum, html: `${head}
      <summary>${sum}</summary>
      <div class="rows"${lazy}>${body}</div></details>` };
  }
  const activityBlock = (group, live) => activityParts(group, live).html;
  // Every input of a settled group's markup besides its messages (see cachedPart); the live one is built on every render.
  const groupCtx = group => [S.expandAll ? 1 : 0, diffMode(), lean() ? 1 : 0, groupOpen.get(group[0].id), ...group.map(m => rowOpen.get(m.id))].join('|');

  // ---------- thread window: a lean screen keeps a long thread's latest parts in the DOM ----------
  // The latest THREAD_WINDOW parts (fewer on a data-saving or slow link) show, with "Show earlier" above them; the parts
  // above are not even built. While the user reads above the bottom, the first part shown stays put and new output only
  // appends; back at the bottom the window shrinks to the latest again, unless the user asked for earlier ones (pinned).
  // Per thread owner: another session starts at its latest. Wide screens with a fine pointer show every part.
  const THREAD_WINDOW = 50;
  const threadWin = { owner: null, start: '', pinned: false, keys: [] };
  function windowParts(parts, owner, atBottom) {
    const w = threadWin;
    if (w.owner !== owner) Object.assign(w, { owner, start: '', pinned: false }, savedWindow(owner));
    w.keys = parts.map(p => p[0]);
    if (w.reveal) { w.reveal = false; w.start = parts[0]?.[0] || ''; return parts; }
    if (!lean() || parts.length <= THREAD_WINDOW) { w.start = ''; return parts; }
    let from = w.start ? w.keys.indexOf(w.start) : -1;
    if (from < 0 || (atBottom && !w.pinned)) { from = Math.max(0, parts.length - (lowData() ? 30 : THREAD_WINDOW)); w.pinned = false; }
    w.start = w.keys[from];
    if (!from) return parts;
    return [['earlier', `<div class="thread-earlier"><button type="button" class="btn sm ghost" data-act="threadEarlier" aria-label="Show ${from} earlier ${from === 1 ? 'item' : 'items'} of this conversation">↑ Show earlier <span class="muted">(${from})</span></button></div>`], ...parts.slice(from)];
  }
  // Older pages are separate from the live window used to merge transcript deltas.
  const PAGE_SIZE = 80;
  const pageLoads = new Set();
  async function loadEarlier() {
    const id = stateSession(), tx = S.tx;
    if (!id || tx?.session !== id || !tx.hasMore || pageLoads.has(id)) return;
    const before = (tx.older[0] || tx.messages[0])?.id;
    if (!before) return;
    pageLoads.add(id);
    const button = $('#thread [data-act="loadEarlier"]');
    if (button) { button.disabled = true; button.textContent = 'Loading…'; }
    try {
      const page = await api(`/sessions/${encodeURIComponent(id)}/messages?before=${encodeURIComponent(before)}&limit=${PAGE_SIZE}`);
      // Another poll may have extended the tail while this page was in flight.
      const live = S.tx, s = S.store?.sessions.find(x => x.id === id);
      if (!s || current().kind !== 'session' || stateSession() !== id || live?.session !== id || live.epoch !== tx.epoch || s.messages?.[0]?.id !== before) return;
      const held = new Set(s.messages.map(m => m.id));
      const older = page.messages.filter(m => !held.has(m.id));
      if (!older.length && page.hasMore) throw new Error('The earlier messages changed. Try again.');
      live.older = [...older, ...live.older];
      live.hasMore = !!page.hasMore;
      live.historyIncomplete = !!page.historyIncomplete;
      s.messages = [...live.older, ...live.messages];
      revealEarlier('loadEarlier', () => { threadWin.reveal = true; });
    } catch (e) { if (!e.auth) toast(e.message, 'err'); }
    finally {
      pageLoads.delete(id);
      if (button?.isConnected) { button.disabled = false; button.textContent = '↑ Load earlier messages'; }
    }
  }
  function threadEarlier() {
    const w = threadWin, from = w.keys.indexOf(w.start);
    if (from <= 0) return;
    revealEarlier('threadEarlier', () => { w.start = w.keys[Math.max(0, from - THREAD_WINDOW)]; });
  }
  // Keep the first visible part in place while the added parts take their real heights.
  function revealEarlier(action, reveal) {
    const sc = $('#scroller'), anchor = $(`#thread [data-act="${action}"]`)?.closest?.('.thread-earlier')?.nextElementSibling;
    const y = anchor?.getBoundingClientRect?.().top, back = sc ? sc.scrollHeight - sc.scrollTop : 0;
    reveal(); threadWin.pinned = true; scrollStuck = false; userUpAt = Date.now();
    S.lastSig = ''; update();
    const keep = () => { if (sc && anchor?.isConnected && y !== undefined) sc.scrollTop += anchor.getBoundingClientRect().top - y; };
    if (sc) sc.scrollTop = sc.scrollHeight - back;
    // Parts skipped by content-visibility take their real heights over several frames: hold the anchor for about half a
    // second (30 frames), or until a finger or wheel takes over.
    const t0 = Date.now();
    let frames = 0;
    const settle = () => { if (thumbDown || gestureAt > t0) return; keep(); if (++frames < 30) requestAnimationFrame(settle); };
    settle();
    if (!$('#thread .thread-earlier')) $('#thread')?.firstElementChild?.querySelector?.('button, summary, [tabindex]')?.focus?.({ preventScroll: true });
  }
  // Scroll position and window across a suspended or discarded tab (a phone switching apps, a Tailscale reconnect that
  // reloads the page): kept in sessionStorage when the page is hidden, applied by the first render of the same thread.
  const SCROLL_KEY = 'omp-scroll';
  let savedScroll = null;
  try { const v = JSON.parse(sessionStorage.getItem(SCROLL_KEY)); if (v && typeof v.owner === 'string' && Date.now() - v.at < 3600e3) savedScroll = v; } catch {}
  const savedWindow = owner => savedScroll?.owner === owner && typeof savedScroll.start === 'string' ? { start: savedScroll.start, pinned: !!savedScroll.pinned } : {};
  function saveScroll() {
    const sc = $('#scroller');
    if (!sc || threadWin.owner == null || !$('#thread')?.children.length) return;
    try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ owner: threadWin.owner, start: threadWin.start, pinned: threadWin.pinned, top: sc.scrollTop, bottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160, at: Date.now() })); } catch {}
  }
  // True when it put the thread back where it was read (not at the bottom); only the first thread rendered may use it.
  function restoreScroll(owner, sc) {
    const v = savedScroll;
    savedScroll = null;
    if (!v || v.owner !== owner) return false;
    if (v.bottom || !(v.top >= 0)) return false;
    sc.scrollTop = v.top; userUpAt = Date.now();
    return true;
  }
  // Where each view was left while reading above its end (view → its first part on screen and that part's offset), so coming
  // back from another session, the diff or a page opens it there. Left at the bottom, a conversation opens at its latest.
  const readPlaces = new Map();
  function keepPlace(view) {
    const sc = $('#scroller'), th = $('#thread');
    if (sc?.getBoundingClientRect && th?.children.length && threadWin.view === view) {
      readPlaces.delete(view);
      const top = sc.getBoundingClientRect().top, i = [...th.children].findIndex(n => n.getBoundingClientRect().bottom > top);
      if (i >= 0 && sc.scrollHeight - sc.scrollTop - sc.clientHeight >= 160) {
        readPlaces.set(view, { i, part: th._parts?.[i]?.[0], y: th.children[i].getBoundingClientRect().top - top, top: sc.scrollTop, start: threadWin.start, pinned: threadWin.pinned });
        trim(readPlaces, 50);
      }
    }
    threadWin.view = null;
  }
  // Parts off screen have estimated heights (content-visibility) and images load late, so the part is held at its offset for
  // the first frames; a scroll by the user ends that.
  function restorePlace(v) {
    const sc = $('#scroller'), th = $('#thread'), at = v.part == null ? v.i : (th._parts || []).findIndex(p => p[0] === v.part), n = th.children[at];
    const t0 = Date.now(); let frames = 0;
    scrollStuck = false; userUpAt = t0;
    if (!n) { sc.scrollTop = v.top; return; }
    const step = () => {
      if (!n.isConnected || thumbDown || gestureAt > t0) return;
      const off = n.getBoundingClientRect().top - sc.getBoundingClientRect().top - v.y;
      if (Math.abs(off) >= 1) sc.scrollTop += off;
      if (++frames < 20) requestAnimationFrame(step);
    };
    step();
  }
  function renderThread(messages, status, ownerId, opts = {}) {
    heldDiffMode = diffMode(); useParts(ownerId);
    try { threadPass(messages, status, ownerId, opts); } finally { heldDiffMode = ''; }
  }
  function threadPass(messages, status, ownerId, opts) {
    // Drop hidden advisor messages up front so they don't split activity groups, and the commands a button, menu or
    // shortcut sent for the user (control): their output stays.
    if (S.advHidden || messages.some(m => m.control)) messages = messages.filter(m => !m.control && (!S.advHidden || (m.role !== 'advisor' && m.role !== 'advisor-update')));
    const p = S.sending.get(S.view), pending = p && 'text' in p && !p.queued ? p : null;
    const last = messages[messages.length - 1];
    // Advisor reviews sort by time and can land after a running tool; the live tail is the last main-agent message. Steers OMP
    // hasn't read wait at the end of the thread, below the activity that is still streaming into the tail.
    const mainEnd = messages.findLastIndex(m => !m.adv && !unreadSteer(m) && !m.role?.startsWith('live-')), tail = messages[mainEnd];
    const runningTools = messages.reduce((n, m) => n + (m.tool?.status === 'running' ? 1 : 0), 0);
    // Tool images can land on a finished row (a transcript reload) without any other change.
    const toolImages = messages.reduce((n, m) => n + (m.tool?.images?.length || 0), 0);
    // The server keeps only the last 8,000 chars of live output, so its length stops changing: sign the tail too.
    const liveOutput = messages.filter(m => m.tool?.status === 'running').map(m => (m.tool.result?.length || 0) + (m.tool.result?.slice(-64) || '')).join();
    const steers = messages.filter(m => m.steer).map(m => m.id + m.steer).join();
    // Seconds since OMP last reported anything; bucketed so the quiet-turn notice ticks without re-rendering every poll.
    const idle = status === 'running' && opts.lastActivityAt ? Math.max(0, (Date.now() - new Date(opts.lastActivityAt)) / 1000) : 0;
    // History actions (Edit & resend, Regenerate, Branch from here), only while the session is idle. A user message can be
    // branched from once its OMP entry ID is known; Edit and Regenerate act on OMP's last prompt, so they show only when
    // the thread's last user message is that prompt (recorded by OMP, not a steer or a companion-only command like /usage).
    let lastUser = -1, lastReply = -1;
    if (opts.history) {
      for (let i = 0; i < messages.length; i++) if (messages[i].role === 'user') lastUser = i;
      const u = messages[lastUser];
      if (u && !u.steer && (u.entryId || u.ompAt)) { for (let i = lastUser + 1; i < messages.length; i++) if (messages[i].role === 'assistant') lastReply = i; }
      else lastUser = -1;
    }
    const sig = [ownerId, opts.page?.hasMore, opts.page?.historyIncomplete, messages[0]?.id, messages.length, last?.id, last?.text?.length, last?.text?.slice(-64), last?.pdfs?.length, last?.tool?.status, tail?.id, tail?.text?.length, tail?.text?.slice(-64), runningTools, toolImages, liveOutput, steers, S.editSteer?.id, status, opts.compacting, opts.retry?.attempt, opts.task, idle >= 20 ? Math.floor(idle / 10) : 0, pending?.text, pending?.imagePreview?.length, pending?.pdfs?.length, S.expandAll, diffMode(), S.advReviews, S.advImportant, S.advHidden, opts.extra || '', opts.history ? messages.filter(m => m.entryId).length + ':' + lastUser + ':' + lastReply : '', lean() ? 1 : 0].join('|');
    // A spoken reply can still be streaming above a delegation, a typed command or its agent reply.
    const spoken = messages.findLast(m => m.role === 'live-assistant')?.text;
    if (sig === S.lastSig && spoken === S.lastSpoken) return;
    S.lastSpoken = spoken;
    const scroller = $('#scroller');
    // Near the bottom, the thread follows new output, unless the user's thumb or wheel is moving it (userScrolling).
    const nearBottom = (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160 && !userScrolling()) || !$('#thread').children.length;
    // [key, html] parts for setKeyed: a poll rebuilds only the parts whose markup changed (the streaming tail, mostly).
    // A key repeats only for messages without unique IDs, which then key by position. html may be a builder, called only
    // for the parts the thread window shows (windowParts); one that builds nothing is left out then.
    const parts = [], seen = new Map();
    const add = (key, html, nest) => { if (!html) return; const n = seen.get(key) || 0; seen.set(key, n + 1); parts.push([n ? key + '#' + n : key, html, nest]); };
    if (opts.head) add('head', opts.head);
    else if (status === 'history') add('hist', `<div class="history-note">📜 Saved OMP session. Type below to continue it here. It picks up exactly where it left off.</div>`);
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.adv) {
        const group = [];
        while (i < messages.length && messages[i].adv) group.push(messages[i++]);
        i--;
        add('adv:' + group[0].id, () => advisorReview(group));
        continue;
      }
      if (m.role === 'tool' || m.role === 'thinking') {
        const group = [];
        while (i < messages.length && !messages[i].adv && (messages[i].role === 'tool' || messages[i].role === 'thinking')) group.push(messages[i++]);
        i--;
        const live = status === 'running' && i === mainEnd;
        // The live group changes on every poll: it goes to setKeyed with its rows as parts, to be patched in place.
        if (live) { const a = activityParts(group, true); add('act:' + group[0].id, a.html, a); }
        else add('act:' + group[0].id, () => cachedPart(groupParts, group, groupCtx(group), () => activityBlock(group, false)));
        continue;
      }
      if (m.role === 'live-delegation') {
        add('msg:' + m.id, () => `<div class="live-request"><b>Delegated to agent</b> · <em>${esc(m.text)}</em></div>`);
        continue;
      }
      if (m.role === 'live-user' || m.role === 'live-assistant') {
        const user = m.role === 'live-user';
        add('msg:' + m.id, () => `<div class="msg ${user ? 'user' : 'assistant'} spoken"><div class="who">${user ? 'You · live' : 'Live voice'}<time>${esc(clock(m.at))}</time></div><div class="bubble">${esc(m.text)}</div></div>`);
        continue;
      }
      // Codex config diagnostics an older companion wrote into the chat one card each: one folded line here.
      if (m.role === 'system' && !m.level && LEGACY_CODEX_DIAG.test(m.text)) {
        const group = [];
        while (i < messages.length && messages[i].role === 'system' && !messages[i].level && LEGACY_CODEX_DIAG.test(messages[i].text)) group.push(messages[i++]);
        i--;
        add('cdiag:' + group[0].id, () => `<details class="msg system codex-diag-old" data-key="cdiag:${esc(group[0].id)}"><summary class="bubble">Codex config: ${group.length === 1 ? '1 warning' : group.length + ' warnings'} from this session’s start (Codex ran on past them)</summary><div class="bubble">${group.map(g => `<p>${esc(g.text)}</p>`).join('')}</div></details>`);
        continue;
      }
      if (m.role === 'system') {
        // The level the companion gave it; older cards without one are read from their words.
        const err = m.level ? m.level === 'error' : /error|fail|could not|cannot|not running|timed out|exited|unexpectedly/i.test(m.text);
        add('msg:' + m.id, `<div class="msg system ${err ? 'err' : ''}"><div class="bubble">${esc(m.text)}</div></div>`);
        continue;
      }
      if (m.role === 'advisor') {
        const shown = (m.notes || []).filter(n => !S.advImportant || n.severity === 'concern' || n.severity === 'blocker');
        shown.forEach((note, j) => {
          const level = ['nit', 'concern', 'blocker'].includes(note.severity) ? note.severity : 'nit';
          add('note:' + m.id + ':' + j, () => `<div class="msg advisor ${level}"><div class="who">Advisor${note.advisor ? ' · ' + esc(note.advisor) : ''}<span class="severity">${esc(level)}</span><time>${esc(clock(m.at))}</time></div><div class="bubble md">${md(note.note)}</div></div>`);
        });
        continue;
      }
      if (m.role === 'advisor-update') {
        add('upd:' + m.id, () => `<details class="advisor-update" data-key="upd:${esc(m.id)}"><summary>Session update <time>${esc(clock(m.at))}</time></summary><div class="md">${md(m.text)}</div></details>`);
        continue;
      }
      const user = m.role === 'user';
      const editing = user && m.steer === 'pending' && S.editSteer?.id === m.id;
      // The engine the steer waits on, with how it reads one (OMP sessions name no speaker).
      const agent = opts.speaker || 'OMP';
      const steerHow = agent === 'Claude Code' ? 'Claude Code reads steers at its next tool call, or when its current turn ends'
        : agent === 'Antigravity CLI' ? 'Antigravity CLI takes a steer into the running turn and reads it after its current step. Until it takes it (a permission or question card holds steers back), you can edit or cancel it'
        : agent === 'Codex CLI' ? 'Codex CLI takes a steer into the running turn (turn/steer) and reads it at its next step. Until it takes it (an approval or question card holds steers back), you can edit or cancel it'
        : 'OMP reads steers at the next tool or turn boundary';
      const steer = user && m.steer === 'pending' ? `<span class="steer-state" title="${esc(steerHow)}">Steering · waiting for ${esc(agent)}</span>${editing ? '' : `${m.hasImage || m.pdfs?.length ? '' : `<button class="steer-btn" data-steeract="edit_steer" data-id="${esc(m.id)}">Edit</button>`}<button class="steer-btn" data-steeract="cancel_steer" data-id="${esc(m.id)}">Cancel</button>`}`
        : user && m.steer === 'received' ? `<span class="steer-state" title="${esc(agent)} has taken this steer; it can no longer be edited or cancelled">Steering · delivery started</span>`
        : user && m.steer === 'dropped' ? `<span class="steer-state dropped" title="${agent === 'Claude Code' || agent === 'Antigravity CLI' || agent === 'Codex CLI' ? `${esc(agent)} did not take this message; send it again` : `The turn ended before ${esc(agent)} read this message; send it again`}">Not delivered</span>${status !== 'history' && !m.hasImage && m.pdfs?.every(p => p.path) !== false ? `<button class="steer-btn" data-steeract="resend" data-id="${esc(m.id)}" title="Send this message again">Resend</button>` : ''}` : '';
      const history = !opts.history || m.steer ? ''
        : i === lastUser ? '<button class="steer-btn" data-msgact="edit" title="Go back to before this message in a new OMP session file and put it in the composer">Edit &amp; resend</button>'
        : i === lastReply ? '<button class="steer-btn" data-msgact="regenerate" title="Go back to before your last message in a new OMP session file and send it again">Regenerate</button>'
        : user && m.entryId ? `<button class="steer-btn" data-msgact="branch" data-entry="${esc(m.entryId)}" title="Continue in a new OMP session file from just before this message; it goes back in the composer">Branch from here</button>` : '';
      // Every input of the message's markup besides the message itself (see cachedPart).
      const ctx = [steer, history, editing ? S.editSteer.text : '\u0002', opts.speaker || '', !user && m.model ? modelName(m.model) : '', m.turn ? JSON.stringify(m.turn) : ''].join('\u0001');
      add('msg:' + m.id, () => cachedPart(msgParts, [m], ctx, () => {
        const image = m.imagePreview || m.images?.length ? images(m.imagePreview, m.images) : m.hasImage ? '<span class="msg-image-label">Image attached</span>' : '';
        // PDFs as chips that open the stored file; one with no stored details (an older message) gets the label instead.
        const docs = m.pdfs?.length ? pdfChips(m.pdfs, true) : user && m.text === 'PDF attached' ? '<span class="msg-image-label">PDF attached</span>' : '';
        const own = (m.hasImage && m.text === 'Image attached') || (user && m.text === 'PDF attached') ? '' : md(m.text, user);
        const body = editing ? `<div class="bubble steer-edit"><textarea data-steerinput rows="3" aria-label="Edit steer"${spell()}>${esc(S.editSteer.text)}</textarea><div class="queued-edit-actions"><button class="btn sm ghost" data-steerclose>Discard</button><button class="btn sm primary" data-steersave="${esc(m.id)}">Save ↵</button></div></div>`
          : `<div class="bubble md">${own}${image}${docs}</div>`;
        return `<div class="msg ${user ? 'user' : 'assistant'}${m.steer ? ' steer-' + esc(m.steer) : ''}" data-key="msg:${esc(m.id)}"><div class="who">${user ? (m.from ? `<span title="Sent from a collab session">${esc(m.from)}</span>` : 'You') : esc(opts.speaker || 'OMP')}${!user && m.model ? `<span class="who-model">${esc(modelName(m.model))}</span>` : ''}${steer}${history}${!user ? turnMeta(m.turn) : ''}<time>${esc(clock(m.at))}</time></div>
        ${body}</div>`;
      }));
    }
    if (pending && !messages.some(m => m.role === 'user' && m.text === pending.text && new Date(m.at) >= pending.at - 5000)) {
      add('pending', `<div class="msg user"><div class="who">You<time>sending…</time></div><div class="bubble md">${pending.text ? md(pending.text, true) : ''}${images(pending.imagePreview)}${pdfChips(pending.pdfs, false)}</div></div>`);
    }
    if (opts.compacting || opts.task || opts.retry || (status === 'running' && ((tail?.role !== 'tool' && tail?.role !== 'thinking') || idle >= 20)) || status === 'queued' || (pending && status !== 'history')) {
      let label = opts.task ? esc(opts.task) : opts.compacting ? 'Compacting context…' : status === 'queued' || pending ? `Starting ${esc(opts.speaker || 'OMP')}…` : `${esc(opts.speaker || 'OMP')} is working…`;
      if (opts.retry) label = `Retrying after an error (attempt ${+opts.retry.attempt} of ${+opts.retry.maxAttempts})${opts.retry.error ? ': ' + esc(opts.retry.error.slice(0, 200)) : ''} <button class="btn sm ghost" data-act="abortRetry">Stop retrying</button>`;
      if (!opts.compacting && !opts.retry && !opts.task && !pending && status === 'running' && idle >= 20) {
        const waitingOn = runningTools ? `Running ${runningTools === 1 ? 'a tool' : runningTools + ' tools'}` : tail?.role === 'tool' ? 'Waiting for the model after the last tool call' : 'Waiting for the model';
        label = `${waitingOn} · no activity for ${fmtMs(Math.floor(idle) * 1000)}`;
      }
      add('working', `<div class="working${idle >= 120 && status === 'running' ? ' quiet' : ''}" role="status" title="${idle >= 120 ? esc(opts.speaker || 'OMP') + ' has not reported anything for a while. It may be waiting on a slow model response. Press Stop and resend if it never recovers.' : ''}"><span class="spinner"></span> ${label}</div>`);
    }
    if (opts.tail) add('tail', opts.tail);
    if (!messages.length && !pending && status !== 'history' && !opts.head) add('empty', `<div class="history-note">This session is ready. Send the first message below.</div>`);
    // Keep the in-progress steer edit across re-renders triggered by live events.
    const draft = $('#thread [data-steerinput]'), focused = draft && document.activeElement === draft;
    if (draft && S.editSteer) S.editSteer.text = draft.value;
    // Back in a conversation left while reading above its end: its window opens where it was, not at the latest.
    const place = threadWin.view !== S.view ? readPlaces.get(S.view) : null;
    if (threadWin.view !== S.view) { threadWin.view = S.view; if (place) Object.assign(threadWin, { owner: ownerId, start: place.start, pinned: place.pinned }); }
    const shown = windowParts(parts, ownerId, nearBottom && !place).map(([k, h, x]) => [k, typeof h === 'function' ? h() : h, x]).filter(p => p[1]);
    // Expand the existing lean window first. Only the first visible page needs a network request.
    if (opts.page && shown[0]?.[0] !== 'earlier') {
      if (opts.page.hasMore) shown.unshift(['page', '<div class="thread-earlier"><button type="button" class="btn sm ghost" data-act="loadEarlier">↑ Load earlier messages</button></div>']);
      if (opts.page.historyIncomplete) shown.unshift(['incomplete', '<div class="history-note" role="status">Some earlier messages could not be recovered.</div>']);
    }
    setKeyed($('#thread'), shown);
    S.lastSig = sig; // only once rendered: a throwing render retries on the next poll instead of claiming it is done
    showThreadImages($('#thread'));
    const fresh = $('#thread [data-steerinput]');
    if (fresh && S.editSteer) { if (fresh !== draft) fresh.value = S.editSteer.text; if (focused || S.editSteer.focus) { fresh.focus(); if (S.editSteer.focus) fresh.setSelectionRange(fresh.value.length, fresh.value.length); S.editSteer.focus = false; } }
    if (place) restorePlace(place);
    else if (!restoreScroll(ownerId, scroller) && nearBottom) scroller.scrollTop = scroller.scrollHeight;
    syncReading();
  }

  // ---------- prompt rail: one tick per user prompt, placed like a scrollbar annotation ----------
  // Heights change on re-render, image load, details toggle and resize; the observer covers all of them.
  const railObserver = new ResizeObserver(() => renderPromptRail());
  // A prompt's tip is read once per element: a changed message is rendered as a new one, and nothing edits it in place.
  const promptTips = new WeakMap();
  const promptTip = u => { let t = promptTips.get(u); if (t == null) promptTips.set(u, t = (u.querySelector('.bubble')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Prompt'); return t; };
  function renderPromptRail() {
    const rail = $('#promptRail'), sc = $('#scroller');
    if (!rail || !sc) return;
    const base = sc.getBoundingClientRect().top - sc.scrollTop, h = sc.scrollHeight;
    // The current prompt's line, read with the rest before the buttons move: read after, it laid the page out again (the
    // rail is a fixed-width sibling of the scroller, so moving its buttons can't change what is read here).
    const at = sc.scrollTop + sc.clientHeight * 0.3;
    // Prompts are top-level parts of the thread: its children are a few hundred, its nodes tens of thousands.
    const users = h > sc.clientHeight ? [...$('#thread').children].filter(n => n.matches('.msg.user[data-key]')) : [];
    const ticks = users.map(u => ({ key: u.dataset.key, y: Math.round(u.getBoundingClientRect().top - base), tip: promptTip(u) }));
    // Streaming resizes the thread every chunk; only move existing buttons so a click or hover in progress isn't lost to a rebuild.
    const sig = ticks.map(t => t.key + '\n' + t.tip).join('\n\n');
    if (rail._sig !== sig) {
      rail._sig = sig;
      rail.innerHTML = ticks.map((t, i) => `<button type="button" tabindex="-1" data-prompt="${esc(t.key)}" data-tip="${esc(t.tip)}" aria-label="Prompt ${i + 1}: ${esc(t.tip)}"></button>`).join('');
    }
    ticks.forEach((t, i) => { const b = rail.children[i]; b.dataset.y = t.y; b.style.top = (t.y / h * 100).toFixed(2) + '%'; });
    markPromptRail(at);
  }
  function markPromptRail(at) {
    const sc = $('#scroller'), ticks = $('#promptRail')?.children;
    if (!sc || !ticks?.length) return;
    at ??= sc.scrollTop + sc.clientHeight * 0.3;
    let cur = null;
    for (const b of ticks) if (+b.dataset.y <= at) cur = b;
    for (const b of ticks) b.classList.toggle('on', b === cur);
  }
  function jumpToPrompt(key) {
    const el = $(`#thread [data-key="${CSS.escape(key)}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  function stepPrompt(dir) {
    const sc = $('#scroller'), ticks = [...($('#promptRail')?.children || [])];
    if (!sc || !ticks.length) return false;
    // A prompt within the top 24px is the current one: a jump parks it 12px down (scroll-margin-top), or less when clamped at the bottom.
    const top = sc.scrollTop;
    const t = dir < 0 ? ticks.filter(b => +b.dataset.y < top - 2).pop() : ticks.find(b => +b.dataset.y > top + 24);
    if (!t) return false;
    jumpToPrompt(t.dataset.prompt);
    return true;
  }

  // ---------- diffs (GitHub / VS Code style) ----------
  // OMP diffs: " N|context" (old line N), "-N|removed" (old N), "+N|added" (new N); blank lines separate hunks.
  // OMP also routes some tool calls through `write` to virtual URIs (xd://…); those are not file changes.
  const realFiles = t => (t?.files || []).filter(f => !/^[a-z][\w+.-]+:\/\//i.test(f.path || ''));
  const diffCache = new Map();
  const parseDiff = diff => memo(diffCache, diff, () => parseDiffRaw(diff), 200);
  function parseDiffRaw(diff) {
    const hunks = [];
    let cur = null, delta = 0, adds = 0, dels = 0;
    for (const raw of String(diff || '').split('\n')) {
      const m = raw.match(/^([ +-])\s*(\d+)\|([\s\S]*)$/); // [\s\S]: CRLF content and U+2028/9 are row text too
      if (!m) { if (cur && cur.lines.length) { hunks.push(cur); cur = null; } if (raw.startsWith('…')) hunks.push({ note: raw, lines: [] }); continue; }
      const n = +m[2], text = m[3];
      // One edit can touch distant places: a jump in line numbers starts a new hunk so the gap row shows the hidden lines.
      if (cur && (m[1] === '+' ? cur.n != null && n !== cur.n + 1 : cur.o != null && n !== cur.o + 1)) { hunks.push(cur); cur = null; }
      cur ??= { lines: [] };
      if (m[1] === ' ') { cur.lines.push({ t: 'ctx', o: n, n: n + delta, text }); cur.o = n; cur.n = n + delta; }
      else if (m[1] === '-') { cur.lines.push({ t: 'del', o: n, text }); cur.o = n; delta--; dels++; }
      else { cur.lines.push({ t: 'add', n, text }); cur.n = n; delta++; adds++; }
    }
    if (cur && cur.lines.length) hunks.push(cur);
    return { hunks, adds, dels };
  }
  // Pair removed/added runs so changed lines line up and get word-level marks.
  function blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length;) {
      if (lines[i].t === 'ctx') { out.push({ ctx: lines[i++] }); continue; }
      const del = [], add = [];
      while (i < lines.length && lines[i].t === 'del') del.push(lines[i++]);
      while (i < lines.length && lines[i].t === 'add') add.push(lines[i++]);
      out.push({ del, add });
    }
    return out;
  }
  function wordMarks(a, b) {
    // Common prefix/suffix; the middle is what changed.
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    if (p && /[\uD800-\uDBFF]/.test(a[p - 1])) p--; // never split a surrogate pair (emoji)
    let s = 0;
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    if (s && /[\uDC00-\uDFFF]/.test(a[a.length - s])) s--;
    if (p + s === 0 || (a.length - p - s > a.length * 0.7 && b.length - p - s > b.length * 0.7)) return null;
    return [[p, a.length - s], [p, b.length - s]];
  }
  // Highlight the whole line once, then wrap the changed text range in <mark> (closed and reopened around token spans), so
  // a string or comment that spans the change keeps its colour.
  function codeLine(text, lang, mark) {
    const html = highlight(text, lang);
    if (!mark || mark[0] === mark[1]) return html || ' ';
    let out = '', pos = 0, on = false;
    for (let i = 0; i < html.length;) {
      if (!on && pos === mark[0]) { out += '<mark>'; on = true; }
      if (on && pos === mark[1]) { out += '</mark>'; on = false; }
      if (html[i] === '<') { const j = html.indexOf('>', i) + 1; out += on ? '</mark>' + html.slice(i, j) + '<mark>' : html.slice(i, j); i = j; continue; }
      const j = html[i] === '&' ? html.indexOf(';', i) + 1 : i + 1;
      out += html.slice(i, j); i = j; pos++;
    }
    return on ? out + '</mark>' : out;
  }
  // review (Changes page of a panel session): line cells carry data-ln="o:<old>"/"n:<new>" for comments, and each line is
  // followed by its comment rows and, when open, the comment form.
  function diffTable(parsed, lang, mode, review) {
    const rows = [], cols = mode === 'split' ? 4 : 3;
    const ln = (side, n) => review && n ? ` data-ln="${side}:${n}"` : '';
    const notes = (...at) => { if (!review) return; for (const [side, n] of at) if (n) rows.push(review.rows(side, n, cols)); };
    parsed.hunks.forEach((h, hi) => {
      if (h.note) { rows.push(`<tr class="d-gap"><td colspan="${cols}">${esc(h.note)}</td></tr>`); return; }
      if (hi > 0 || (h.lines[0] && (h.lines[0].o || h.lines[0].n) > 1)) {
        const f = h.lines[0];
        rows.push(`<tr class="d-gap"><td colspan="${cols}">⋯ ${f ? `line ${f.o ?? f.n}` : ''}</td></tr>`);
      }
      for (const b of blocks(h.lines)) {
        if (b.ctx) {
          const c = codeLine(b.ctx.text, lang), x = ln('n', b.ctx.n);
          rows.push(mode === 'split'
            ? `<tr><td class="ln"${x}>${b.ctx.o}</td><td class="cd"${x}>${c}</td><td class="ln"${x}>${b.ctx.n}</td><td class="cd"${x}>${c}</td></tr>`
            : `<tr><td class="ln"${x}>${b.ctx.o}</td><td class="ln"${x}>${b.ctx.n}</td><td class="cd"${x}>${c}</td></tr>`);
          notes(['n', b.ctx.n]);
          continue;
        }
        const marks = b.del.map((d, i) => b.add[i] ? wordMarks(d.text, b.add[i].text) : null);
        if (mode === 'split') {
          for (let i = 0; i < Math.max(b.del.length, b.add.length); i++) {
            const d = b.del[i], a = b.add[i], m = marks[i], xd = ln('o', d?.o), xa = ln('n', a?.n);
            rows.push(`<tr>${d ? `<td class="ln del"${xd}>${d.o}</td><td class="cd del"${xd}>${codeLine(d.text, lang, m?.[0])}</td>` : '<td class="ln none"></td><td class="cd none"></td>'}${a ? `<td class="ln add"${xa}>${a.n}</td><td class="cd add"${xa}>${codeLine(a.text, lang, m?.[1])}</td>` : '<td class="ln none"></td><td class="cd none"></td>'}</tr>`);
            notes(['o', d?.o], ['n', a?.n]);
          }
        } else {
          b.del.forEach((d, i) => { const x = ln('o', d.o); rows.push(`<tr><td class="ln del"${x}>${d.o}</td><td class="ln del"${x}></td><td class="cd del"${x}>${codeLine(d.text, lang, marks[i]?.[0])}</td></tr>`); notes(['o', d.o]); });
          b.add.forEach((a, i) => { const x = ln('n', a.n); rows.push(`<tr><td class="ln add"${x}></td><td class="ln add"${x}>${a.n}</td><td class="cd add"${x}>${codeLine(a.text, lang, marks[i]?.[1])}</td></tr>`); notes(['n', a.n]); });
        }
      }
    });
    return `<div class="diff-scroll"><table class="diff ${mode}${review ? ' commentable' : ''}" aria-label="${mode === 'split' ? 'Side-by-side' : 'Unified'} diff: old line, new line, code${review ? '. Click a line to comment on it' : ''}">${mode === 'split' ? '<colgroup><col class="c-ln"><col><col class="c-ln"><col></colgroup>' : '<colgroup><col class="c-ln"><col class="c-ln"><col></colgroup>'}<tbody>${rows.join('')}</tbody></table></div>`;
  }
  // Split panes need room: decide from the thread's width (the chat column is ~860px, the Changes page is wide), not the window's.
  // A thread render holds its first answer for the whole pass (heldDiffMode): the width can't change while it builds
  // strings, and it asks per group and tool row (a querySelector and a layout read each).
  let heldDiffMode = '';
  const diffMode = () => heldDiffMode || S.diffMode || (($('#thread')?.clientWidth || innerWidth) > 1000 ? 'split' : 'unified');
  const fdCache = new Map();
  const fileDiff = (f, opts = {}) => memo(fdCache, [diffMode(), f.op, f.path, opts.meta || '', opts.edit ?? '', opts.reviewSig || '', f.diff].join('\u0000'), () => fileDiffRaw(f, opts), 400);
  // First changed line of a diff, where Open in editor puts the cursor.
  const firstChange = diff => { for (const h of parseDiff(diff).hunks) for (const l of h.lines) if (l.t !== 'ctx') return l.n ?? l.o; return ''; };
  // A file path that opens in the editor on the companion's computer (Settings › Notifications & editor).
  const openLink = (path, line, label, cls = '') => `<button type="button" class="btn-reset open-file ${cls}" data-open-file="${esc(path)}"${line ? ` data-line="${line}"` : ''} title="Open ${esc(path)} in editor">${label}</button>`;
  function fileDiffRaw(f, opts = {}) {
    const parsed = parseDiff(f.diff);
    const lang = extLang(f.path);
    const created = f.op === 'write' || f.op === 'create' || (!parsed.dels && parsed.hunks.every(h => h.note || h.lines.every(l => l.t === 'add')) && parsed.hunks[0]?.lines[0]?.n === 1);
    // A brand-new file has nothing on the left, so split view would be half empty.
    const mode = created ? 'unified' : diffMode();
    const name = f.path ? shortPath(f.path) : 'file';
    return `<div class="filediff"${opts.edit !== undefined ? ` data-cedit="${esc(opts.edit)}"` : ''}>
      <div class="fd-head"><span class="fd-op ${created ? 'add' : f.op === 'delete' ? 'del' : ''}">${created ? (f.op === 'write' ? 'W' : 'A') : f.op === 'delete' ? 'D' : 'M'}</span>
        ${f.path && f.op !== 'delete' ? openLink(f.path, firstChange(f.diff), esc(name), 'fd-path') : `<span class="fd-path" title="${esc(f.path)}">${esc(name)}</span>`}
        <span class="fd-stat"><span class="plus">+${parsed.adds}</span> <span class="minus">−${parsed.dels}</span></span>
        ${opts.meta || ''}
        ${created || opts.edit != null ? '' : `<span class="seg" role="group" aria-label="Diff layout"><button class="${mode === 'unified' ? 'on' : ''}" aria-pressed="${mode === 'unified'}" data-diffmode="unified" title="Inline">Unified</button><button class="${mode === 'split' ? 'on' : ''}" aria-pressed="${mode === 'split'}" data-diffmode="split" title="Side by side">Split</button></span>`}
        ${f.path ? `<button class="btn sm ghost" data-copy-text="${esc(f.path)}" title="Copy path" aria-label="Copy path">⧉</button>` : ''}
      </div>
      ${parsed.hunks.length ? diffTable(parsed, lang, mode, opts.review) : `<pre class="fd-raw">${esc(f.diff)}</pre>`}
    </div>`;
  }
  const diffStat = files => files.reduce((s, f) => { const p = parseDiff(f.diff); s.adds += p.adds; s.dels += p.dels; return s; }, { adds: 0, dels: 0 });

  // ---------- review all changes in a session ----------
  function collectChanges(messages) {
    const byFile = new Map();
    for (const m of messages) for (const f of realFiles(m.tool)) {
      const key = f.path || '(unknown file)';
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push({ ...f, at: m.at, intent: m.tool.intent });
    }
    return byFile;
  }
  // Three sources: the agent's edit/write tool records (Edits, default), the real `git diff` of the session folder (Working tree),
  // and the folder's recent commits with per-commit diffs (Commits).
  // "Viewed" folds a file until its diff changes again; comments on diff lines go back to the session as one message.
  const loadLS = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v && typeof v === 'object' ? v : d; } catch { return d; } };
  const saveLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const trimObj = (o, max) => { const k = Object.keys(o); for (const x of k.slice(0, Math.max(0, k.length - max))) delete o[x]; };
  const CHANGES_MODES = ['edits', 'tree', 'commits'];
  S.changesMode = CHANGES_MODES.includes(loadLS('omp-changes', {}).mode) ? loadLS('omp-changes', {}).mode : 'edits';
  S.wt = new Map(); S.gl = new Map(); S.noteEdit = null; S.reviewVer = 0;
  const viewedAll = loadLS('omp-viewed', {}), notesAll = loadLS('omp-review-notes', {});
  const hashStr = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const fileSig = list => list.length + '.' + hashStr(list.map(f => f.diff || '').join('\n'));
  // Path as the agent sees it: relative to the session folder when inside it.
  const relTo = (p, cwd) => { const n = x => String(x || '').replace(/\\/g, '/').replace(/\/+$/, ''); const a = n(p), b = n(cwd); return b && a.toLowerCase().startsWith(b.toLowerCase() + '/') ? a.slice(b.length + 1) : a; };
  // One message, one line per comment: "path:line: note". Removed lines carry their old line number.
  const reviewMessage = (notes, cwd) => [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line).map(n => `${relTo(n.path, cwd)}:${n.line}: ${n.side === 'o' ? '(removed line) ' : ''}${n.text.trim().replace(/\n/g, '\n  ')}`).join('\n');
  // A reload that brings what is shown already (most of them while the agent only streams text) must render nothing:
  // rebuilding a big diff costs the main thread 0.5-4 s and drops any text selection in it. e.ver moves only when the
  // reply or its error does, and the render signatures follow it, not the load time.
  async function loadGitView(e, id, body) {
    try { const d = await api(`/sessions/${encodeURIComponent(id)}/command`, body, { timeout: 60000 }); if (!e.data || e.error || JSON.stringify(d) !== JSON.stringify(e.data)) { e.data = d; e.ver = (e.ver || 0) + 1; } e.error = ''; }
    catch (err) { if (err.message !== e.error) e.ver = (e.ver || 0) + 1; e.error = err.message; }
  }
  async function loadWorktree(id, force) {
    const s = S.store?.sessions.find(x => x.id === id), e = S.wt.get(id) || { base: 'start' };
    // While the session works the folder changes under us: reload at most every 5 s; idle, only when asked. A hidden page
    // waits until it is shown.
    if (e.loading || (!force && (document.hidden || e.at && (Date.now() - e.at < 5000 || e.updatedAt === s?.updatedAt)))) return;
    e.loading = true; S.wt.set(id, e);
    await loadGitView(e, id, { type: 'changes_worktree', base: e.base });
    e.loading = false; e.at = Date.now(); e.updatedAt = s?.updatedAt; update();
  }
  // Commits: branch, upstream, ahead/behind and recent commits of the session folder; same reload policy as the working tree.
  async function loadGitLog(id, force) {
    const s = S.store?.sessions.find(x => x.id === id), e = S.gl.get(id) || { sel: '', commits: new Map() };
    if (e.loading || (!force && (document.hidden || e.at && (Date.now() - e.at < 5000 || e.updatedAt === s?.updatedAt)))) return;
    e.loading = true; S.gl.set(id, e);
    await loadGitView(e, id, { type: 'git_log' });
    e.loading = false; e.at = Date.now(); e.updatedAt = s?.updatedAt; update();
  }
  // A commit's diff never changes, so it is fetched once per session view.
  async function loadCommit(id, sha) {
    const e = S.gl.get(id);
    if (!e || e.commits.has(sha)) return;
    const c = { loading: true }; e.commits.set(sha, c); trim(e.commits, 30);
    try { c.data = await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'git_commit', sha }, { timeout: 60000 }); } catch (err) { c.error = err.message; }
    c.loading = false; S.lastSig = ''; update();
  }
  const modeSeg = mode => `<span class="seg" role="group" aria-label="Changes source">${[['edits', 'Edits', 'Edits the agent made with its edit and write tools'], ['tree', 'Working tree', 'git diff of the session folder, including untracked files'], ['commits', 'Commits', 'Branch and recent commits of the session folder']].map(([m, label, tip]) => `<button class="${mode === m ? 'on' : ''}" aria-pressed="${mode === m}" data-chmode="${m}" title="${tip}">${label}</button>`).join('')}</span>`;
  const layoutSeg = () => `<span class="seg" role="group" aria-label="Diff layout"><button class="${diffMode() === 'unified' ? 'on' : ''}" aria-pressed="${diffMode() === 'unified'}" data-diffmode="unified">Unified</button><button class="${diffMode() === 'split' ? 'on' : ''}" aria-pressed="${diffMode() === 'split'}" data-diffmode="split">Split</button></span>`;
  const requestBtn = notes => notes.length ? `<button class="btn sm primary" data-act="requestChanges" title="Send every comment to the session as one message">Request changes <small>${notes.length}</small></button>` : '';
  function renderCommits(c, src, title, back) {
    loadGitLog(src.id);
    const g = S.gl.get(src.id), d = g?.data, notes = notesAll[c.parent] || [];
    const sel = g?.sel && d?.commits.some(x => x.sha === g.sel) ? g.sel : '', ce = sel ? g.commits.get(sel) : null;
    if (sel && !ce) loadCommit(src.id, sel);
    const track = d ? (d.upstream ? `<span title="Commits ahead of / behind ${esc(d.upstream)}">↑${d.ahead} ↓${d.behind} vs ${esc(d.upstream)}</span>` : '<span>no upstream</span>') : '';
    setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="crumb"><a href="${esc(back)}">← ${esc(title)}</a> <span>/ commits</span></div>
        <h1>Commits</h1><div class="meta">${d ? `<span title="${esc(d.cwd)}">⎇ ${d.branch ? esc(d.branch) : d.head ? `detached at ${esc(d.head.slice(0, 8))}` : 'no commits yet'}</span>${track}${d.dirty ? `<span>${d.dirty} uncommitted ${d.dirty === 1 ? 'change' : 'changes'}</span>` : ''}<span>${d.commits.length >= d.limit ? `latest ${d.limit} commits` : `${d.commits.length} ${d.commits.length === 1 ? 'commit' : 'commits'}`}</span>` : ''}</div></div>
      <div class="actions">${requestBtn(notes)}${modeSeg('commits')}<button class="btn sm ghost" data-act="glReload" aria-label="Reload commits" title="Read git log again">${g?.loading ? '<span class="spinner" style="width:10px;height:10px"></span>' : '↻'}</button>${layoutSeg()}</div>`);
    const err = !d && g?.error;
    const sig = ['commits', c.parent, diffMode(), g?.ver || '', err || '', sel, ce ? (ce.loading ? 'l' : ce.error || 'd') : ''].join('|');
    if (sig === S.lastSig) return;
    S.lastSig = sig;
    if (!d && !err) { $('#thread').innerHTML = '<div class="working"><span class="spinner"></span> Reading git log…</div>'; return; }
    if (err) { $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(err)}</div></div>`; return; }
    if (!d.commits.length) { $('#thread').innerHTML = '<div class="history-note">No commits in this folder yet.</div>'; return; }
    const list = `<div class="changes-index commit-list">${d.commits.map(x => `<a href="#" data-commit="${esc(x.sha)}" class="${x.sha === sel ? 'on' : ''}"${x.sha === sel ? ' aria-current="true"' : ''} title="${esc(x.sha)}"><code class="commit-sha">${esc(x.short)}</code><span class="fd-path">${esc(x.subject)}</span>${x.merge ? '<span class="pill">merge</span>' : ''}${x.session ? '<span class="pill" title="Made since this session started">this session</span>' : ''}<span class="muted commit-who">${esc(x.author)} · <time datetime="${esc(x.date)}" title="${esc(new Date(x.date).toLocaleString())}">${esc(agoText(x.date))}</time></span></a>`).join('')}</div>`;
    let detail = '';
    if (sel) {
      const head = d.commits.find(x => x.sha === sel), cd = ce?.data;
      const files = cd?.files || [], tot = diffStat(files);
      detail = `<section class="commit-detail" id="commit-detail"><div class="commit-head"><code class="commit-sha">${esc(head.short)}</code><b>${esc(head.subject)}</b><span class="muted">${esc(head.author)} · ${esc(new Date(head.date).toLocaleString())}</span>${cd ? `<span class="fd-stat">${files.length} ${files.length === 1 ? 'file' : 'files'} <span class="plus">+${tot.adds}</span> <span class="minus">−${tot.dels}</span></span>` : ''}<button class="btn sm ghost" data-copy-text="${esc(sel)}" title="Copy commit hash" aria-label="Copy commit hash">⧉</button></div>`
        + (cd && cd.message.includes('\n') ? `<pre class="commit-msg">${esc(cd.message.slice(cd.message.indexOf('\n')).trim())}</pre>` : '')
        + (!ce || ce.loading ? '<div class="working"><span class="spinner"></span> Running git show…</div>' : ce.error ? `<div class="msg system err"><div class="bubble">${esc(ce.error)}</div></div>` : !files.length ? '<div class="history-note">This commit changes no files.</div>'
          : `<div class="changes-index">${files.map((f, i) => { const st = diffStat([f]); return `<a href="#" data-jump="cd-${i}"><span class="fd-path">${esc(shortPath(f.path))}</span><span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></a>`; }).join('')}</div>`
            + files.map((f, i) => `<section class="change-file" id="cd-${i}">${fileDiff(f, { edit: 'c:' + sel })}</section>`).join(''))
        + '</section>';
    }
    swapHtml($('#thread'), list + detail);
  }
  function noteRows(parent, path, edit) {
    const list = (notesAll[parent] || []).filter(n => n.path === path && n.edit === edit), ed = S.noteEdit;
    const open = ed && ed.parent === parent && ed.path === path && ed.edit === edit ? ed : null;
    return {
      sig: list.map(n => n.id + n.text).join('\u0001') + (open ? `|${open.side}${open.line}${open.id || ''}` : ''),
      rows: (side, line, cols) => list.filter(n => n.side === side && n.line === line).map(n => open?.id === n.id ? '' : `<tr class="d-note"><td colspan="${cols}"><div class="note"><span class="note-who">Comment · line ${line}${side === 'o' ? ' (removed)' : ''}</span><div class="note-text">${esc(n.text)}</div><span class="note-acts"><button class="btn sm ghost" data-note-edit="${esc(n.id)}">Edit</button><button class="btn sm ghost" data-note-del="${esc(n.id)}">Delete</button></span></div></td></tr>`).join('')
        + (open && open.side === side && open.line === line ? `<tr class="d-note"><td colspan="${cols}"><form class="note-form" data-noteform><textarea name="note" rows="3" maxlength="20000" aria-label="Comment on line ${line}" placeholder="Comment on line ${line}${side === 'o' ? ' (removed)' : ''}"${spell()}>${esc(open.text || '')}</textarea><div class="question-actions"><button class="btn sm primary" type="submit">${open.id ? 'Save comment' : 'Add comment'}</button><button class="btn sm ghost" type="button" data-note-cancel>Cancel</button></div></form></td></tr>` : ''),
    };
  }
  function renderChanges(c) {
    const src = c.parent.startsWith('s:') ? S.store?.sessions.find(x => x.id === c.parent.slice(2)) : null;
    const file = c.parent.startsWith('f:') ? c.parent.slice(2) : '';
    if (src && S.changesMode === 'commits') return renderCommits(c, src, src.title || 'Session', '#/s/' + src.id);
    const pv = file ? S.previews.get(file) : null;
    if (file && !pv) loadPreview(file);
    const tree = !!src && S.changesMode === 'tree', wt = src ? S.wt.get(src.id) : null;
    if (tree) loadWorktree(src.id);
    const waiting = tree ? !wt?.data && !wt?.error : (src && !src.messages) || (file && !pv);
    const messages = src ? src.messages || [] : pv?.messages || [];
    const title = src?.title || S.native.find(n => n.file === file)?.title || pv?.title || 'Session';
    const back = src ? '#/s/' + src.id : '#/f/' + encodeURIComponent(file);
    const byFile = tree ? new Map((wt?.data?.files || []).map(f => [f.path, [f]])) : collectChanges(messages);
    const all = [...byFile.values()].flat();
    const tot = diffStat(all);
    const notes = src ? notesAll[c.parent] || [] : [];
    const mode = tree ? 'tree' : 'edits', vmap = viewedAll[c.parent + '|' + mode] || {};
    const err = tree ? wt?.error : pv?.error;
    setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="crumb"><a href="${esc(back)}">← ${esc(title)}</a> <span>/ changes</span></div>
        <h1>Changes</h1><div class="meta"><span>${byFile.size} ${byFile.size === 1 ? 'file' : 'files'}${tree ? '' : ` · ${all.length} ${all.length === 1 ? 'edit' : 'edits'}`}</span><span class="fd-stat"><span class="plus">+${tot.adds}</span> <span class="minus">−${tot.dels}</span></span>${pv && !src ? '<span>from the last 150 messages</span>' : ''}${tree && wt?.data ? `<span title="${esc(wt.data.cwd)}">git diff vs ${esc(wt.data.baseLabel === 'session start' ? `session start (${wt.data.base.slice(0, 8)})` : wt.data.baseLabel)}${wt.data.untrackedOmitted ? ` · ${wt.data.untrackedOmitted} more untracked files not shown` : ''}</span>` : ''}</div></div>
      <div class="actions">${requestBtn(notes)}${src ? modeSeg(mode) : ''}${tree ? `<select data-wtbase aria-label="Compare with"><option value="start" ${wt?.base !== 'head' ? 'selected' : ''}>vs session start</option><option value="head" ${wt?.base === 'head' ? 'selected' : ''}>vs HEAD</option></select><button class="btn sm ghost" data-act="wtReload" aria-label="Reload working tree diff" title="Run git diff again">${wt?.loading ? '<span class="spinner" style="width:10px;height:10px"></span>' : '↻'}</button>` : ''}${layoutSeg()}</div>`);
    const sig = ['changes', c.parent, mode, diffMode(), waiting ? 'wait' : err || '', S.reviewVer, tree ? wt?.ver : all.map(f => f.path + ':' + f.op + ':' + (f.diff?.length || 0) + ':' + f.at).join('\n')].join('|');
    if (sig === S.lastSig) return;
    // A comment being typed must not be wiped by a poll; the page catches up once it is saved or cancelled.
    if (S.noteEdit && $('#thread')?.querySelector?.('[data-noteform]') && S.lastSig.startsWith(['changes', c.parent, mode, diffMode()].join('|'))) return;
    if (waiting) { S.lastSig = sig; $('#thread').innerHTML = `<div class="working"><span class="spinner"></span> ${tree ? 'Running git diff…' : 'Reading session…'}</div>`; return; }
    if (err) { S.lastSig = sig; $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(err)}</div></div>`; return; }
    if (!byFile.size) { S.lastSig = sig; $('#thread').innerHTML = `<div class="history-note">${tree ? 'No differences in the working tree.' : 'No file edits recorded in this session yet.'}</div>`; return; }
    const files = [...byFile].map(([p, list]) => { const fs = fileSig(list); return { p, list, fs, viewed: vmap[p] === fs, n: notes.filter(x => x.path === p).length }; });
    swapHtml($('#thread'), `<div class="changes-index">${files.map(({ p, list, viewed, n }, i) => { const st = diffStat(list); return `<a href="#" data-jump="fd-${i}" class="${viewed ? 'viewed' : ''}"><span class="fd-path">${viewed ? '<span aria-label="Viewed">✓</span> ' : ''}${esc(shortPath(p))}</span><span class="muted">${n ? `${n} ${n === 1 ? 'comment' : 'comments'} · ` : ''}${list.length > 1 ? list.length + ' edits' : ''}</span><span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></a>`; }).join('')}</div>`
      + files.map(({ p, list, fs, viewed, n }, i) => { const st = diffStat(list), del = list.at(-1).op === 'delete';
        return `<section class="change-file${viewed ? ' viewed' : ''}" id="fd-${i}" data-cpath="${esc(p)}"><div class="cf-head"><label class="cf-viewed"><input type="checkbox" data-viewed="${esc(fs)}" ${viewed ? 'checked' : ''}> Viewed</label>${del ? `<span class="fd-path" title="${esc(p)}">${esc(shortPath(p))}</span>` : openLink(p, firstChange(list.at(-1).diff), esc(shortPath(p)), 'fd-path')}${n ? `<span class="pill">${n} ${n === 1 ? 'comment' : 'comments'}</span>` : ''}<span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></div>`
          + (viewed ? '' : list.map((f, j) => { const edit = tree ? 'wt' : String(j), review = src ? noteRows(c.parent, p, edit) : null;
            return fileDiff(f, { edit, review, reviewSig: review?.sig, meta: tree ? '' : list.length > 1 ? `<span class="muted fd-when">edit ${j + 1}/${list.length} · ${esc(clock(f.at))}</span>` : `<span class="muted fd-when">${esc(clock(f.at))}</span>` }); }).join('')) + '</section>'; }).join(''));
    S.lastSig = sig;
    $('#thread')?.querySelector?.('[data-noteform] textarea')?.focus();
    const place = threadWin.view !== S.view ? readPlaces.get(S.view) : null;
    threadWin.view = S.view;
    if (place) restorePlace(place);
  }
  function setViewed(parent, path, sig, on) {
    const k = parent + '|' + (S.changesMode === 'tree' && parent.startsWith('s:') ? 'tree' : 'edits'), m = viewedAll[k] ||= {};
    if (on) m[path] = sig; else delete m[path];
    delete viewedAll[k]; viewedAll[k] = m; trimObj(viewedAll, 200); saveLS('omp-viewed', viewedAll);
    S.reviewVer++; S.lastSig = ''; update();
  }
  function saveNote(form) {
    const ed = S.noteEdit, text = form.elements.note.value.trim();
    if (!ed) return;
    const list = notesAll[ed.parent] ||= [];
    if (ed.id) { const n = list.find(x => x.id === ed.id); if (n && text) n.text = text; else if (n) list.splice(list.indexOf(n), 1); }
    else if (text) list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), path: ed.path, edit: ed.edit, side: ed.side, line: ed.line, text });
    if (!list.length) delete notesAll[ed.parent];
    trimObj(notesAll, 100); saveLS('omp-review-notes', notesAll);
    S.noteEdit = null; S.reviewVer++; S.lastSig = ''; update();
  }
  async function requestChanges(parent) {
    const s = S.store?.sessions.find(x => 's:' + x.id === parent), notes = notesAll[parent] || [];
    const view = 'session:' + s?.id;
    if (!s || !notes.length || S.sending.has(view)) return;
    const live = ['running', 'queued'].includes(s.status);
    S.sending.set(view, {});
    try {
      await api(`/sessions/${encodeURIComponent(s.id)}/command?lean=1`, { type: live ? 'steer' : 'prompt', message: reviewMessage(notes, s.cwd) });
      delete notesAll[parent]; saveLS('omp-review-notes', notesAll); S.noteEdit = null; S.reviewVer++;
      toast(`Sent ${notes.length} ${notes.length === 1 ? 'comment' : 'comments'}${live ? ' as a steer' : ''}`);
      location.hash = '#/s/' + s.id; await refresh();
    } catch (e) { toast(e.message, 'err'); }
    finally { S.sending.delete(view); S.lastSig = ''; update(); }
  }

  // ---------- background tasks & plan (side panel) ----------
  function countTasks(s) {
    let total = 0, done = 0;
    for (const ph of s?.todos || []) for (const t of ph.tasks || []) { total++; if (t.status === 'completed') done++; }
    return { total, done };
  }
  function planPhases(s, editable) {
    const icon = st => st === 'completed' ? '✓' : st === 'in_progress' ? '◉' : st === 'blocked' ? '⊘' : st === 'abandoned' ? '✕' : '○';
    const label = st => ({ pending: 'Pending', in_progress: 'In progress', completed: 'Done', blocked: 'Blocked', abandoned: 'Dropped' })[st] || st;
    return (s?.todos || []).map((ph, p) => `<div class="phase"><b>${esc(ph.name || 'Tasks')}</b>${(ph.tasks || []).map((t, i) => `<div class="task ${esc(t.status)}">${editable ? `<button type="button" class="todo-mark" data-todo="${p}:${i}" title="${esc(label(t.status))}. Click to change" aria-label="${esc(label(t.status))}: ${esc(t.content)}. Change status">${icon(t.status)}</button>` : `<i>${icon(t.status)}</i>`}<span${t.blocker ? ` title="${esc('Blocked: ' + t.blocker)}"` : ''}>${esc(t.content)}</span></div>`).join('')}</div>`).join('');
  }
  function renderChatPlan(s) {
    const el = $('#chatPlan');
    const { total, done } = countTasks(s);
    const mode = s?.planMode, supported = mode?.available === true;
    const showPlan = s && (supported || s._planSupported === true && mode?.available !== false);
    el.hidden = !total && (phone() || !showPlan);
    if (el.hidden) return;
    const active = (s?.todos || []).flatMap(ph => ph.tasks || []).filter(t => t.status === 'in_progress');
    const busy = S.planBusy.has(s?.id) || ['running', 'queued'].includes(s?.status) || s?._task || s?._bash;
    const proposal = s?._planReview, pending = proposal && !S.planSubmitted.has(s.id + ':' + proposal.id);
    const task = active.map(t => t.content).join(' · ');
    const modeLabel = supported ? pending ? 'Awaiting approval · read-only' : mode.enabled ? 'On · read-only planning' : mode.paused ? 'Paused' : 'Off' : s?._planSupported === false ? 'Requires updated OMP RPC support' : mode?.available === false ? 'Disabled in OMP settings (plan.enabled)' : 'Enable read-only planning before your first prompt';
    const controls = !phone() && showPlan ? `<div class="native-plan">
      ${s._planSupported !== false && mode?.available !== false ? `<button class="btn sm ghost" data-plan-toggle="${esc(s.id)}" aria-pressed="${!!mode?.enabled}" title="${esc(modeLabel + (mode?.workflow ? ' · ' + mode.workflow : ''))} (Alt+Shift+P)" ${busy ? 'disabled' : ''}>Plan mode: ${mode?.enabled ? 'On' : mode?.paused ? 'Paused' : 'Off'}</button>` : ''}
      ${supported && mode.enabled && !pending ? `<button class="btn sm ghost" data-plan-review="${esc(s.id)}" ${busy ? 'disabled' : ''}>Reopen review</button>` : ''}
    </div>` : '';
    setIfChanged(el, controls + (total ? `<button class="chat-plan-link" type="button" data-act="openPlan" aria-label="Task plan: ${done} of ${total} done" title="${esc(task || 'Open task plan')}"><strong>Tasks <span>${done}/${total}</span></strong>${task ? `<span class="chat-plan-current">${esc(task)}</span>` : ''}</button>` : ''));
  }
  const bgFile = () => {
    const c = current();
    // A Claude Code or Codex CLI session has no OMP session file: its subagents come from /background?session=<id> (key "claude:<id>").
    if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); return s?.engine === 'claude' || s?.engine === 'codex' ? 'claude:' + s.id : s?.sessionFile || ''; }
    return c.kind === 'native' ? c.file : '';
  };
  // ---------- advisor ----------
  S.advTx = new Map();
  function advisorFiles(file) { return (S.bg.get(file)?.data?.subagents || []).filter(x => x.advisor); }
  async function loadAdvisorTx(file) {
    if (!S.advReviews || S.advHidden) return;
    for (const a of advisorFiles(file)) {
      const e = S.advTx.get(a.file) || {};
      if (e.loading || (e.updatedAt === a.updatedAt && e.data) || (e.at && Date.now() - e.at < 4000)) continue;
      e.loading = true; S.advTx.set(a.file, e);
      try { e.data = await api('/transcript?file=' + encodeURIComponent(a.file)); e.updatedAt = a.updatedAt; } catch { }
      e.loading = false; e.at = Date.now();
      S.lastSig = ''; update();
    }
  }
  function withAdvisor(messages, file) {
    if (!file) return messages;
    if (!S.advReviews || S.advHidden) return messages;
    const extra = [];
    for (const a of advisorFiles(file)) {
      const name = a.name === '__advisor' || a.name === '__advisor.default' ? '' : a.name.slice('__advisor.'.length);
      for (const m of S.advTx.get(a.file)?.data?.messages || []) if (['thinking', 'tool', 'assistant'].includes(m.role)) extra.push({ ...m, adv: name || 'advisor', id: 'adv-' + m.id });
    }
    if (!extra.length) return messages;
    const t = m => new Date(m.at).getTime() || 0;
    const since = messages.length ? t(messages[0]) : 0;
    // Unread steers stay last: sorting by their send time would put them back into the middle of the live turn.
    let end = messages.length;
    while (end > 0 && unreadSteer(messages[end - 1])) end--;
    return [...messages.slice(0, end), ...extra.filter(m => t(m) >= since)].map((m, i) => [m, i]).sort((a, b) => t(a[0]) - t(b[0]) || a[1] - b[1]).map(x => x[0]).concat(messages.slice(end));
  }
  function advisorReview(group) {
    if (!S.advReviews || S.advHidden) return '';
    const thoughts = group.filter(m => m.role === 'thinking').length, tools = group.filter(m => m.role === 'tool').length, replies = group.filter(m => m.role === 'assistant');
    const who = [...new Set(group.map(m => m.adv))].join(', ');
    const open = rowOpen.get('adv:' + group[0].id);
    const bits = [thoughts ? `${thoughts} thought${thoughts === 1 ? '' : 's'}` : '', tools ? `${tools} tool call${tools === 1 ? '' : 's'}` : '', replies.length ? `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}` : ''].filter(Boolean).join(' · ');
    const body = [];
    for (let i = 0; i < group.length; i++) {
      if (group[i].role === 'assistant') { body.push(`<div class="adv-reply md">${md(group[i].text)}</div>`); continue; }
      const g = [];
      while (i < group.length && group[i].role !== 'assistant') g.push(group[i++]);
      i--;
      body.push(activityBlock(g, false));
    }
    return `<details class="advisor-review" data-remember="adv:${esc(group[0].id)}" ${open ? 'open' : ''}><summary><span class="adv-icon">⚑</span> Advisor review${who && who !== 'advisor' ? ' · ' + esc(who) : ''} <span class="muted">${esc(bits)}</span><time>${esc(clock(group[0].at))}</time></summary><div class="adv-body">${body.join('')}</div></details>`;
  }
  // OMP's /advisor status names only provider/id; the reasoning level lives in the configured role (provider/id:level).
  function advisorModelLabel(sel) {
    const role = splitSel(S.advCfg?.model);
    return modelLabel(sel, role.sel === sel ? role.thinking : '');
  }
  function advisorChip(s) {
    const a = s.advisor;
    const label = !a ? 'Advisor' : !a.enabled ? 'Advisor off' : a.noModel ? 'Advisor: no model' : 'Advisor' + (a.model ? ' · ' + advisorModelLabel(a.model.split(', ')[0]) : ' on');
    return `<button class="model-chip adv-chip ${a?.enabled && !a.noModel ? 'on' : ''}" data-act="advMenu" title="${esc(label)}: a second model that reviews each turn"><span aria-hidden="true">⚑</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button>`;
  }
  async function openAdvMenu(btn) {
    closeThinkMenu();
    // Claim the menu before the await: a second click closes it instead of stacking another one.
    const el = document.createElement('div');
    el.id = 'advMenu'; el.className = 'think-menu adv-menu'; el._btn = btn; el.style.visibility = 'hidden';
    document.body.appendChild(el);
    const view = S.view;
    try { S.advCfg = await api('/advisor'); } catch { }
    const c = current();
    const s = c.kind === 'session' && S.store?.sessions.find(x => x.id === c.id);
    if (!s || !el.isConnected || S.view !== view || !btn.isConnected) { el.remove(); return; }
    const a = s.advisor || {};
    const role = S.advCfg?.model;
    const files = advisorFiles(s.sessionFile || '');
    const pct = a.contextWindow ? Math.round(a.contextTokens / a.contextWindow * 100) : null;
    el.innerHTML = `<div class="tm-head">Advisor</div>
      <label class="adv-toggle"><span>Hide all advisor output in chat (advisor keeps running)</span><span class="switch"><input type="checkbox" data-advhidden ${S.advHidden ? 'checked' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>Show advisor reviews in chat</span><span class="switch"><input type="checkbox" data-advreviews ${S.advReviews ? 'checked' : ''} ${S.advHidden ? 'disabled' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>Important notes only (concern + blocker)</span><span class="switch"><input type="checkbox" data-advimportant ${S.advImportant ? 'checked' : ''} ${S.advHidden ? 'disabled' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>${a.enabled && !a.noModel ? 'On for this session' : a.noModel ? 'On, but no model set' : s.advisor ? 'Off for this session' : 'Status unknown'}</span><span class="switch"><input type="checkbox" data-advset ${a.enabled ? 'checked' : ''}><span></span></span></label>
      <div class="adv-info">${a.model ? `<div>Model <b title="${esc(a.model)}">${esc(a.model.split(', ').map(advisorModelLabel).join(', '))}</b></div>` : role ? `<div>Model <b title="${esc(role)}">${esc(advisorModelLabel(splitSel(role).sel))}</b> <span class="muted">from ${esc(S.advCfg.source)}</span></div>` : '<div>No advisor model set yet.</div>'}
        ${pct != null ? `<div>Context ${fmtTokens(a.contextTokens)} / ${fmtTokens(a.contextWindow)} (${pct}%)</div>` : ''}${typeof a.cost === 'number' ? `<div>Spend $${a.cost.toFixed(4)}</div>` : ''}${a.state && a.enabled ? `<div>State: ${esc(a.state)}</div>` : ''}</div>
      <button data-advact="model"><span aria-hidden="true">◆</span> Change advisor model…</button>
      <button data-advact="status"><span aria-hidden="true">↻</span> Refresh status</button>
      ${files.map(f => `<button data-sub="${esc(f.file)}"><span aria-hidden="true">▸</span> Open ${esc(f.name === '__advisor' ? 'advisor' : f.name.slice(10))} transcript</button>`).join('')}
      <div class="adv-note">Changing the model updates ${S.advCfg?.source === 'WATCHDOG.yml' ? 'your <code>WATCHDOG.yml</code>' : 'the <code>advisor</code> model role'} (all sessions) and restarts this session's OMP while it is idle.</div>`;
    placeMenu(el, btn);
    el.style.visibility = '';
    el.querySelector('input,button')?.focus();
  }
  async function advisorAction(action, model) {
    const c = current();
    if (c.kind !== 'session') return;
    closeThinkMenu();
    try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'advisor', action, model }); if (action === 'model') S.advCfg = null; await refresh(); }
    catch (err) { toast(err.message, 'err'); }
  }
  // The viewed live session (null on native/history pages): its subagentList comes with every poll.
  const bgSession = () => { const c = current(); return c.kind === 'session' ? S.store?.sessions.find(x => x.id === c.id) || null : null; };
  async function loadBg(file, force) {
    if (!file) return;
    const e = S.bg.get(file) || {};
    const s = bgSession();
    const running = bgJobs(e.data, s).some(j => j.status === 'running');
    const live = ['running', 'queued'].includes(s?.status);
    const wait = live || running ? 3000 : 20000;
    // Conditional (e.etag): an unchanged reply is a 304 that keeps e.data. A hidden page waits until it is shown.
    if (e.loading || (!force && (document.hidden || e.at && Date.now() - e.at < wait))) return;
    e.loading = true; S.bg.set(file, e);
    try { const d = await api(file.startsWith('claude:') ? '/background?session=' + encodeURIComponent(file.slice(7)) : '/background?file=' + encodeURIComponent(file), undefined, { etag: e.etag ||= { tag: '' } }); if (d) e.data = d; e.error = ''; } catch (err) { e.error = err.message; }
    e.loading = false; e.at = Date.now();
    update();
  }
  // A running subagent's timer counts from its transcript's start; one not yet written counts from when we first saw it.
  const seenAt = new Map();
  const firstSeen = id => { if (!seenAt.has(id)) { seenAt.set(id, new Date().toISOString()); trim(seenAt, 500); } return seenAt.get(id); };
  // data: the /background reply for the session's file (null before the first one, after a failed one, or while the
  // session has no file yet). s: the live session, whose subagentList (polled with the store) is the registry the
  // reply's agents came from, and fresher: its entries fill in agents the reply lacks and update the status of those it
  // has. Without a reply, a registry entry counts as running unless the session's OMP has stopped (paused, done).
  function bgJobs(data, s) {
    const live = data ? data.live : !!s && !['paused', 'done'].includes(s.status);
    const agents = (data?.agents || []).map(a => ({ ...a }));
    for (const r of s?.subagentList || []) { if (!r.id) continue; const a = agents.find(x => x.id === r.id); if (a) Object.assign(a, r); else agents.push({ ...r }); }
    const jobs = (data?.tasks || []).map(j => ({ ...j }));
    // Live registry entries carry progress for subagents that are still working.
    for (const a of agents) {
      const j = jobs.find(x => x.id === a.id);
      const status = /run|pend|start|queue/i.test(a.status) ? 'running' : /fail|error|abort/i.test(a.status) ? 'error' : /stop|cancel|kill/i.test(a.status) ? 'cancelled' : a.status ? 'done' : '';
      const p = a.progress || {};
      // A task's transcript not on this machine (a collab guest's: the host's) is the one its roster entry names.
      // For local subagents the scan usually finds it; registry sessionFile fills the gap when the scan hasn't yet.
      if (j) { if (status === 'running' && live) j.status = 'running'; j.live = a; if (!j.transcript && a.sessionFile) j.transcript = a.sessionFile; if (!j.model) { j.model = a.model || p.model; j.thinking = a.thinkingLevel || p.effort; } }
      else if (a.id) jobs.push({ id: a.id, type: 'task', agent: a.agent, title: a.description || a.id, status: live || (a.steerable === false && status && status !== 'running') ? status || 'running' : 'stale', startedAt: a.startedAt || p.startedAt || firstSeen(a.id), durationMs: a.durationMs || (status !== 'running' ? p.durationMs : undefined), transcript: a.sessionFile, model: a.model || p.model, thinking: a.thinkingLevel || p.effort, cost: a.cost || p.cost, costEstimated: !!p.costEstimated, summary: a.result || p.summary, live: a });
    }
    // A registry entry newer than the reply may already have its transcript listed there: one card per subagent.
    for (const x of data?.subagents || []) if (!x.advisor && !jobs.some(j => j.id === x.name)) jobs.push({ id: x.name, type: 'task', agent: 'subagent', title: x.name, status: 'done', transcript: x.file, model: x.model, thinking: x.thinking, cost: x.cost, summary: x.result, startedAt: x.updatedAt, finishedAt: x.updatedAt });
    return jobs;
  }
  const since = iso => { const ms = Date.now() - new Date(iso).getTime(); return isFinite(ms) ? fmtMs(Math.max(0, Math.round(ms / 1000) * 1000)) : ''; };
  const firstLine = s => String(s || '').split('\n').map(l => l.trim()).find(l => l && !/^#/.test(l) && !(l.endsWith(':') && l.length < 48)) || '';
  // Why a Claude Code subagent card has no Steer (shown on the card and in its transcript).
  const CLAUDE_NO_STEER = 'Claude Code has no way to send a message to a running subagent (its headless mode does not support send_task_message). Stop the subagent, or tell the main conversation what to change.';
  function jobCard(j) {
    const running = j.status === 'running';
    const kind = j.type === 'bash' ? 'Bash' : j.agent && j.agent !== 'task' ? `Agent · ${j.agent}` : 'Subagent';
    const time = running ? since(j.startedAt) : fmtMs(j.durationMs) || (j.finishedAt ? agoText(j.finishedAt) : '');
    const live = j.live?.progress || {};
    const liveLine = running ? [live.currentTool && `▸ ${live.currentTool}`, live.lastIntent || live.intent, live.toolCount && `${live.toolCount} tools`].filter(Boolean).join(' · ') : '';
    const desc = j.type === 'bash' ? '' : firstLine(j.title !== j.id ? j.title : j.task).replace(/^#+\s*/, '');
    const output = j.output || j.summary || '';
    return `<div class="job ${esc(j.status)}" data-key="job:${esc(j.id)}">
      <div class="job-top"><span class="dot ${running ? 'running' : j.status === 'error' ? 'error' : j.status === 'stale' ? 'paused' : 'done'}"></span><b title="${esc(j.id)}">${esc(j.type === 'bash' ? (j.title || j.id) : j.id)}</b><span class="dur">${esc(time)}</span>${j.transcript ? `<button class="btn sm ghost job-watch" data-sub="${esc(j.transcript)}" aria-label="${running ? 'Watch' : 'Open'} subagent" title="${running ? 'Watch' : 'Open'} subagent transcript">${running ? 'Watch' : 'Open'} →</button>` : ''}</div>
      <div class="job-sub">${esc(kind)}${j.model ? ' · ' + esc(modelLabel(j.model, j.thinking)) : ''}${j.cost > 0 ? ' · ' + (j.costEstimated ? '≈' : '') + usd4(j.cost) : ''}${j.status === 'stale' ? ' · no longer tracked' : j.status === 'cancelled' ? ' · cancelled' : j.status === 'error' ? ' · failed' : ''}</div>
      ${desc ? `<div class="job-desc" title="${esc(desc.slice(0, 600))}">${esc(desc.slice(0, 220))}</div>` : ''}
      ${liveLine ? `<div class="job-live" title="${esc(liveLine)}">${esc(liveLine)}</div>` : ''}
      ${running && j.type !== 'bash' && j.live?.id && current().kind === 'session' ? (j.live.steerable === false
        ? `<div class="job-acts"><button class="btn sm ghost danger" data-substop="${esc(j.live.id)}" data-subclaude="1" aria-label="Stop subagent ${esc(j.id)}" title="Stops only this subagent; the main turn keeps going">Stop subagent</button><span class="muted job-note" title="${esc(CLAUDE_NO_STEER)}">No Steer: Claude Code can't message a running subagent</span></div>`
        : `<div class="job-acts"><button class="btn sm ghost" data-substeer="${esc(j.live.id)}" aria-label="Steer subagent ${esc(j.id)}">Steer…</button><button class="btn sm ghost danger" data-substop="${esc(j.live.id)}" aria-label="Stop subagent ${esc(j.id)}">Stop</button></div>`) : ''}
      ${running && j.live?.thinking ? `<details class="job-out job-thought" data-key="job-thought:${esc(j.id)}"><summary>Reasoning</summary><pre>${esc(j.live.thinking)}</pre></details>` : ''}
      ${j.command ? `<pre class="job-cmd">${esc(j.command.slice(0, 600))}${j.command.length > 600 ? `\n… ${j.command.length - 600} more characters` : ''}</pre>` : ''}
      ${output && !running ? `<details class="job-out"><summary>Output</summary><pre>${esc(output.slice(0, 6000))}${output.length > 6000 ? `\n… showing the first 6000 of ${output.length} characters${j.transcript ? '. Open the subagent for the full transcript.' : ''}` : ''}</pre></details>` : ''}
    </div>`;
  }
  function renderSide(s) {
    const el = $('#tasks');
    if (!el) return;
    const file = bgFile();
    const e = file ? S.bg.get(file) : null;
    const jobs = bgJobs(e?.data, s);
    const advisors = (e?.data?.subagents || []).filter(x => x.advisor);
    // Latest activity first. startedAt only counts when nothing better is known: it can be when this page first saw the job.
    const lastActivity = j => j.status !== 'running' && Date.parse(j.finishedAt) || Math.max(Date.parse(j.updatedAt) || 0, j.live?.lastUpdate || 0) || Date.parse(j.startedAt) || 0;
    const byActivity = jobs.map(j => [lastActivity(j), j]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
    const running = byActivity.filter(j => j.status === 'running');
    const finished = byActivity.filter(j => j.status !== 'running');
    const { total, done } = countTasks(s);
    // One source for the panel and its top-bar button (sideButton reads it right after): activity is anything the
    // Activity tab lists. A failed /background read keeps the last reply's jobs and the live registry's.
    const activity = !!(jobs.length || advisors.length);
    S.sideCounts = { running: running.length, jobs: jobs.length, advisors: advisors.length, total, activity };
    el.hidden = !(S.sideOpen && (total || activity));
    const tab = total && S.sideTab === 'plan' ? 'plan' : 'activity';
    // Finished splits into subagents and background tasks (bash jobs): the filter shows one kind, All shows both as
    // separate groups. The filter only appears when both kinds are there.
    const finKinds = [['subagent', 'Subagents', finished.filter(j => j.type !== 'bash')], ['bash', 'Background tasks', finished.filter(j => j.type === 'bash')]];
    const finKind = finKinds.some(([k, , list]) => k === S.finishedKind && list.length) ? S.finishedKind : 'all';
    const finList = list => { const shown = list.slice(0, 60); return shown.map(jobCard).join('') + (list.length > shown.length ? `<div class="side-empty">and ${list.length - shown.length} older</div>` : ''); };
    const bothKinds = finKinds.every(([, , list]) => list.length);
    const finFilter = bothKinds ? `<div class="side-tabs finished-filter" role="group" aria-label="Show finished">${[['all', 'All', finished], ...finKinds].map(([k, label, list]) => `<button type="button" class="${finKind === k ? 'on' : ''}" aria-pressed="${finKind === k}" data-act="finishedKind" data-kind="${k}">${label} <small>${list.length}</small></button>`).join('')}</div>` : '';
    const finBody = finKind === 'all'
      ? (bothKinds ? finKinds.map(([, label, list]) => `<div class="side-label finished-kind">${label} <span>${list.length}</span></div>${finList(list)}`).join('') : finList(finished))
      : finList(finKinds.find(([k]) => k === finKind)[2]);
    setIfChanged(el, `<div class="side-head"><div class="side-tabs" role="group" aria-label="Session panel"><button type="button" class="${tab === 'plan' ? 'on' : ''}" aria-pressed="${tab === 'plan'}" data-act="sideTab" data-tab="plan" ${total ? '' : 'disabled'}>Plan${total ? ` <small>${done}/${total}</small>` : ''}</button><button type="button" class="${tab === 'activity' ? 'on' : ''}" aria-pressed="${tab === 'activity'}" data-act="sideTab" data-tab="activity">Activity${running.length ? ` <small>${running.length}</small>` : ''}</button></div><button class="btn sm ghost" data-act="closeSide" aria-label="Close panel">✕</button></div>
      ${tab === 'plan' ? `<div class="side-plan"><div class="side-plan-progress"><span>${done} of ${total} complete</span><progress value="${done}" max="${total}"></progress></div>${planPhases(s, current().kind === 'session')}${current().kind === 'session' ? '<button class="btn sm ghost todo-clear" data-act="clearTodos">Clear task plan</button>' : ''}</div>` :
        `${jobs.length ? `${e?.error ? `<div class="side-sec"><div class="side-empty">Could not read background work: ${esc(e.error)}</div></div>` : ''}<div class="side-sec"><div class="side-label">Running <span>${running.length}</span></div>${running.map(jobCard).join('') || '<div class="side-empty">Nothing running right now.</div>'}</div>
      ${finished.length ? `<details class="side-sec" ${S.finishedOpen ? 'open' : ''} data-finished><summary class="side-label">Finished <span>${finished.length}</span></summary>${finFilter}${finBody}</details>` : ''}` : `<div class="side-sec"><div class="side-empty">${e?.error ? 'Could not read background work: ' + esc(e.error) : 'No background work yet.'}</div></div>`}
      ${advisors.length ? `<div class="side-sec"><div class="side-label">Advisors <span>${advisors.length}</span></div>${advisors.map(x => `<div class="job"><div class="job-top"><b>${esc(x.name === '__advisor' ? 'Default' : x.name.slice('__advisor.'.length))}</b><span class="dur">${esc(ago(x.updatedAt))}</span></div>${x.model ? `<div class="job-sub">${esc(modelName(x.model))}</div>` : ''}<button class="btn sm ghost job-open" data-sub="${esc(x.file)}">Open transcript →</button></div>`).join('')}</div>` : ''}`}`);
    // A live Reasoning box follows new text until the user scrolls it (swapHtml keeps it pinned while it sits at the bottom).
    el.querySelectorAll('.job-thought[open] pre').forEach(p => { if (!touched.has(p)) p.scrollTop = p.scrollHeight; });
  }
  function changesButton(messages, key) {
    const files = new Set();
    for (const m of messages) for (const f of realFiles(m.tool)) files.add(f.path);
    if (!files.size) return '';
    return `<a class="btn sm ghost" href="#/changes/${encodeURIComponent(key)}" title="Review every file this session changed" aria-label="${files.size} ${files.size === 1 ? 'file' : 'files'} changed">± <span class="lbl">${files.size} ${files.size === 1 ? 'file' : 'files'} changed</span></a>`;
  }
  function sideButton() {
    const c = S.sideCounts || {};
    if (!c.activity) return '';
    const bits = [c.running ? `<span class="badge live">${c.running} running</span>` : c.jobs ? `${c.jobs} background` : '', c.advisors ? `${c.advisors} advisor${c.advisors === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    return `<button class="btn sm ghost ${S.sideOpen && (S.sideTab === 'activity' || !c.total) ? 'on' : ''}" data-act="side" title="Background tasks and advisors" aria-label="Background tasks and advisors${bits ? ': ' + bits.replace(/<[^>]+>/g, '') : ''}">⧉ <span class="lbl">${bits}</span></button>`;
  }

  // ---------- subagent transcript ----------
  async function loadSub(file, force) {
    const e = S.subs.get(file) || {};
    // Quiet transcripts (no activity for 2 minutes) back off to every 30 s instead of stopping for good.
    const quiet = e.data && e.data.active !== true && Date.now() - new Date(e.data.updatedAt).getTime() > 120000;
    if (e.loading || (!force && e.at && Date.now() - e.at < (quiet ? 30000 : 4000))) return;
    e.loading = true; S.subs.set(file, e);
    // Conditional (e.etag): a transcript that has not changed is a 304 that keeps e.data.
    try { const d = await api('/transcript?file=' + encodeURIComponent(file), undefined, { etag: e.etag ||= { tag: '' } }); if (d) e.data = d; e.error = ''; } catch (err) { e.error = err.message; }
    e.loading = false; e.at = Date.now();
    update();
  }
  function renderSub(file) {
    const e = S.subs.get(file);
    const parent = S.subParent.get(file);
    const d = e?.data;
    const claude = d?.engine === 'claude' || d?.engine === 'codex';
    const name = claude && d.title ? d.title : base(file).replace(/\.jsonl$/, '');
    const advisor = subAdvisor(file);
    const active = !advisor && d && (d.active ?? Date.now() - new Date(d.updatedAt).getTime() < 120000);
    setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><div class="crumb">${parent ? `<a href="${esc(parent.hash)}">← ${esc(parent.title)}</a>` : '<a href="#/new">← Home</a>'} <span>/ ${advisor ? 'advisor' : 'subagent'}</span></div>
        <h1 title="${esc(name)}">◈ ${esc(advisor ? 'Advisor · ' + (name === '__advisor' ? 'Default' : name.slice('__advisor.'.length)) : name)}</h1>${metaHtml(d?.cwd || '', `<span class="pill ${active ? 'running' : ''}">${active ? 'Active' : advisor ? 'Advisor' : 'Subagent'}</span>${d?.model ? `<span>◆ ${esc(modelLabel(d.model, d.thinking))}</span>` : ''}${d ? `<span>updated ${esc(agoText(d.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`, false)}</div>
      <div class="actions"><div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More">⋯</button><div class="menu-pop">
        <button data-copy-text="${esc(file)}">Copy transcript path</button>
        <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button></div></div></div>`);
    if (!e?.data) { $('#thread').innerHTML = e?.error ? `<div class="msg system err"><div class="bubble">${esc(e.error)}</div></div>` : `<div class="working"><span class="spinner"></span> Reading ${advisor ? 'advisor' : 'subagent'} transcript…</div>`; return; }
    let result = (d.result || '').trim();
    if (/^[[{]/.test(result)) result = '```json\n' + result + '\n```';
    const tail = result ? `<div class="sub-result"><div class="side-label">Result</div><div class="md">${md(result)}</div></div>` : '';
    const owner = !advisor && subOwner(file);
    renderThread(d.messages || [], active ? 'running' : 'history', file, { head: `<div class="history-note">${owner ? 'Transcript' : 'Read-only transcript'} of ${advisor ? 'an advisor reviewing' : 'a subagent started by'} ${parent ? `<a href="${esc(parent.hash)}">${esc(parent.title)}</a>` : 'its parent session'}.</div>`, tail, extra: result.length, speaker: advisor ? 'Advisor' : 'OMP' });
    const line = $('#statusLine');
    setIfChanged(line, `<span class="grow">${advisor ? 'Advisors review the parent session. Manage them from the parent chat.' : claude ? 'Claude Code subagent: Stop it from the parent’s Activity panel. Steering and messages are not available: ' + esc(CLAUDE_NO_STEER) : owner ? 'Messages go to this subagent, not its parent: a running one is steered, a finished one starts a new turn.' : 'Subagents run inside their parent session. Stop or steer a running one from the parent’s Activity panel.'}</span>${parent ? `<a class="btn sm" href="${esc(parent.hash)}">Back to parent</a>` : ''}`);
    renderSubComposer(file);
  }
  const subAdvisor = file => { const name = base(file).replace(/\.jsonl$/, ''); return name === '__advisor' || name.startsWith('__advisor.'); };
  // The companion session whose OMP started this subagent: its transcript sits in that session's artifact folder.
  const subOwner = file => S.store?.sessions.find(s => { const root = s.sessionFile?.replace(/\.jsonl$/, ''); return root && file.startsWith(root) && /[\\/]/.test(file[root.length] || ''); }) || null;
  // OMP's Agent Hub chat (TUI, Tern): the user talks to the subagent itself; the parent's OMP must be running to reach it.
  function renderSubComposer(file) {
    const owner = !subAdvisor(file) && subOwner(file), input = $('#input'), composer = $('.composer');
    if (!input || !composer) return;
    composer.hidden = !owner;
    if (!owner) return;
    const live = !['paused', 'done'].includes(owner.status), sending = S.sending.has(S.view);
    const placeholder = live ? 'Message this subagent…' : 'Continue the parent session to message this subagent';
    if (input.placeholder !== placeholder) input.placeholder = placeholder;
    input.readOnly = !live;
    $('#hint').textContent = live ? 'Enter sends to the subagent · Shift+Enter new line' : '';
    setIfChanged($('#buttons'), `<button class="btn primary" data-act="send" ${live && input.value.trim() && !sending ? '' : 'disabled'}>${sending ? 'Sending…' : 'Send ↵'}</button>`);
  }
  function openSub(file) {
    const c = current();
    if (c.kind === 'session' || c.kind === 'native') {
      const title = c.kind === 'session' ? S.store?.sessions.find(x => x.id === c.id)?.title : (S.native.find(n => n.file === c.file)?.title || S.previews.get(c.file)?.title);
      S.subParent.set(file, { hash: location.hash, title: title || 'Parent session' });
    }
    location.hash = '#/sub/' + encodeURIComponent(file);
  }

  // ---------- model picker ----------
  // One /models request at a time: Settings, route() and the picker can all ask at once.
  let modelsReq = null;
  function ensureModels() {
    if (S.models) return Promise.resolve(S.models);
    return modelsReq ||= api('/models').then(m => (S.models = m)).finally(() => { modelsReq = null; });
  }
  const splitSel = v => { const m = String(v || '').match(/^(.*?)(?::(off|minimal|low|medium|high|xhigh|max|auto))?$/); return { sel: m[1], thinking: m[2] || '' }; };
  function recentModels() {
    const seen = new Map();
    for (const it of items()) if (it.model && !seen.has(it.model)) seen.set(it.model, it.thinking || '');
    return [...seen].slice(0, 8);
  }
  // Higher version numbers first, so the latest models are at the top of each list.
  const newest = (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' });
  const favs = () => { try { return JSON.parse(localStorage.getItem('omp-fav-models') || '[]'); } catch { return []; } };
  const toggleFav = sel => { const f = favs(), i = f.indexOf(sel); i >= 0 ? f.splice(i, 1) : f.unshift(sel); try { localStorage.setItem('omp-fav-models', JSON.stringify(f)); } catch {} };
  const thinkMem = () => { try { return JSON.parse(localStorage.getItem('omp-think-levels') || '{}'); } catch { return {}; } };
  const thinkGet = sel => sel ? thinkMem()[sel] : undefined;
  const thinkSet = (sel, th) => { if (!sel) return; try { const m = thinkMem(); m[sel] = th || ''; localStorage.setItem('omp-think-levels', JSON.stringify(m)); } catch {} };
  // Composer hotkeys while OMP works, saved in this browser. Values are comma-separated combos like "Ctrl+Enter, Alt+Q".
  const HOTKEYS = [['follow_up', 'Queue', 'Send after OMP finishes', 'Ctrl+Enter, Alt+Enter, Ctrl+Q'], ['interrupt', 'Stop & send', 'Stop the current turn and send this instead', '']];
  const hotkeys = () => { let saved = {}; try { saved = JSON.parse(localStorage.getItem('omp-hotkeys') || '{}'); } catch {} return Object.fromEntries(HOTKEYS.map(([a, , , def]) => [a, typeof saved[a] === 'string' ? saved[a] : def])); };
  const hotkeyList = a => hotkeys()[a].split(',').map(s => s.trim()).filter(Boolean);
  // Unknown modifier names or combos without Ctrl/Alt/Meta are rejected, so a typo can't hijack Enter or plain typing.
  const MODS = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', meta: 'meta', cmd: 'meta', command: 'meta', win: 'meta' };
  // Key names: a letter, digit, F1–F12, punctuation or a named key; Space, Up, Down, Esc and friends map to the browser's names.
  const KEY_ALIAS = { space: ' ', spacebar: ' ', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', esc: 'escape', return: 'enter', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown' };
  const NAMED_KEYS = new Set([' ', 'enter', 'tab', 'escape', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
  const keyName = k => { k = KEY_ALIAS[k] || k; return /^[a-z0-9]$|^f([1-9]|1[0-2])$|^[-=[\]\\;',./`]$/.test(k) || NAMED_KEYS.has(k) ? k : null; };
  const normCombo = s => { const p = s.toLowerCase().split('+').map(x => x.trim()), key = keyName(p.pop() || ''); if (!key || p.some(x => !MODS[x])) return null; const m = new Set(p.map(x => MODS[x])); return m.has('ctrl') || m.has('alt') || m.has('meta') ? [...['ctrl', 'alt', 'shift', 'meta'].filter(x => m.has(x)), key].join('+') : null; };
  // The dashboard's own shortcuts always win, so they can't be saved as composer hotkeys.
  const RESERVED_KEYS = new Set(['ctrl+p', 'ctrl+shift+p', 'meta+p', 'meta+shift+p', 'alt+shift+p', 'alt+shift+l', 'alt+arrowup', 'alt+arrowdown', 'alt+n', 'alt+shift+n', 'ctrl+shift+e', 'meta+shift+e', 'ctrl+k', 'meta+k', 'alt+j', 'alt+k']);
  // The typed character wins when it is an ASCII letter or digit (AZERTY Ctrl+A stays select-all); otherwise fall back to
  // the physical key, so Option+Q on a Mac ('œ'), Cyrillic layouts and Shift+1 ('!') still match.
  const keyChar = e => { const k = e.key.toLowerCase(); return /^[a-z0-9]$/.test(k) ? k : /^(?:Key|Digit)(.)$/.exec(e.code || '')?.[1].toLowerCase() || k; };
  const hotkeyAction = e => {
    const c = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta', keyChar(e)].filter(Boolean).join('+');
    return HOTKEYS.map(h => h[0]).find(a => hotkeyList(a).some(s => normCombo(s) === c));
  };
  const hotkeyHint = (a, verb) => { const k = hotkeyList(a); return k.length ? ` · ${k.join(', ')} ${verb}` : ''; };
  function pickerRows() {
    const P = S.picker, M = S.models;
    const q = P.q.trim().toLowerCase();
    const pool = M.models.filter(m => !P.provider || m.provider === P.provider);
    const row = (m, badge, thinking) => ({ sel: m.selector, name: m.name, provider: m.provider, badge, thinking: thinking || '', m });
    if (q) {
      const words = q.split(/\s+/);
      const hits = pool.filter(m => { const t = (m.name + ' ' + m.selector).toLowerCase(); return words.every(w => t.includes(w)); });
      const score = m => (m.name.toLowerCase().startsWith(q) ? 0 : m.id.toLowerCase().startsWith(q) ? 1 : 2) + (m.provider === 'openrouter' ? 0.5 : 0);
      const fav = new Set(favs());
      return [{ label: `${hits.length} match${hits.length === 1 ? '' : 'es'}`, pp: 'sel', rows: hits.sort((a, b) => fav.has(b.selector) - fav.has(a.selector) || score(a) - score(b) || newest(a, b)).slice(0, 300).map(m => row(m)) }];
    }
    const sections = [];
    if (!P.provider) {
      const def = splitSel(M.roles.default);
      if (P.ctx.allowDefault) sections.push({ label: 'Default', rows: [{ sel: '', name: 'OMP default', provider: def.sel ? modelLabel(def.sel, def.thinking) : 'from your OMP config', badge: '', isDefault: true, thinking: '', m: modelInfo(def.sel) }] });
      const fv = favs().map(sel => modelInfo(sel)).filter(Boolean).map(m => row(m));
      if (fv.length) sections.push({ label: '★ Favorites', pp: 'provider', rows: fv });
      // Roles sharing a model and reasoning level are one row: picking it applies the same selection either way.
      const roles = new Map();
      for (const [r, v] of Object.entries(M.roles || {})) {
        if (['image', 'vision'].includes(r)) continue;
        const s = splitSel(v), m = modelInfo(s.sel), k = s.sel + '\n' + s.thinking;
        if (!m) continue;
        if (roles.has(k)) roles.get(k).badge += ', ' + r; else roles.set(k, row(m, r, s.thinking));
      }
      if (roles.size) sections.push({ label: 'Your OMP roles', pp: 'provider', rows: [...roles.values()] });
      const rec = recentModels().filter(([sel, th]) => !roles.has(sel + '\n' + (th || ''))).map(([sel, th]) => { const m = modelInfo(sel); return m && row(m, '', th); }).filter(Boolean);
      if (rec.length) sections.push({ label: 'Recently used', pp: 'provider', rows: rec });
    }
    for (const prov of providerOrder()) {
      if (P.provider && prov !== P.provider) continue;
      const ms = pool.filter(m => m.provider === prov);
      if (ms.length) sections.push({ label: prov, pp: 'id', rows: ms.sort(newest).map(m => row(m)) });
    }
    return sections;
  }
  function providerOrder() {
    const M = S.models;
    const pref = new Set(Object.values(M.roles || {}).map(v => splitSel(v).sel.split('/')[0]));
    const all = [...new Set(M.models.map(m => m.provider))];
    return all.sort((a, b) => (pref.has(b) - pref.has(a)) || (a === 'openrouter') - (b === 'openrouter') || a.localeCompare(b));
  }
  // Touch screens: no keyboard pops up over the list on open, a tap selects a row so its reasoning levels show before
  // "Use model" applies it, and a quick-switch strip offers roles, favorites and recent models. Guarded: tests have no matchMedia.
  const touchUI = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  // Roles, then favorites, then recently used: one chip per model and reasoning level.
  function quickModels() {
    const out = [], seen = new Set();
    const add = (sel, thinking, badge) => {
      const m = modelInfo(sel), k = sel + '\n' + thinking;
      if (!m || seen.has(k)) return;
      seen.add(k); out.push({ sel, thinking, badge, name: m.name });
    };
    for (const r of ['default', 'smol', 'slow']) { const v = S.models.roles?.[r]; if (v) { const s = splitSel(v); add(s.sel, s.thinking, r); } }
    for (const sel of favs()) { const m = thinkGet(sel) || ''; add(sel, !m || (modelInfo(sel)?.thinking || []).includes(m) ? m : '', '★'); }
    for (const [sel, th] of recentModels()) add(sel, th || '', '');
    return out.slice(0, 16);
  }
  async function openPicker(ctx) {
    S.picker?.unfit?.();
    const touch = touchUI();
    const t0 = ctx.thinking || thinkGet(ctx.model) || ''; S.picker = { ctx, q: '', provider: '', hi: 0, thinking: t0, thinkSel: ctx.model, mem: ctx.model ? { [ctx.model]: t0 } : {}, flat: [], quick: [], touch, tapped: -1, opener: S.picker?.opener || document.activeElement };
    let el = $('#picker');
    if (!el) { el = document.createElement('div'); el.id = 'picker'; el.className = 'picker-wrap'; document.body.appendChild(el); }
    el.innerHTML = `<div class="picker${touch ? ' touch' : ''}" role="dialog" aria-modal="true" aria-label="Choose model"><div class="picker-search"><input id="pickerQ" role="combobox" aria-expanded="true" aria-controls="pickerList" aria-autocomplete="list" aria-label="Search models" placeholder="Search ${S.models ? S.models.models.length : ''} models… (e.g. opus, gpt 6, gemini flash)" autocomplete="off" spellcheck="false"><kbd>Esc</kbd><button type="button" class="picker-close" id="pickerClose" data-pclose aria-label="Close model picker" title="Close">✕</button></div>
      <div class="picker-quick" id="pickerQuick" role="group" aria-label="Quick switch" hidden></div><div class="picker-provs" id="pickerProvs"></div><div class="picker-think" id="pickerThink"></div><div class="picker-list" id="pickerList" role="listbox" aria-label="Models"><div class="working"><span class="spinner"></span> Loading models…</div></div>
      <div class="picker-foot" id="pickerFoot"><span>${touch ? 'Tap a model to see its reasoning levels' : '↑↓ to move · Enter to choose · hover to see reasoning levels'}</span></div></div>`;
    el.hidden = false;
    // A touch keyboard would cover the list: the search box gets focus only when tapped.
    if (touch) $('#pickerClose')?.focus(); else $('#pickerQ').focus();
    // Phones: the sheet follows the visual viewport, so an open keyboard shrinks it instead of covering it.
    const vv = window.visualViewport;
    if (touch && vv && el.style.setProperty) {
      const fit = () => { el.style.setProperty('--pick-top', vv.offsetTop + 'px'); el.style.setProperty('--pick-h', vv.height + 'px'); };
      fit(); vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
      S.picker.unfit = () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); el.style.removeProperty('--pick-top'); el.style.removeProperty('--pick-h'); };
    }
    // One scrolling line of providers: a plain mouse wheel scrolls it sideways.
    const provs = $('#pickerProvs'); if (provs) provs.onwheel = e => { if (e.deltaY && !e.deltaX && provs.scrollWidth > provs.clientWidth) { provs.scrollLeft += e.deltaY; e.preventDefault(); } };
    try { await ensureModels(); } catch (e) { $('#pickerList').innerHTML = `<div class="side-empty">${esc(e.message)}</div>`; return; }
    if (!S.picker) return;
    $('#pickerQ').placeholder = `Search ${S.models.models.length} models… (e.g. opus, gpt 6, gemini flash)`;
    S.picker.hi = -1;
    renderPicker();
  }
  function closePicker() {
    const opener = S.picker?.opener;
    S.picker?.unfit?.();
    S.picker = null; const el = $('#picker'); if (el) { el.hidden = true; el.innerHTML = ''; }
    // Return focus unless a pick already moved it somewhere on purpose.
    if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
  }
  function renderPicker() {
    const P = S.picker;
    if (!P || !S.models) return;
    const counts = new Map();
    for (const m of S.models.models) counts.set(m.provider, (counts.get(m.provider) || 0) + 1);
    keepFocus($('#pickerProvs'), () => { const el = $('#pickerProvs'), x = el.scrollLeft; el.innerHTML = `<button class="chip ${!P.provider ? 'sel' : ''}" data-prov="">All</button>` + providerOrder().map(p => `<button class="chip ${P.provider === p ? 'sel' : ''}" data-prov="${esc(p)}">${esc(p)} <small>${counts.get(p)}</small></button>`).join(''); el.scrollLeft = x; });
    const qe = $('#pickerQuick');
    P.quick = P.touch && !P.q.trim() && !P.provider ? quickModels() : [];
    if (qe) {
      qe.hidden = !P.quick.length;
      keepFocus(qe, () => { const x = qe.scrollLeft; qe.innerHTML = !P.quick.length ? '' : '<span class="muted">Switch to</span>' + P.quick.map((it, i) => { const cur = it.sel === P.ctx.model && it.thinking === (P.ctx.thinking || ''); return `<button type="button" class="chip ${cur ? 'sel' : ''}" data-pquick="${i}" title="${esc(it.sel)}"${cur ? ' aria-current="true"' : ''}>${esc(it.name)}${it.thinking ? ` <small>${esc(it.thinking)}</small>` : ''}${it.badge ? ` <small>${esc(it.badge)}</small>` : ''}</button>`; }).join(''); qe.scrollLeft = x; });
    }
    const sections = pickerRows();
    P.flat = sections.flatMap(s => s.rows);
    if (P.hi < 0) { const cur = P.flat.findIndex(r => r.sel === P.ctx.model); P.hi = cur >= 0 ? cur : 0; }
    P.hi = Math.min(P.hi, P.flat.length - 1);
    let n = 0;
    const fv = new Set(favs());
    // Every row has all five cells so the list-wide subgrid keeps the columns aligned across sections.
    $('#pickerList').innerHTML = sections.map(s => `<div class="picker-sec" role="presentation">${esc(s.label)}</div>` + s.rows.map(r => {
      const i = n++;
      const cur = r.sel === P.ctx.model && (r.isDefault || !r.thinking || r.thinking === P.ctx.thinking);
      const tag = [r.badge, r.thinking].filter(Boolean).join(' · ');
      const pp = r.isDefault || s.pp === 'provider' ? r.provider : s.pp === 'id' ? r.m?.id || r.sel : r.sel;
      return `<div class="picker-line" role="presentation"><button class="picker-row ${i === P.hi ? 'hi' : ''} ${cur ? 'cur' : ''}" id="pick-${i}" role="option" aria-selected="${i === P.hi}" data-pi="${i}"${r.sel ? ` title="${esc(r.sel)}"` : ''}><span class="pn">${esc(r.name)}</span><span class="${tag ? 'tag' : ''}">${esc(tag)}</span>
        <span class="pp">${esc(pp)}</span><span class="pm">${r.m?.reasoning ? '✱' : ''}${r.m?.contextWindow ? ' ' + fmtTokens(r.m.contextWindow) : ''}</span></button>${r.isDefault ? '<span></span>' : `<button type="button" class="fav ${fv.has(r.sel) ? 'on' : ''}" data-fav="${esc(r.sel)}" aria-pressed="${fv.has(r.sel)}" aria-label="Favorite ${esc(r.name)}" title="${fv.has(r.sel) ? 'Remove from favorites' : 'Add to favorites'}">${fv.has(r.sel) ? '★' : '☆'}</button>`}</div>`;
    }).join('')).join('') || '<div class="side-empty">No models match.</div>';
    pickerHi(P.hi)?.scrollIntoView({ block: 'nearest' });
  }
  // Move the highlight without re-rendering the list, and tell assistive tech which row it is on.
  function pickerHi(i) {
    S.picker.hi = i;
    const old = $('#pickerList .hi'), r = $(`#pickerList [data-pi="${i}"]`), q = $('#pickerQ');
    old?.classList.remove('hi'); old?.setAttribute('aria-selected', 'false');
    r?.classList.add('hi'); r?.setAttribute('aria-selected', 'true');
    if (r) q?.setAttribute('aria-activedescendant', r.id); else q?.removeAttribute('aria-activedescendant');
    renderThink();
    return r;
  }
  function renderThink() {
    const P = S.picker;
    const r = P.flat[P.hi];
    if (r && P.thinkSel !== r.sel) { if (P.thinkSel) P.mem[P.thinkSel] = P.thinking; P.thinkSel = r.sel; const m = P.mem[r.sel] ?? thinkGet(r.sel) ?? ''; P.thinking = (!m || (r.m?.thinking || []).includes(m)) ? m : ''; }
    const levels = r?.m?.thinking || [];
    const defLevel = r?.thinking || (r?.isDefault ? splitSel(S.models.roles.default).thinking : '') || S.models.defaultThinking || '';
    keepFocus($('#pickerThink'), () => { $('#pickerThink').innerHTML = !r ? '' : !r.m || !r.m.reasoning || !levels.length
      ? `<span class="muted">${r.m && !r.m.reasoning ? 'This model has no reasoning levels.' : 'Reasoning follows your OMP config.'}</span>`
      : `<span class="muted">Reasoning</span><button class="chip ${!P.thinking ? 'sel' : ''}" data-think="">Default${defLevel ? ` <small>${esc(defLevel)}</small>` : ''}</button>` + levels.map(l => `<button class="chip ${P.thinking === l ? 'sel' : ''}" data-think="${esc(l)}">${esc(l)}</button>`).join(''); });
    // Touch: the footer names the selected model and level and applies them.
    const f = $('#pickerFoot');
    if (P.touch && f) keepFocus(f, () => {
      const th = r && pickThinking(P, r);
      f.innerHTML = `<span class="pf-sel">${!r ? 'No model selected' : `<b>${esc(r.name)}</b>${th ? ' · ' + esc(th) : hasLevels(r) ? ' · default reasoning' : ''}`}</span><button type="button" class="btn primary sm" data-puse${r ? '' : ' disabled'}>Use model</button>`;
    });
  }
  const hasLevels = r => !!(r?.m?.reasoning && r.m.thinking?.length);
  const pickThinking = (P, r) => P.thinking && (r.m?.thinking || []).includes(P.thinking) ? P.thinking : (r.thinking || '');
  function pickModel(i) {
    const P = S.picker;
    const r = P?.flat[i];
    if (!r) return;
    const thinking = pickThinking(P, r);
    const ctx = P.ctx;
    closePicker();
    ctx.apply(r.sel, thinking);
  }
  function modelChip(sel, thinking, fallback, s) {
    const levels = thinkLevels(sel, s);
    const label = sel ? (levels.length || (s?._thinkingLevels && sel === sessionModel(s)) ? modelName(sel) : modelLabel(sel, thinking)) : levels.length ? (S.models?.roles?.default ? 'Default · ' + modelName(splitSel(S.models.roles.default).sel) : 'OMP default') : fallback;
    return `<button class="model-chip" data-act="model" title="Choose model"><span aria-hidden="true">◆</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button>`
      + (levels.length ? `<button class="model-chip think-chip" data-act="thinkMenu" title="Reasoning level" aria-label="Reasoning level: ${esc(thinking || 'default')}" aria-haspopup="true"><span aria-hidden="true">✦</span> <span>${esc(thinking || 'default')}</span> <span aria-hidden="true">▾</span></button>` : '');
  }
  // Reasoning levels of a selector, or of the default role's model when no model is picked. A running session reports its
  // live model's own levels (OMP's get_available_thinking_levels, `off` first); `off` alone means no reasoning levels.
  const thinkLevels = (sel, s) => {
    if (s?._thinkingLevels && (!sel || sel === sessionModel(s))) return s._thinkingLevels.length > 1 ? s._thinkingLevels : [];
    const eff = sel || splitSel(S.models?.roles?.default || '').sel; if (!S.models) return []; const m = modelInfo(eff); return m ? (m.reasoning ? m.thinking || [] : []) : ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  };
  // Fast (priority service) toggle; only for models with a service-tier family, or the default role's model.
  const fastOk = sel => !!modelInfo(sel || splitSel(S.models?.roles?.default || '').sel)?.fast;
  const fastChip = (sel, on) => fastOk(sel) ? `<button class="model-chip fast-chip ${on ? 'on' : ''}" data-act="fastToggle" aria-pressed="${!!on}" title="Fast mode: priority service tier"><span aria-hidden="true">⚡</span> <span>Fast ${on ? 'on' : 'off'}</span></button>` : '';
  // Auto-approve answers OMP's tool-approval and computer-control prompts for this session while it is on (server: approvalPrompt).
  // A Claude Code session's permission mode, picked directly in the composer (Shift+Tab in the message box cycles it).
  const permChip = s => { const ag = isAgy(s), cx = isCodex(s), m = ag ? agyMode(s) : cx ? codexMode(s) : claudeMode(s), modes = ag ? AGY_MODES : cx ? CODEX_MODES : CLAUDE_MODES; return `<label class="model-chip perm-chip${m === 'bypassPermissions' ? ' bypass' : ''}" title="${cx ? esc('Mode: ' + ((CODEX_MODES.find(x => x[0] === m) || [])[2] || 'what Codex CLI may do without asking') + '. Shift+Tab in the message box cycles it.') : `Permission mode: what ${ag ? 'Antigravity CLI' : 'Claude Code'} may do without asking. Shift+Tab in the message box cycles it.`}"><span aria-hidden="true">⛨</span><select data-permselect data-mode="${esc(m)}" aria-label="Permission mode">${modes.map(([v, l]) => `<option value="${v}" ${v === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`; };
  const autoChip = s => `<button class="model-chip auto-chip ${s.autoApprove ? 'on' : ''}" data-act="autoApprove" aria-pressed="${!!s.autoApprove}" title="Auto-approve: answer OMP's tool-approval and computer-control prompts with Approve. Questions and provider safety checks still ask you."><span aria-hidden="true">✓</span> <span>Auto-approve ${s.autoApprove ? 'on' : 'off'}</span></button>`;
  function openThinkMenu(btn) {
    closeThinkMenu();
    const ctx = pickerCtx();
    if (!ctx) return;
    const levels = thinkLevels(ctx.model, ctx.session);
    const def = splitSel(S.models?.roles?.default || '').thinking || S.models?.defaultThinking || '';
    const el = document.createElement('div');
    el.id = 'thinkMenu'; el.className = 'think-menu';
    el.innerHTML = `<div class="tm-head">Reasoning</div><button data-thinkset="" class="${!ctx.thinking ? 'sel' : ''}">Default${def ? ` <small>${esc(def)}</small>` : ''}</button>`
      + levels.map(l => `<button data-thinkset="${esc(l)}" class="${ctx.thinking === l ? 'sel' : ''}">${esc(l)}</button>`).join('');
    document.body.appendChild(el);
    placeMenu(el, btn);
    el._ctx = ctx; el._btn = btn;
    (el.querySelector('.sel') || el.querySelector('button'))?.focus();
  }
  // ✦ and ⚑ menus: beside the chip, above it when there is room, and always inside the visible area, so a landscape phone
  // (or an open touch keyboard, which shrinks the visual viewport) never pushes the menu off-screen; taller menus scroll.
  function placeMenu(el, btn) {
    const vv = window.visualViewport, vw = vv?.width ?? innerWidth, vh = vv?.height ?? innerHeight, ox = vv?.offsetLeft ?? 0, oy = vv?.offsetTop ?? 0;
    el.style.maxHeight = Math.max(120, vh - 16) + 'px';
    const r = btn.getBoundingClientRect();
    el.style.left = Math.max(ox + 8, Math.min(r.left, ox + vw - el.offsetWidth - 8)) + 'px';
    const below = r.top - oy < el.offsetHeight + 12;
    el.style.top = Math.max(oy + 8, Math.min(below ? r.bottom + 6 : r.top - el.offsetHeight - 6, oy + vh - el.offsetHeight - 8)) + 'px';
  }
  // ✦ and ⚑ menus; closing hands focus back to the chip when it was inside the menu.
  const closeThinkMenu = () => document.querySelectorAll('#thinkMenu, #advMenu').forEach(m => { const back = m.contains(document.activeElement) && m._btn; m.remove(); if (back?.isConnected) back.focus(); });
  const defaultLabel = () => { const d = splitSel(S.models?.roles?.default || ''); return d.sel ? `Default · ${modelLabel(d.sel, d.thinking || S.models.defaultThinking)}` : 'OMP default'; };

  // ---------- live usage panel ----------
  // Polls /api/usage every 2 min while open and the tab is visible; one request in flight at most; errors keep the last good data.
  const USAGE_POLL = 2 * 60 * 1000;
  S.usage = { sid: '', q: '', data: null, error: '', at: '', busy: false, timer: 0 };
  function openUsage(btn) {
    closeUsage();
    // A Claude Code history row has no panel session: the account's last Claude windows (GET /api/usage?engine=claude).
    const c = current(); if (c.kind !== 'session' && c.kind !== 'native') return;
    const sid = c.kind === 'session' ? c.id : 'f:' + c.file;
    const q = c.kind === 'session' ? 'session=' + encodeURIComponent(c.id) : 'engine=' + encodeURIComponent(btn.dataset.engine || 'claude') + (btn.dataset.model ? '&model=' + encodeURIComponent(btn.dataset.model) : '');
    if (S.usage.sid !== sid) S.usage = { sid, q, data: null, error: '', at: '', busy: false, timer: 0 };
    const el = document.createElement('div');
    el.id = 'usagePanel'; el.className = 'usage-panel'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Plan usage limits');
    document.body.appendChild(el); el._btn = btn;
    const r = btn.getBoundingClientRect();
    // Right-align under the button, but never let the left edge leave the viewport (narrow screens).
    el.style.top = r.bottom + 6 + 'px'; el.style.right = Math.max(8, Math.min(innerWidth - r.right, innerWidth - el.offsetWidth - 8)) + 'px';
    renderUsage(); usagePoll();
  }
  function closeUsage() { const el = $('#usagePanel'); if (!el) return; clearTimeout(S.usage.timer); el.remove(); }
  async function usagePoll() {
    if (!$('#usagePanel')) return; // closeUsage already cleared the timer
    clearTimeout(S.usage.timer);
    if (document.hidden || S.usage.busy) return; // a running poll reschedules itself when it lands
    const u = S.usage; u.busy = true; renderUsage();
    // Server worst case: runner start (sessions without a model) + the 20 s `omp usage --json` limit.
    try { u.data = await api('/usage?' + u.q, undefined, { timeout: 70000 }); u.error = ''; u.at = u.data.updatedAt; }
    catch (e) { u.error = e.message; }
    u.busy = false;
    if (S.usage !== u) return; // the panel moved to another session meanwhile
    renderUsage();
    clearTimeout(u.timer);
    if ($('#usagePanel') && !document.hidden) u.timer = setTimeout(usagePoll, USAGE_POLL);
  }
  const usageReset = t => {
    const ms = t - Date.now();
    if (ms <= 0) return 'resetting';
    if (ms < 864e5) { const m = Math.round(ms / 6e4); return `resets in ${m >= 60 ? Math.floor(m / 60) + 'h ' : ''}${m % 60}m`; }
    return 'Resets ' + new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  };
  function renderUsage() {
    const el = $('#usagePanel'); if (!el) return;
    const { data, error, at, busy } = S.usage;
    let rowIdx = 0;
    const warns = [];
    const row = l => {
      const pct = l.fraction === undefined ? undefined : Math.max(0, l.fraction * 100);
      const id = 'ul-row-' + (++rowIdx);
      if (pct !== undefined && pct >= 80) warns.push({ id, label: l.label, pct, resetsAt: l.resetsAt });
      return `<div class="ul-row" id="${id}" title="${esc(l.summary + (l.notes.length ? '\n' + l.notes.join('\n') : ''))}">
        <div class="ul-line"><span class="ul-name">${esc(l.label)}${l.detail ? ` <small>${esc(l.detail)}</small>` : ''}</span>
        <span class="ul-meta">${l.resetsAt !== undefined ? esc(usageReset(l.resetsAt)) + ' ' : ''}<b>${pct === undefined ? esc(l.summary) : Math.round(pct) + '%'}</b></span></div>
        <div class="ul-bar"><i class="${pct >= 90 ? 'hot' : ''}" style="--w:${Math.min(100, Math.max(0, pct || 0)) / 100}"></i></div></div>`;
    };
    const acct = a => `<section class="ul-acct"><div class="ul-head">${esc(a.name)}</div>${a.notes.map(n => `<div class="ul-note">${esc(n)}</div>`).join('')}
        ${a.unavailable ? `<div class="ul-note">Remaining quota unavailable: ${esc(a.unavailable)}.</div>` : a.limits.map(row).join('')}</section>`;
    // The session's provider comes first; the server already orders them.
    // A skeleton of the panel while the first reply is on its way (a Claude Code session's comes first, from Claude's own limits).
    const body = !data ? (error ? '' : '<div class="ul-skel" role="status" aria-label="Checking usage"><i></i><i></i><i></i><span class="sr-only">Checking usage…</span></div>')
      : data.providers.map(p => `<section class="ul-prov"><h3 class="ul-prov-name">${esc(p.provider)}</h3>
        ${p.unavailable ? `<div class="ul-note">Remaining quota unavailable: ${esc(p.unavailable)}.</div>` : ''}${p.accounts.map(acct).join('')}</section>`).join('');
    const warnHtml = warns.map(w => `<div class="quota-warn" role="status"><span>Quota running low: <b>${esc(w.label)}</b> (${Math.round(w.pct)}% used${w.resetsAt ? ', ' + esc(usageReset(w.resetsAt)) : ''})</span><a href="#${w.id}" onclick="event.preventDefault();document.getElementById('${w.id}')?.scrollIntoView({block:'nearest'})">View row</a></div>`).join('');
    el.innerHTML = `<div class="ul-top"><span>Usage${data ? ` · ${esc(data.provider)}/${esc(data.model)}` : ''}</span>
      ${S.usage.sid.startsWith('f:') ? '' : '<button class="btn-reset" data-act="usageChat" title="Post a /usage snapshot to the chat">/usage ↗</button>'}</div>${warnHtml}${body}
      ${error ? `<div class="ul-err">${esc(error)}</div>` : ''}
      <div class="ul-foot">${busy ? '<span class="spinner"></span> Refreshing…' : at ? 'Updated ' + esc(new Date(at).toLocaleTimeString()) + ' · every 2 min' : ''}</div>`;
  }

  // OMP's ask dialog: every question at once, checkboxes for multi-select, radios for single choice, free text for Other.
  // The recommended option is outlined and tagged; a "(Recommended)" its label carries (Claude Code's and Antigravity's
  // way of marking it) is shown once, as the tag. The value sent back stays the exact label.
  const recLabel = (label, rec) => rec ? label.replace(/^\s*\(recommended\)\s*|\s*\(recommended\)\s*$/i, '') || label : label;
  // A form's questions (companion/form-dialog.mjs) may come with text around them, preselected or unavailable options, no
  // free text, or be a text field; none of them holds the answer back (novalidate).
  const ASK_INPUT = new Set(['number', 'date', 'time', 'datetime-local', 'month', 'week', 'email', 'url', 'tel']);
  const askField = (x, i) => {
    const attrs = `name="c${i}" class="ask-text" maxlength="20000" placeholder="${esc(x.text.placeholder)}" aria-label="${esc(x.question)}"`;
    return x.text.multiline ? `<textarea ${attrs} rows="3"${spell()}>${esc(x.text.value)}</textarea>`
      : `<input ${attrs} type="${ASK_INPUT.has(x.text.type) ? x.text.type : 'text'}"${x.text.type === 'number' ? ' step="any"' : ''} value="${esc(x.text.value)}">`;
  };
  const askForm = q => `<form data-askform="${esc(q.id)}" novalidate>${q.questions.map((x, i) => `<fieldset class="ask-q" data-qid="${esc(x.id)}">
      <legend>${x.header ? `<span class="ask-chip">${esc(x.header)}</span>` : ''}${esc(x.question)}${x.multi ? ' <span class="muted">· choose any</span>' : ''}${x.required ? ' <span class="muted">· required</span>' : ''}</legend>${x.context ? `<p class="ask-context">${esc(x.context)}</p>` : ''}
      ${x.options.length ? `<div class="question-options">${x.options.map((o, j) => `<label class="ask-opt${j === x.recommended ? ' rec' : ''}${o.disabled ? ' off' : ''}"><input type="${x.multi ? 'checkbox' : 'radio'}" name="q${i}" value="${esc(o.label)}"${o.checked ? ' checked' : ''}${o.disabled ? ' disabled' : ''}><span>${esc(recLabel(o.label, j === x.recommended))}${j === x.recommended ? ' <em class="ask-rec">Recommended</em>' : ''}</span>${o.description ? `<small>${esc(o.description)}</small>` : ''}${o.preview ? `<pre class="ask-preview">${esc(o.preview)}</pre>` : ''}</label>`).join('')}</div>` : ''}
      ${x.text ? askField(x, i) : x.noOther ? '' : `<input name="c${i}" class="ask-other" maxlength="20000" placeholder="Other (type your own)" aria-label="Other answer: ${esc(x.question)}"${x.multi ? '' : ' data-single'}>`}
    </fieldset>`).join('')}<div class="question-actions"><button class="btn sm primary" type="submit">${q.questions.length > 1 ? 'Submit answers' : 'Submit answer'}</button></div></form>`;
  const formKey = f => f.dataset.uiform ?? f.dataset.askform ?? f.dataset.uitext;

  function renderQuestions(s) {
    const el = $('#questions'), questions = s?.uiRequests || [];
    el.hidden = !questions.length;
    if (!questions.length) { el.dataset.first = ''; setIfChanged(el, ''); return; }
    const first = el.dataset.first;
    // Answers typed or ticked in any pending question, and the focus, survive the re-render.
    const kept = [...el.querySelectorAll('form')].map(f => [formKey(f), [...f.elements].map(x => [x.value, x.checked])]);
    const html = questions.map(q => `<section class="question" data-question="${esc(q.id)}" aria-label="OMP question">
      ${q.method === 'ask' ? askForm(q) : `<strong>${esc(q.title)}</strong>`}
      ${q.method === 'select' ? `<div class="question-options">${q.options.map((option, i) => { const on = q.checked?.includes(i), off = q.disabled?.includes(i); return `<button type="button" data-uichoice="${esc(q.id)}" data-uivalue="${esc(option)}"${on ? ' class="checked" aria-pressed="true"' : ''}${off ? ' disabled' : ''}><span>${on ? '☑ ' : ''}${esc(option)}</span>${q.optionDetails?.[i]?.description ? `<small>${esc(q.optionDetails[i].description)}</small>` : ''}</button>`; }).join('')}</div>` : ''}
      ${q.method === 'confirm' ? `<p>${esc(q.message)}</p><div class="question-actions"><button type="button" class="btn sm primary" data-uiconfirm="${esc(q.id)}" data-confirmed="true">Yes</button><button type="button" class="btn sm" data-uiconfirm="${esc(q.id)}" data-confirmed="false">No</button></div>` : ''}
      ${q.method === 'input' || q.method === 'editor' ? `<form data-uiform="${esc(q.id)}">${q.method === 'input' ? `<input name="answer" maxlength="20000"${q.secret ? ' type="password" autocomplete="off"' : ''} placeholder="${esc(q.placeholder || 'Your answer')}" aria-label="${esc(q.title)}">` : `<textarea name="answer" maxlength="200000" rows="3" aria-label="${esc(q.title)}"${spell()}>${esc(q.prefill || '')}</textarea>`}<div class="question-actions"><button class="btn sm primary" type="submit">Submit answer</button></div></form>` : ''}
      ${q.method === 'custom' ? customPanel(q) : ''}
      <button type="button" class="btn sm ghost question-cancel" data-uicancel="${esc(q.id)}">${q.method === 'custom' ? 'Close panel' : 'Cancel question'}</button>
    </section>`).join('');
    keepFocus(el, () => setIfChanged(el, html));
    for (const [key, values] of kept) {
      const f = [...el.querySelectorAll('form')].find(x => formKey(x) === key);
      if (!f || f.elements.length !== values.length) continue;
      [...f.elements].forEach((x, i) => { if (x.type === 'checkbox' || x.type === 'radio') x.checked = values[i][1]; else if (x.name && x.value !== values[i][0]) x.value = values[i][0]; });
    }
    el.dataset.first = questions[0].id;
    // A new question never takes the focus from where the user is; with the focus nowhere, it goes to the first answer.
    const a = document.activeElement, free = !a || a === document.body;
    if (first !== questions[0].id && free) el.querySelector('.question')?.querySelector('[data-uicustom],input,textarea,[data-uichoice],[data-uiconfirm]')?.focus({ preventScroll: true });
    for (const id of panelSent.keys()) if (!questions.some(q => q.id === id)) panelSent.delete(id);
    if (questions.some(q => q.method === 'custom')) sizePanels();
  }

  async function answerQuestion(id, answer, control) {
    const c = current();
    if (c.kind !== 'session') return;
    const section = control.closest('.question');
    const controls = () => section.querySelectorAll('button,input,textarea');
    controls().forEach(el => { el.disabled = true; });
    try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'answer', id, ...answer }); }
    catch (e) { toast(e.message, 'err'); }
    await refresh();
    // A re-render replaces the section once the question clears; if it didn't, make it usable again.
    controls().forEach(el => { el.disabled = false; });
  }

  // ---------- custom panels: components extensions (and the bash tool's `pty: true` terminal) show through ctx.ui.custom ----------
  // The panel shows the component's terminal rows; focused, it takes keys as OMP's TUI would (legacy xterm encoding). The
  // buttons and the text field send keys from touch screens.
  const PANEL_KEYS = { Esc: '\x1b', '↑': '\x1b[A', '↓': '\x1b[B', '←': '\x1b[D', '→': '\x1b[C', Tab: '\t', Enter: '\r', 'Ctrl+C': '\x03' };
  const customPanel = q => `<pre class="custom-panel" tabindex="0" data-uicustom="${esc(q.id)}" aria-label="Interactive panel: focus it and type to send keys">${sgrHtml(q.lines || [])}</pre>
      <div class="question-actions custom-keys">${Object.keys(PANEL_KEYS).map(k => `<button type="button" class="btn sm" data-uikeys="${esc(q.id)}" data-key="${esc(k)}">${esc(k)}</button>`).join('')}</div>
      <form class="custom-text" data-uitext="${esc(q.id)}"><input name="text" maxlength="5000" autocomplete="off" placeholder="Text to type into the panel" aria-label="Text to type into the panel"><button class="btn sm" type="submit">Type</button></form>`;
  const XTERM16 = ['#1e1e1e', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
  function xterm256(n) {
    if (n < 16) return XTERM16[n];
    if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
    const c = x => x ? 55 + x * 40 : 0; n -= 16;
    return `rgb(${c(Math.floor(n / 36))},${c(Math.floor(n / 6) % 6)},${c(n % 6)})`;
  }
  function sgrState(st, params) {
    const p = (params || '0').split(/[;:]/).map(Number); st = { ...st };
    for (let i = 0; i < p.length; i++) {
      const n = p[i];
      if (n === 0) st = {};
      else if (n === 1) st.b = 1; else if (n === 2) st.d = 1; else if (n === 3) st.i = 1; else if (n === 4) st.u = 1; else if (n === 7) st.inv = 1; else if (n === 9) st.s = 1;
      else if (n === 22) { delete st.b; delete st.d; } else if (n === 23) delete st.i; else if (n === 24) delete st.u; else if (n === 27) delete st.inv; else if (n === 29) delete st.s;
      else if (n >= 30 && n <= 37) st.fg = XTERM16[n - 30]; else if (n >= 90 && n <= 97) st.fg = XTERM16[n - 82]; else if (n === 39) delete st.fg;
      else if (n >= 40 && n <= 47) st.bg = XTERM16[n - 40]; else if (n >= 100 && n <= 107) st.bg = XTERM16[n - 92]; else if (n === 49) delete st.bg;
      else if (n === 38 || n === 48) {
        const k = n === 38 ? 'fg' : 'bg';
        if (p[i + 1] === 5) { st[k] = xterm256(p[i + 2] || 0); i += 2; }
        else if (p[i + 1] === 2) { st[k] = `rgb(${p[i + 2] || 0},${p[i + 3] || 0},${p[i + 4] || 0})`; i += 4; }
      }
    }
    return st;
  }
  function sgrCss(st) {
    let fg = st.fg, bg = st.bg;
    if (st.inv) [fg, bg] = [bg || 'var(--bg)', fg || 'var(--fg)'];
    return [fg && `color:${fg}`, bg && `background:${bg}`, st.b && 'font-weight:700', st.d && 'opacity:.6', st.i && 'font-style:italic', (st.u || st.s) && `text-decoration:${[st.u && 'underline', st.s && 'line-through'].filter(Boolean).join(' ')}`].filter(Boolean).join(';');
  }
  function sgrHtml(lines) {
    return lines.map(line => {
      const parts = String(line).split(/\x1b\[([0-9;:]*)m/);
      let st = {}, out = '';
      parts.forEach((part, i) => {
        if (i % 2) { st = sgrState(st, part); return; }
        if (!part) return;
        const css = sgrCss(st);
        out += css ? `<span style="${css}">${esc(part)}</span>` : esc(part);
      });
      return out;
    }).join('\n');
  }
  const CSI_KEYS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
  const SS3_KEYS = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
  const TILDE_KEYS = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  // A browser key as the bytes a terminal sends for it; null leaves the key to the browser.
  function termKey(e) {
    const mod = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0), alt = e.altKey ? '\x1b' : '';
    if (CSI_KEYS[e.key]) return mod > 1 ? `\x1b[1;${mod}${CSI_KEYS[e.key]}` : `\x1b[${CSI_KEYS[e.key]}`;
    if (SS3_KEYS[e.key]) return mod > 1 ? `\x1b[1;${mod}${SS3_KEYS[e.key]}` : `\x1bO${SS3_KEYS[e.key]}`;
    if (TILDE_KEYS[e.key]) return mod > 1 ? `\x1b[${TILDE_KEYS[e.key]};${mod}~` : `\x1b[${TILDE_KEYS[e.key]}~`;
    if (e.key === 'Enter') return alt + '\r';
    if (e.key === 'Tab') return e.shiftKey ? '\x1b[Z' : alt + '\t';
    if (e.key === 'Backspace') return alt + (e.ctrlKey ? '\x08' : '\x7f');
    if (e.key === 'Escape') return '\x1b';
    if ([...e.key].length !== 1) return null;
    if (e.getModifierState?.('AltGraph')) return e.key; // AltGr reports Ctrl+Alt on Windows: it types a character
    if (e.ctrlKey) {
      const k = e.key.toLowerCase();
      if (k === 'v') return null; // the browser pastes; the paste handler sends it bracketed
      if (k === ' ' || k === '@' || k === '2') return alt + '\x00';
      return /^[a-z[\\\]^_]$/.test(k) ? alt + String.fromCharCode(k.charCodeAt(0) & 31) : null;
    }
    return alt + e.key;
  }
  // Keys go out in order; keys typed while one request is in flight follow together in the next.
  const panelKeys = { id: null, keys: [], busy: false };
  function panelInput(id, ...keys) {
    if (panelKeys.id !== id) { panelKeys.id = id; panelKeys.keys = []; }
    panelKeys.keys.push(...keys.filter(Boolean));
    if (!panelKeys.busy) void flushPanel();
  }
  async function flushPanel() {
    panelKeys.busy = true;
    try {
      while (panelKeys.keys.length) {
        const c = current(), id = panelKeys.id, input = panelKeys.keys.splice(0, 500);
        if (c.kind !== 'session') { panelKeys.keys = []; break; }
        try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'answer', id, input }); }
        catch (e) { toast(e.message, 'err'); panelKeys.keys = []; }
      }
    } finally { panelKeys.busy = false; }
    await refresh();
  }
  // The panel's size in cells is the terminal the component draws on: the panel's width and the height it may grow to, over
  // the cell of its monospace font. Sent when a panel opens and once the window settles after a resize (the bridge clamps it).
  const panelSent = new Map(); // panel id → size last sent
  let cellCanvas;
  function panelCells(pre) {
    const cs = getComputedStyle(pre), ctx = (cellCanvas ??= document.createElement('canvas')).getContext('2d');
    ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    const cellW = ctx.measureText('M'.repeat(20)).width / 20, cellH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.35;
    const maxH = parseFloat(cs.maxHeight), padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    if (!cellW || !cellH || !pre.clientWidth) return null;
    return { columns: Math.floor((pre.clientWidth - padX) / cellW), rows: Math.floor(((Number.isFinite(maxH) ? maxH : 460) - padY) / cellH) };
  }
  function sizePanels() {
    const c = current();
    if (c.kind !== 'session') return;
    for (const pre of document.querySelectorAll('[data-uicustom]')) {
      const id = pre.dataset.uicustom, size = panelCells(pre);
      if (!size || size.columns < 1 || size.rows < 1) continue;
      const key = `${size.columns}x${size.rows}`;
      if (panelSent.get(id) === key) continue;
      panelSent.set(id, key);
      api(`/sessions/${c.id}/command?lean=1`, { type: 'answer', id, resize: size }).then(() => refresh(), e => { panelSent.delete(id); if (!/no longer pending/.test(e.message)) toast(e.message, 'err'); });
    }
  }
  let panelResizeTimer;
  window.addEventListener('resize', () => { clearTimeout(panelResizeTimer); panelResizeTimer = setTimeout(sizePanels, 200); });

  // A queued message's size, counted without splitting a huge prompt into an array of lines.
  function qStats(text = '') {
    let lines = text ? 1 : 0;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
    return { lines, chars: text.length };
  }
  const qCount = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const qWhen = s => ['running', 'queued'].includes(s?.status) ? 'Sends when OMP finishes' : 'Sends after your next message';
  const qAttachText = q => q.hasImage && q.pdfs?.length ? 'Image and PDF attached' : q.hasImage ? 'Image attached' : q.pdfs?.length ? 'PDF attached' : '';
  // The companion's limit for a queued message's text (edit_follow_up / follow_up in companion/session-command.mjs).
  const QUEUE_MAX = 200000;
  const MOD_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⌘' : 'Ctrl';
  const qIcon = d => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const Q_SEND = qIcon('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'), Q_EDIT = qIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>');
  const Q_PREV = qIcon('<path d="m15 18-6-6 6-6"/>'), Q_NEXT = qIcon('<path d="m9 18 6-6-6-6"/>');
  // A queued message's images: each opens in the lightbox with the others (the .queued-image group).
  const queuedImages = (q, big) => q.hasImage && q.imagePreview?.length ? `<div class="queued-image${big ? ' qv-images' : ''}">${[].concat(q.imagePreview).map((src, i, all) => `<button type="button" class="btn-reset" data-lightbox aria-label="View queued image${all.length > 1 ? ' ' + (i + 1) : ''} full size"${fullAttrs(q.images?.[i])}><img src="${esc(src)}" decoding="async" alt="Queued image${all.length > 1 ? ' ' + (i + 1) : ''}"></button>`).join('')}</div>` : '';
  const saveQueueOpen = () => { try { sessionStorage.setItem('omp-queue-open', JSON.stringify([...S.queueOpen])); } catch {} };

  function renderQueue(s) {
    const el = $('#queued'), items = s?.queuedMessages || [];
    syncQueueView();
    el.hidden = !items.length;
    if (!items.length) { setIfChanged(el, ''); return; }
    const waiting = !['running', 'queued'].includes(s.status);
    const when = qWhen(s);
    const open = S.queueOpen.has(S.view) && items.length > 1;
    const count = `${items.length} ${items.length === 1 ? 'message' : 'messages'} queued`;
    const toggle = items.length > 1 ? `<button class="btn sm ghost queued-toggle" data-qtoggle aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Show all'} queued messages" title="${open ? 'Collapse' : 'Show all'}">${qIcon(`<path d="${open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/>`)}</button>` : '';
    // Collapsed: one row like a chat app's queue: the count, the next message to go out, and its actions. The preview
    // opens the message in full; a message of several lines says how long it is, so the cut-off is visible.
    if (!open) {
      const q = items[0], { lines } = qStats(q.text);
      const first = (q.text || '').slice(0, 300).replace(/\s+/g, ' ').trim();
      el.classList.add('compact');
      setIfChanged(el, `<div class="queued-row" title="${esc(when)}"><strong>${count}</strong><button type="button" class="btn-reset queued-preview" data-qview="${esc(q.id)}" aria-label="Read the queued message in full${lines > 1 ? `, ${qCount(lines, 'line', 'lines')}` : ''}" title="Read the full message">${q.hasImage ? '<span class="queued-tag">[Image]</span>' : ''}${q.pdfs?.length ? '<span class="queued-tag">[PDF]</span>' : ''}<span class="queued-first${first ? '' : ' muted'}">${esc(first || qAttachText(q))}</span>${lines > 1 ? `<span class="queued-lines">${qCount(lines, 'line', 'lines')}</span>` : ''}</button>${queuedActions(q, waiting)}${toggle}</div>`);
      return;
    }
    el.classList.remove('compact');
    setIfChanged(el, `<div class="queued-head"><strong>${count}</strong><span>${when}</span>${toggle}</div>`
      + items.map((q, i) => {
        const { lines, chars } = qStats(q.text), clipped = lines > 3 || chars > 280;
        return `<div class="queued-item"><span class="queued-number">${i + 1}</span><div class="queued-content">
          <button type="button" class="btn-reset queued-text" data-qview="${esc(q.id)}" aria-label="Read queued message ${i + 1} in full${clipped ? `, ${qCount(lines, 'line', 'lines')}` : ''}" title="Read the full message"><span class="queued-clip${q.text ? '' : ' muted'}">${esc(q.text ? q.text.slice(0, 1200) : qAttachText(q))}</span>${clipped ? `<span class="queued-more">Read all · ${qCount(lines, 'line', 'lines')}</span>` : ''}</button>
          ${queuedImages(q)}${pdfChips(q.pdfs, true)}</div>
          ${queuedActions(q, waiting)}</div>`;
      }).join(''));
  }
  function queuedActions(q, waiting) {
    return `<div class="queued-actions"><button class="btn sm ghost" data-qsend="${esc(q.id)}" aria-label="${waiting ? 'Send now' : 'Steer now'}" title="${waiting ? 'Send now' : 'Steer now: redirect the current work with this message'}">${Q_SEND}</button><button class="btn sm ghost" data-qedit="${esc(q.id)}" aria-label="Edit queued message" title="Edit queued message">${Q_EDIT}</button><button class="btn sm ghost" data-qremove="${esc(q.id)}" aria-label="Remove queued message" title="Remove queued message">✕</button></div>`;
  }
  async function steerCommand(type, id, message) {
    const c = current();
    if (c.kind !== 'session') return;
    try { await api(`/sessions/${c.id}/command?lean=1`, { type, id, ...(message ? { message } : {}) }); }
    catch (e) { toast(e.message, 'err'); }
    S.editSteer = null; S.lastSig = ''; await refresh();
  }
  function saveSteer(btn) {
    const message = $('#thread [data-steerinput]')?.value || '';
    if (!message.trim()) return;
    btn.disabled = true;
    steerCommand('edit_steer', S.editSteer.id, message);
  }
  // A queue command for session `sid` (the current one by default); true when the companion took it.
  async function queuedAction(type, id, message, sid = current().kind === 'session' ? current().id : '') {
    if (!sid) return false;
    let ok = true;
    try { await api(`/sessions/${encodeURIComponent(sid)}/command?lean=1`, { type, id, ...(type === 'edit_follow_up' ? { message } : {}) }); }
    catch (e) { ok = false; toast(e.message, 'err'); }
    await refresh();
    return ok;
  }

  // ---------- queued message viewer ----------
  // A queued message read in full (formatted as in the chat, or its raw text) and edited in a large editor: a dialog
  // over the composer, a full-screen sheet on a phone, so the queue box above the composer stays one row or a short
  // list. Its state is the dialog's _qv; every poll renders it again (renderQueue → syncQueueView) without touching the
  // editor, so a message sent, removed or changed elsewhere meanwhile keeps what the user typed and says what happened.
  const qvItems = qv => S.store?.sessions.find(x => x.id === qv.sid)?.queuedMessages || [];
  const qvDraft = dialog => dialog.querySelector('[data-qvinput]')?.value;
  const qvFocus = dialog => (dialog.querySelector('[data-qvinput]') || dialog.querySelector('.qv-read'))?.focus({ preventScroll: true });
  const QV_DISCARD = 'Discard your unsaved changes to this queued message?';
  function qvDirty(dialog) {
    const qv = dialog._qv, draft = qvDraft(dialog);
    if (qv?.mode !== 'edit' || draft == null) return false;
    return qvItems(qv).some(q => q.id === qv.id) ? draft !== qv.base : !!draft.trim();
  }
  function syncQueueView() { const d = $('#modal'); if (d?._qv) renderQueueView(d); }
  function openQueueView(id, edit) {
    const c = current();
    if (c.kind !== 'session') return;
    const q = S.store?.sessions.find(x => x.id === c.id)?.queuedMessages?.find(x => x.id === id);
    if (!q) return;
    const dialog = modal('Queued message', '<div class="qv"><div class="qv-bar"></div><div class="qv-note" role="status" aria-live="polite" hidden></div><div class="qv-main"></div><div class="qv-foot"></div></div>');
    if (!dialog) return;
    dialog.classList.add('queue-modal');
    // raw: null follows the message (a very long one starts as plain text, which renders at once); busy: the request
    // in flight ('save', 'send', 'remove', 'requeue'); md: the last formatted text, so polls don't parse it again.
    dialog._qv = { sid: c.id, id, last: q, mode: 'read', raw: null, base: '', busy: '', md: { key: null, html: '' } };
    dialog._beforeClose = () => !qvDirty(dialog) || confirm(QV_DISCARD);
    if (edit) qvEdit(dialog);
    else { renderQueueView(dialog); qvFocus(dialog); }
  }
  function renderQueueView(dialog) {
    const qv = dialog._qv, s = S.store?.sessions.find(x => x.id === qv.sid), items = s?.queuedMessages || [];
    const i = items.findIndex(q => q.id === qv.id), gone = i < 0, q = gone ? qv.last : items[i];
    qv.last = q;
    const [bar, note, main, foot] = dialog.querySelector('.qv').children;
    const editing = qv.mode === 'edit', text = q.text || '', draft = editing ? qvDraft(dialog) ?? text : text;
    const n = items.length, waiting = !['running', 'queued'].includes(s?.status), busy = qv.busy ? ' disabled aria-busy="true"' : '';
    const raw = qv.raw ?? text.length > 100000;
    dialog.classList.toggle('qv-editing', editing);
    // Where it stands in the queue; ← → (and the arrows here) go through the queue, wrapping at its ends.
    const pos = gone ? (n ? `– / ${n}` : '') : n > 1 ? `${i + 1} / ${n}` : '';
    const nav = !editing && (gone ? n > 0 : n > 1)
      ? `<div class="qv-nav" role="group" aria-label="Queued messages"><button type="button" class="btn ghost" data-qvnav="-1" aria-label="Previous queued message" title="Previous (←)">${Q_PREV}</button><span class="qv-pos" aria-live="polite">${pos}</span><button type="button" class="btn ghost" data-qvnav="1" aria-label="Next queued message" title="Next (→)">${Q_NEXT}</button></div>`
      : pos ? `<span class="qv-pos">${pos}</span>` : '';
    const { lines, chars } = qStats(draft), over = chars > QUEUE_MAX;
    const size = draft ? `<span class="${over ? 'qv-over' : ''}">${qCount(lines, 'line', 'lines')} · ${qCount(chars, 'character', 'characters')}${over ? ` · limit ${QUEUE_MAX.toLocaleString('en-US')}` : ''}</span>` : '';
    const meta = `<span class="qv-meta">${size}${gone ? '' : `<span>${esc(qWhen(s))}</span>`}</span>`;
    const seg = !editing && text ? `<div class="qv-seg" role="group" aria-label="Show the message as"><button type="button" class="btn sm${raw ? ' ghost' : ''}" data-qvraw="0" aria-pressed="${!raw}">Formatted</button><button type="button" class="btn sm${raw ? '' : ' ghost'}" data-qvraw="1" aria-pressed="${raw}">Raw</button></div>` : '';
    setIfChanged(bar, nav + meta + seg);
    // What happened to the message meanwhile (never while this dialog's own request settles).
    let msg = '', reload = false;
    if (qv.busy) msg = '';
    else if (gone) msg = editing ? 'This message left the queue while you were editing: it was sent or removed. Your text is still here, to send as a new message or copy.' : n ? 'This message is no longer queued: it was sent or removed.' : 'The queue is empty: this message was sent or removed.';
    else if (editing && text !== qv.base) { msg = 'This message was changed elsewhere while you were editing. Saving replaces that version with yours.'; reload = true; }
    setIfChanged(note, msg ? `<p>${esc(msg)}</p>${reload ? '<button type="button" class="btn sm" data-qvreload>Load that version</button>' : ''}` : '');
    note.hidden = !msg;
    if (editing) { const ta = main.querySelector('[data-qvinput]'); if (ta) ta.readOnly = !!qv.busy; }
    else {
      let body;
      if (!text) body = `<p class="qv-empty">No text: this message sends only its ${q.hasImage && q.pdfs?.length ? 'attachments' : q.hasImage ? 'image' : 'PDF'}.</p>`;
      else if (raw) body = `<pre class="qv-raw">${esc(text)}</pre>`;
      else { if (qv.md.key !== text) qv.md = { key: text, html: md(text, true) }; body = `<div class="md qv-md">${qv.md.html}</div>`; }
      setIfChanged(main, `<div class="qv-read" tabindex="0" role="document" aria-label="Message text">${body}${queuedImages(q, true)}${pdfChips(q.pdfs, true)}</div>`);
    }
    const keys = `<span class="qv-keys"><kbd>${MOD_KEY}</kbd> <kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel</span>`;
    setIfChanged(foot, editing
      ? keys + (gone
        ? `<button type="button" class="btn ghost" data-qvcancel${busy}>Discard</button><button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn primary" data-qvrequeue${busy}>${qv.busy === 'requeue' ? 'Sending…' : waiting ? 'Send as new message' : 'Queue as new message'}</button>`
        : `<button type="button" class="btn ghost" data-qvcancel${busy}>Cancel</button><button type="button" class="btn primary" data-qvsave${busy}>${qv.busy === 'save' ? 'Saving…' : 'Save'}</button>`)
      : gone
        ? `<button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn primary" data-modal-close>Close</button>`
        : `<button type="button" class="btn ghost danger qv-remove" data-qvremove${busy}>${qv.busy === 'remove' ? 'Removing…' : 'Remove'}</button><button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn" data-qvedit title="Edit (E)"${busy}>${Q_EDIT}Edit</button><button type="button" class="btn primary" data-qvsend${busy} title="${waiting ? 'Send it now' : 'Steer now: redirect the current work with this message'}">${Q_SEND}${qv.busy === 'send' ? 'Sending…' : waiting ? 'Send now' : 'Steer now'}</button>`);
  }
  function qvEdit(dialog) {
    const qv = dialog._qv, q = qvItems(qv).find(x => x.id === qv.id);
    if (!q) { renderQueueView(dialog); return; }
    const attach = q.hasImage || q.pdfs?.length;
    qv.mode = 'edit'; qv.base = q.text || '';
    const main = dialog.querySelector('.qv-main');
    main._html = null;
    setIfChanged(main, `<textarea class="qv-input" data-qvinput${spell()} aria-label="Edit queued message" placeholder="${attach ? 'No text: only the attachments are sent' : 'Write the message'}">${esc(qv.base)}</textarea>${attach ? `<div class="qv-attach"><span>Attachments stay as they are</span>${queuedImages(q, true)}${pdfChips(q.pdfs, true)}</div>` : ''}`);
    const ta = main.querySelector('[data-qvinput]');
    let frame = 0;
    ta.addEventListener('input', () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (dialog.isConnected) renderQueueView(dialog); }); });
    renderQueueView(dialog);
    ta.focus({ preventScroll: true }); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
  }
  function qvCancel(dialog) {
    if (dialog._qv.busy || (qvDirty(dialog) && !confirm(QV_DISCARD))) return;
    dialog._qv.mode = 'read';
    renderQueueView(dialog); qvFocus(dialog);
  }
  function qvReload(dialog) {
    if (qvDirty(dialog) && !confirm('Replace your text with the version changed elsewhere?')) return;
    qvEdit(dialog);
  }
  function qvStep(dialog, d) {
    const qv = dialog._qv, items = qvItems(qv);
    if (qv.mode === 'edit' || !items.length) return;
    const i = items.findIndex(q => q.id === qv.id);
    if (i >= 0 && items.length < 2) return;
    // The rendering replaces the text (and the position between the arrows): focus stays on the arrow used, else the text.
    const was = document.activeElement?.dataset?.qvnav;
    qv.id = items[i < 0 ? (d > 0 ? 0 : items.length - 1) : (i + d + items.length) % items.length].id;
    renderQueueView(dialog);
    const r = dialog.querySelector('.qv-read'); if (r) r.scrollTop = 0;
    (was ? dialog.querySelector(`[data-qvnav="${was}"]`) : r)?.focus({ preventScroll: true });
  }
  async function qvSave(dialog) {
    const qv = dialog._qv, draft = qvDraft(dialog), q = qvItems(qv).find(x => x.id === qv.id);
    if (draft == null || qv.busy) return;
    if (!q) { toast('This message is no longer queued. Send it as a new message, or copy it.', 'err'); return; }
    if (!draft.trim() && !(q.hasImage || q.pdfs?.length)) { toast('Write a message, or remove it from the queue instead.', 'err'); return; }
    if (draft.length > QUEUE_MAX) { toast(`Shorten the message to ${QUEUE_MAX.toLocaleString('en-US')} characters or fewer.`, 'err'); return; }
    if (draft === (q.text || '')) { qv.mode = 'read'; renderQueueView(dialog); qvFocus(dialog); return; }
    qv.busy = 'save'; renderQueueView(dialog);
    const ok = await queuedAction('edit_follow_up', qv.id, draft, qv.sid);
    qv.busy = '';
    if (!dialog.isConnected) return;
    if (ok) { qv.mode = 'read'; toast('Saved'); }
    renderQueueView(dialog); qvFocus(dialog);
  }
  async function qvSend(dialog) {
    const qv = dialog._qv;
    if (qv.busy) return;
    qv.busy = 'send'; renderQueueView(dialog);
    const ok = await queuedAction('send_follow_up', qv.id, undefined, qv.sid);
    qv.busy = '';
    if (!dialog.isConnected) return;
    if (ok) closeModal(); else renderQueueView(dialog);
  }
  async function qvRemove(dialog) {
    const qv = dialog._qv;
    if (qv.busy || !confirm('Remove this queued message? It has not been sent to OMP.')) return;
    const at = qvItems(qv).findIndex(q => q.id === qv.id);
    qv.busy = 'remove'; renderQueueView(dialog);
    const ok = await queuedAction('cancel_follow_up', qv.id, undefined, qv.sid);
    qv.busy = '';
    if (!dialog.isConnected) return;
    const rest = qvItems(qv);
    if (ok && !rest.length) { closeModal(); toast('Removed from the queue'); return; }
    if (ok) { qv.id = rest[Math.max(0, Math.min(at, rest.length - 1))].id; toast('Removed from the queue'); }
    renderQueueView(dialog); qvFocus(dialog);
  }
  // The edited message left the queue meanwhile: its text goes again as a new message (queued while OMP works).
  async function qvRequeue(dialog) {
    const qv = dialog._qv, draft = qvDraft(dialog) ?? '';
    if (qv.busy) return;
    if (!draft.trim()) { toast('There is no text to send.', 'err'); return; }
    if (draft.length > QUEUE_MAX) { toast(`Shorten the message to ${QUEUE_MAX.toLocaleString('en-US')} characters or fewer.`, 'err'); return; }
    const s = S.store?.sessions.find(x => x.id === qv.sid), live = ['running', 'queued'].includes(s?.status);
    qv.busy = 'requeue'; renderQueueView(dialog);
    try {
      await api(`/sessions/${encodeURIComponent(qv.sid)}/command?lean=1`, { type: 'follow_up', message: draft });
      qv.busy = ''; qv.mode = 'read';
      if (dialog.isConnected) closeModal();
      toast(live ? 'Queued again. Sends when OMP finishes' : 'Sent');
    } catch (e) {
      qv.busy = ''; toast(e.message, 'err');
      if (dialog.isConnected) renderQueueView(dialog);
    }
    refresh();
  }
  function queueViewClick(b) {
    const dialog = b.closest('#modal'), d = b.dataset;
    if (!dialog?._qv || b.disabled) return;
    if (d.qvnav) qvStep(dialog, +d.qvnav);
    else if (d.qvraw) { dialog._qv.raw = d.qvraw === '1'; renderQueueView(dialog); dialog.querySelector(`[data-qvraw="${d.qvraw}"]`)?.focus(); }
    else if ('qvedit' in d) qvEdit(dialog);
    else if ('qvsend' in d) qvSend(dialog);
    else if ('qvremove' in d) qvRemove(dialog);
    else if ('qvcopy' in d) copy(qvDraft(dialog) ?? dialog._qv.last.text ?? '', 'Message copied');
    else if ('qvsave' in d) qvSave(dialog);
    else if ('qvcancel' in d) qvCancel(dialog);
    else if ('qvrequeue' in d) qvRequeue(dialog);
    else if ('qvreload' in d) qvReload(dialog);
  }
  // Keys while it is open: in the editor Ctrl/⌘+Enter (or +S) saves and Esc cancels; reading, Esc closes, ← → go
  // through the queue and E edits. Ahead of the app's own keys (a capture listener), which a dialog keeps off anyway.
  document.addEventListener('keydown', e => {
    const dialog = $('#modal'), qv = dialog?._qv;
    if (!qv || e.isComposing || e.keyCode === 229 || $('#lightbox') || S.picker) return;
    const mod = e.ctrlKey || e.metaKey;
    if (qv.mode === 'edit') {
      if ((mod && e.key === 'Enter') || (mod && !e.shiftKey && !e.altKey && keyIs(e, 's'))) qvSave(dialog);
      else if (e.key === 'Escape') qvCancel(dialog);
      else return;
    } else if (e.key === 'Escape') closeModal();
    else if (mod || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) return;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') qvStep(dialog, e.key === 'ArrowLeft' ? -1 : 1);
    else if (keyIs(e, 'e') && !e.shiftKey && qvItems(qv).some(q => q.id === qv.id)) qvEdit(dialog);
    else return;
    e.preventDefault(); e.stopPropagation();
  }, true);
  // Leaving the page with an unsaved edit asks first, as closing the dialog does.
  addEventListener('beforeunload', e => { const d = $('#modal'); if (d?._qv && qvDirty(d)) { e.preventDefault(); e.returnValue = ''; } });

  const editorApplied = new Map(); // session id → last applied set_editor_text id
  const SEND_ICON = '<svg class="send-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  // Work the user can sign off: finished, stopped or failed, with a prompt behind it.
  const completable = s => ['review', 'paused', 'error'].includes(s.status) && hasPrompt(s);
  function renderComposer(s, native) {
    if (S.role === 'read') {
      const el = $('#input');
      if (el) { el.disabled = true; el.placeholder = 'Read-only device'; }
      return;
    }
    const input = $('#input'), hint = $('#hint'), buttons = $('#buttons'), line = $('#statusLine');
    // Open in Claude Code in a terminal: read-only here, the bar offers Take over instead of the composer.
    const lv = s ? cliLiveOfSession(s) : liveOfRow(native);
    renderCliBar(lv);
    if (lv) return;
    const attachment = attached().length > 0;
    renderAttachments();
    let placeholder, hintText, btns, status = '';
    const has = !!input.value.trim() || !!attachment;
    // While an enhance runs the draft is about to be replaced: nothing can be sent from it. A PDF still being read holds Send too.
    const enhancing = S.enhance.get(S.view), sending = S.sending.has(S.view), busy = sending || !!enhancing || attachLoading(attached());
    const command = /^\/\S/.test(input.value.trim());
    const choice = !s && native ? S.nativeChoice.get(current().file) : null;
    const nAdv = !s && native ? S.nativeAdv.get(current().file) ?? S.advCfg?.enabled : undefined;
    const nAdvChip = !s && native ? `<button class="model-chip adv-chip ${nAdv ? 'on' : ''}" data-act="nativeAdv" title="Advisor for this session once it starts"><span aria-hidden="true">⚑</span> <span>Advisor ${nAdv === undefined ? 'default' : nAdv ? 'on' : 'off'}</span></button>` : '';
    // Claude Code: its own model menu and no OMP chips (fast mode, advisor); auto-approve answers its permission asks.
    setIfChanged($('#modelSlot'), s ? (isClaude(s) ? claudeModelChip(s.claudeModel || s.model, s.thinkingChoice) + permChip(s) + autoChip(s) : isAgy(s) ? agyModelChip(s.agyModel || s.model, s.thinkingChoice) + permChip(s) + autoChip(s) : isCodex(s) ? codexModelChip(s.codexModel ?? s.model, s.thinkingChoice) + permChip(s) + autoChip(s) : modelChip(sessionModel(s), s.thinking, defaultLabel(), s) + voiceChip(s) + fastChip(sessionModel(s), s.fast?.enabled) + advisorChip(s) + autoChip(s))
      : claudeRow(native) ? claudeModelChip(choice?.model || native.model, choice?.thinking)
      : agyRow(native) ? agyModelChip(choice?.model || native.model, choice?.thinking)
      : codexRow(native) ? codexModelChip(choice?.model || native.model, choice?.thinking)
      : (choice ? modelChip(choice.model, choice.thinking, 'Saved model') : modelChip(native?.model, native?.thinking, 'Saved model')) + nAdvChip);
    // A failed read is retried on the next render; settings saves and advisor model changes clear S.advCfg so the chips follow the new config.
    if ((s || native) && !S.advCfg && !S.advCfgLoading) { S.advCfgLoading = true; api('/advisor').then(cfg => { S.advCfg = cfg; update(); }, () => { }).finally(() => { S.advCfgLoading = false; }); }
    if (!s) {
      placeholder = 'Continue this session…';
      hintText = 'Enter to continue · Shift+Enter for a new line';
      btns = `<button class="btn primary" data-act="send" ${has && !busy ? '' : 'disabled'}>${sending ? 'Starting…' : 'Continue ↵'}</button>`;
      status = `<span class="grow">From ${claudeRow(native) ? 'Claude Code' : agyRow(native) ? 'Antigravity CLI' : codexRow(native) ? 'Codex CLI' : 'OMP'} history${native?.cwd ? ' · ' + esc(native.cwd) : ''}. Don't continue it here while it's still open in a terminal.</span>`;
    } else if (s.status === 'running' || s.status === 'queued') {
      placeholder = 'Steer OMP while it works…';
      hintText = (command ? 'Enter runs command' + hotkeyHint('follow_up', 'queues for later') : 'Enter steers now' + hotkeyHint('interrupt', 'stops & sends') + hotkeyHint('follow_up', 'queues'));
      const queueBtn = `<button class="btn" data-act="follow_up" ${has && !busy ? '' : 'disabled'} title="Send after OMP finishes${esc(hotkeyList('follow_up').length ? ` (${hotkeyList('follow_up').join(', ')})` : '')}">Queue</button>`;
      const stopSendTitle = `Stop the current turn and send this instead${esc(hotkeyList('interrupt').length ? ` (${hotkeyList('interrupt').join(', ')})` : '')}`;
      // Phones: one row beside the draft. Empty: ■. With a draft: ⋯ (Queue, Stop & send, Stop) and the send arrow. CSS picks
      // from the same buttons (.has-draft), so the row keeps its height while typing.
      if (phone() && S.compactComposer) btns = `<div class="menu composer-more"><button class="btn ghost" type="button" data-act="menu" aria-label="More: Queue, Stop &amp; send, Stop" aria-haspopup="true" aria-expanded="false">⋯</button><div class="menu-pop">${queueBtn.replace(' class="btn"', '')}${has && !command && !busy ? `<button data-act="interrupt" title="${stopSendTitle}">■ Stop &amp; send</button>` : ''}<button class="danger" data-act="abort">■ Stop the current turn</button></div></div>`
        + `<button class="btn primary composer-send" data-act="${command ? 'send' : 'steer'}" ${has && !busy ? '' : 'disabled'} aria-label="${command ? 'Run command' : 'Steer'}" title="${command ? 'Run this slash command now (Enter)' : 'Redirect the current work at the next tool or turn boundary (Enter)'}">${SEND_ICON}</button>`
        + `<button class="btn danger composer-abort" data-act="abort" title="Stop the current turn" aria-label="Stop the current turn">■</button>`;
      else btns = `${queueBtn}
        <button class="btn primary" data-act="${command ? 'send' : 'steer'}" ${has && !busy ? '' : 'disabled'} title="${command ? 'Run this slash command now (Enter)' : 'Redirect the current work at the next tool or turn boundary (Enter)'}">${command ? 'Run ↵' : 'Steer ↵'}</button>
        ${has && !command && !busy ? `<button class="btn" data-act="interrupt" title="${stopSendTitle}">■ Stop &amp; send</button>` : ''}
        <button class="btn danger" data-act="abort" title="Stop the current turn" aria-label="Stop the current turn">■</button>`;
    } else {
      const fresh = s.messages ? !hasPrompt(s) : !s.prompt && !s.workStartedAt;
      placeholder = fresh ? 'What should OMP do?' : s.status === 'done' ? 'Send a message to reopen this session…' : 'Reply to continue…';
      hintText = 'Enter to send · Shift+Enter new line · / commands · !cmd shell';
      // Phones: the row holds one action. With nothing typed there is nothing to send, so work to sign off offers Mark done there.
      btns = phone() && !has && !busy && completable(s) ? `<button class="btn composer-done${s.status === 'review' ? ' primary' : ''}" data-act="complete" aria-label="Mark done">✓ Done</button>`
        : phone() ? `<button class="btn primary composer-send" data-act="send" aria-label="${sending ? 'Sending' : 'Send'}" ${has && !busy ? '' : 'disabled'}>${SEND_ICON}</button>`
        : `<button class="btn primary" data-act="send" ${has && !busy ? '' : 'disabled'}>${sending ? 'Sending…' : 'Send ↵'}</button>`;
      // An automatic resume the companion scheduled (rate limit, lost connection; auto-approve) is shown with its time.
      const resume = s.connectionResume || s.rateLimitResume;
      // The turn's error card is already in the transcript just above: the bar points at it instead of saying it twice.
      const errText = s.error || 'OMP reported an error.', lastShown = s.messages?.findLast(m => !(m.role === 'user' && m.steer)), carded = lastShown?.role === 'system' && lastShown.text === errText;
      if (s.status === 'error') status = `<span class="grow">⚠ ${carded ? 'The last turn ended on the error above.' : esc(errText)}${resume ? ` · Resending automatically at ${esc(clock(resume.at))}${s.connectionResume?.attempt ? ` (attempt ${+s.connectionResume.attempt} of 3)` : ''}` : ''}</span><button class="btn sm" data-act="retry">Retry last message</button>`;
    }
    // Hosted commands still working in the background (/cleanse, /omfg), during a turn or after it: each has its own Stop,
    // the TUI's Esc on that command's panel; the turn's ■ leaves them running.
    const runs = Object.entries(s?._commandRuns || {});
    if (runs.length) status = `<span class="grow">${esc(runs.map(([, label]) => label).join(', '))} running…</span>` + runs.map(([key, label]) => `<button class="btn sm danger" data-act="stopCommands" data-run="${esc(key)}" title="Stop ${esc(label)}">■ Stop ${esc(label)}</button>`).join('');
    if (s?._planReview) {
      status = `<span class="grow">Plan ready for review. Approval is required before implementation.</span><button class="btn sm primary" data-plan-review="${esc(s.id)}" ${S.planBusy.has(s.id) ? 'disabled' : ''}>Review plan</button>`;
      placeholder = 'Type feedback to keep planning without approving…';
    }
    if (enhancing) { const m = splitSel(enhancing.model); status = `<span class="grow">Enhancing (${esc(enhanceModeLabel(enhancing.mode))}) with ${esc(modelName(m.sel) || 'OMP')} · ${enhancing.reconnecting ? 'reconnecting to the companion, the enhance keeps running there' : esc(enhancing.step || 'starting')}…${s?.draft ? ' · Draft kept if you leave' : ''}</span>`; }
    else if (s?.draft && S.enhanceFail.get(S.view)) status = `<span class="grow wrap">⚠ Enhance failed: ${esc(S.enhanceFail.get(S.view))} · Draft kept until you send or discard it</span>${DISCARD_DRAFT_BTN}`;
    else if (s?.draft) status = `<span class="grow">Draft · kept until you send or discard it</span>${DISCARD_DRAFT_BTN}`;
    if (s?._bash) btns = `<button class="btn danger" data-act="abortBash" title="Stop the shell command">■ Stop command</button>` + btns;
    // Extensions can pre-fill the composer (set_editor_text); apply each request once, after any unsent draft. Not before this
    // page knows the view's synced draft (it would add to an empty composer and save that over the draft), and once applied
    // the companion forgets the request, so other devices and later page loads take it from the synced draft instead.
    if (s?._editorText && editorApplied.get(s.id) !== s._editorText.id && draftKnown(S.view)) {
      const id = s._editorText.id;
      editorApplied.set(s.id, id); input.value = input.value.trim() ? input.value + '\n\n' + s._editorText.text : s._editorText.text; drafts.set(S.view, input.value); autosize(input);
      api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'editor_text_applied', id }).catch(() => {});
    }
    // The same composer drives Claude Code and Antigravity CLI sessions: its words name that engine, and !cmd (OMP's shell) is not offered.
    if (isClaude(s) || claudeRow(native)) {
      placeholder = placeholder.replace(/\bOMP\b/g, 'Claude Code'); hintText = hintText.replace(' · !cmd shell', ' · Shift+Tab permission mode');
      status = status.replace('From OMP history', 'From Claude Code history').replace('OMP reported an error.', 'Claude Code reported an error.');
    } else if (isAgy(s) || agyRow(native)) {
      placeholder = placeholder.replace(/\bOMP\b/g, 'Antigravity CLI'); hintText = hintText.replace(' · !cmd shell', ' · Shift+Tab permission mode');
      status = status.replace('From OMP history', 'From Antigravity CLI history').replace('OMP reported an error.', 'Antigravity CLI reported an error.');
    } else if (isCodex(s) || codexRow(native)) {
      placeholder = placeholder.replace(/\bOMP\b/g, 'Codex'); hintText = hintText.replace(' · !cmd shell', ' · Shift+Tab mode');
      status = status.replace('From OMP history', 'From Codex CLI history').replace('OMP reported an error.', 'Codex CLI reported an error.');
    }
    if (input.placeholder !== placeholder) input.placeholder = placeholder;
    input.readOnly = !!enhancing;
    const slot = $('#enhanceSlot'); if (slot) setIfChanged(slot, enhanceButton(S.view, input.value));
    const commitSlot = $('#commitSlot'); if (commitSlot) setIfChanged(commitSlot, s ? `<button class="btn sm ghost" data-act="commitRelated" type="button" aria-label="Commit related changes" title="Ask OMP to commit only the changes from its work in this session${s.status === 'running' || s.status === 'queued' ? ' (queued until it finishes)' : ''}" ${sending ? 'disabled' : ''}>Commit</button>${mergeButton(s)}` : '');
    hint.textContent = hintText;
    setIfChanged(buttons, btns);
    line.className = 'status-line' + (s?.status === 'error' || (s?.draft && S.enhanceFail.has(S.view)) ? ' err' : '');
    setIfChanged(line, status);
    renderGhost();
    composerMode(s);
    pinStack();
  }

  // ---------- extension UI: links, widgets, status, notifications ----------
  const plain = v => String(v).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const voiceAvailable = s => !!s && !isClaude(s) && !isAgy(s) && !isCodex(s) && !s.copying && !s._unhosted?.includes('live') && !cliLiveOfSession(s);
  const voiceSession = () => {
    const c = current();
    return c.kind === 'session' && S.store?.sessions.find(s => s.id === c.id && (s._live || voiceAvailable(s)));
  };
  const voiceIcon = kind => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kind === 'mic' ? '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>' : '<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>'}</svg>`;
  // New session can start a call too (startLiveFromHome): a folder is picked, OMP is the engine and nothing is starting.
  const homeVoice = () => current().kind === 'home' && !!S.home.listing && homeEngine() === 'omp' && !S.sending.has(S.view);
  const voiceChip = s => !voiceAvailable(s) || s._live ? '' : voiceStartButton();
  const voiceStartButton = (disabled = false) => `<button type="button" class="model-chip" data-act="voice" data-voice="start" ${disabled ? 'disabled ' : ''}aria-label="Start live voice on the companion computer" title="Start a voice call using the companion computer’s microphone and speakers (/live)">${voiceIcon('mic')} Live</button>`;
  // Never send a toggle from a button: an out-of-date End button must not open a new microphone.
  function voiceAction(action) {
    if (action === 'start') {
      // A call goes on while other sessions are viewed; a second one would share the computer's microphone with it.
      const c = current(), other = S.store?.sessions.find(s => s._live && !s._live.remote && !(c.kind === 'session' && s.id === c.id));
      if (other) return toast(`A live call is running in “${other.title}”. End it there first.`, 'err');
      if (c.kind === 'home') return startLiveFromHome();
    }
    if (!voiceSession()) return;
    return sessionAction(action === 'stop' ? { type: 'stop_commands', run: 'live' } : { type: 'prompt', message: '/live ' + action, control: true });
  }
  function voiceBar(s) {
    const call = s._live, [title, heard] = s._widgets.live;
    const device = (kind, label, name) => `<button type="button" class="btn sm ghost" data-act="voice" data-voice="${kind}" ${call.ready ? '' : 'disabled'} title="${esc(label)}: ${esc(name || 'System default')}" aria-label="Choose ${label}: ${esc(name || 'System default')}">${voiceIcon(kind)}</button>`;
    return `<div class="live-call" role="group" tabindex="0" aria-label="Live voice on ${esc(call.remote || 'the companion computer')}">
      <div class="live-state"><strong role="status">${esc(title)}</strong><span>${esc(heard || `Audio on ${call.remote || 'the companion computer'}`)}</span></div>
      <div class="live-meters"><meter data-level="input" aria-label="Microphone level"></meter><meter data-level="output" aria-label="Speaker level"></meter></div>
      ${device('mic', 'microphone', call.microphone)}${device('speaker', 'speaker', call.speaker)}
      <button type="button" class="btn sm" data-act="voice" data-voice="${call.muted ? 'unmute' : 'mute'}">${call.muted ? 'Unmute' : 'Mute'}</button>
      <button type="button" class="btn sm danger" data-act="voice" data-voice="stop">End call</button>
    </div>`;
  }
  // Alerts (open-link request, /loop, file overlaps) in order of importance. The first one is always a full row with its
  // buttons; the rest go in one list under it that holds a few rows and scrolls in itself. Phones fold that list behind a
  // "+N" button on the first row (S.alertsOpen), and every alert there is one line. Nothing here is a live region (each
  // render rebuilds these nodes, which would read them again); #alertLive announces an alert once, when it first shows.
  const ovSig = o => o.count + '\n' + o.files.join('\n');
  const alertSaid = new Set(); // session id + NUL + alert key already announced
  function renderExtras(s) {
    const el = $('#extras'), mobile = phone(), alerts = [], parts = [];
    // /login's flow (s._login, the same for the typed command and the ⋯ menu, on every device): what OMP is doing, then its
    // link with Open and Copy (finish on another device: copy it there); ✕ cancels the login for everyone. Other sign-in
    // links (an extension's) only hide here. The desktop app opens links in the system browser (/__desktop/open).
    const login = s?._login, link = s?._openUrl && (login || S.urlDismissed !== s._openUrl.id) ? s._openUrl : null;
    const safeUrl = link && /^(https?:|mailto:)/i.test(link.url);
    // linkBtn, not openLink: the overlap alert below calls the file opener openLink(), which a same-named string here hid.
    const linkBtn = !link ? '' : safeUrl ? `<a class="btn sm primary" href="${esc(isDesktop && /^https?:/i.test(link.url) ? '/__desktop/open?url=' + encodeURIComponent(link.url) : link.url)}"${isDesktop ? '' : ' target="_blank" rel="noopener noreferrer"'}>Open link</a>` : `<code>${esc(link.url)}</code>`;
    const copyLink = link ? `<button class="btn sm ghost" data-copy-text="${esc(link.url)}" title="Copy the link, to sign in on another device">Copy</button>` : '';
    if (login) {
      const who = login.name || 'the provider';
      const text = link ? link.instructions || login.instructions || `Open the link to sign in to ${who}, here or on another device.` : login.message || `Starting ${who} login…`;
      const progress = login.progress && login.progress !== text ? login.progress : '';
      alerts.push({ key: 'login:' + (link ? link.id : login.phase || ''), say: [text, progress].filter(Boolean).join('. '), cls: 'extra-link extra-login', body: `${link ? '<span aria-hidden="true">🔑</span>' : '<span class="spinner" aria-hidden="true"></span>'}<span class="grow" title="${esc([text, progress].filter(Boolean).join('\n'))}">${esc(text)}${progress ? `<small class="login-progress">${esc(progress)}</small>` : ''}</span>${linkBtn}${copyLink}<button class="btn sm ghost" data-act="loginCancel" aria-label="Cancel the ${esc(who)} login" title="Cancel the login">✕</button>` });
    } else if (link) { const text = link.instructions || 'OMP needs you to open this link to continue.'; alerts.push({ key: 'link:' + link.id, say: text, cls: 'extra-link', body: `<span class="grow" title="${esc(text)}">${esc(text)}</span>${linkBtn}${copyLink}<button class="btn sm ghost" data-act="dismissUrl" data-id="${esc(link.id)}" aria-label="Dismiss link">✕</button>` }); }
    // A turn failed because its provider is not signed in (or its sign-in expired): one tap starts that provider's login.
    if (s?._loginNeeded && !login) { const n = s._loginNeeded; alerts.push({ key: 'loginNeeded:' + n.provider, say: `${n.name} needs you to sign in`, cls: 'extra-link', body: `<span aria-hidden="true">⚠</span><span class="grow" title="${esc(n.name)} is not signed in, or its sign-in expired.">${esc(n.name)} is not signed in, or its sign-in expired.</span><button class="btn sm primary" data-act="loginTo" data-provider="${esc(n.provider)}">Log in to ${esc(n.name)}</button>` }); }
    // /loop: what it repeats and its budget; Stop pauses it (the next prompt resumes it), this turns it off.
    if (s?._loop) alerts.push({ key: 'loop', say: 'Loop: ' + s._loop.description, cls: 'extra-loop', body: `<span aria-hidden="true">↻</span><span class="grow">${esc(s._loop.description)}${s._loop.prompt ? ` · <span class="loop-prompt" title="${esc(s._loop.prompt)}">${esc(s._loop.prompt)}</span>` : ''}${s._loop.state === 'paused' ? ' · send a prompt to resume' : ''}</span><button class="btn sm ghost" data-act="loopOff" title="Turn loop mode off (/loop off)">Stop loop</button>` });
    if (alerts.length) {
      const [first, ...rest] = alerts, folded = mobile && !S.alertsOpen;
      const more = mobile && rest.length ? `<button class="alerts-more" data-act="toggleAlerts" aria-expanded="${!folded}" aria-controls="alertMore" aria-label="${folded ? 'Show' : 'Hide'} ${rest.length} more alert${rest.length === 1 ? '' : 's'}">+${rest.length} ${folded ? '▾' : '▴'}</button>` : '';
      parts.push(`<div class="${first.cls} alert-head">${first.body}${more}</div>`);
      if (rest.length) parts.push(`<div class="alert-more" id="alertMore"${folded ? ' hidden' : ''}>${rest.map(a => `<div class="${a.cls}">${a.body}</div>`).join('')}</div>`);
    }
    // Other active sessions in the same folder (no worktree) edited the same files: one may overwrite the other. One line for
    // all of them, on every screen; it opens to each session with its files, a link and ✕, which hides that one until its
    // files change (S.overlapDismissed: session id → the file list it was dismissed at).
    const overlaps = (s?._overlaps || []).filter(o => S.overlapDismissed?.get(o.id) !== ovSig(o));
    if (overlaps.length) {
      const open = !!S.overlapOpen?.has(s.id), one = overlaps.length === 1, names = [...new Set(overlaps.flatMap(o => o.files))], n = Math.max(names.length, ...overlaps.map(o => o.count));
      parts.push(`<div class="extra-overlap${open ? ' open' : ''}"><button type="button" class="ov-toggle" data-act="toggleOverlap" data-id="${esc(s.id)}" aria-expanded="${open}"><span class="ov-mark" aria-hidden="true">⚠</span><span class="grow">${n === 1 && names.length ? esc(base(names[0])) : plural(n, '1 file', 'files')} also edited in ${one ? `“${esc(overlaps[0].title)}”` : overlaps.length + ' other sessions'}</span><span aria-hidden="true">${open ? '▴' : '▾'}</span></button>${open ? `<div class="ov-list"><p>${one ? 'It works in this folder without its own worktree' : 'They work in this folder without their own worktrees'}, so one session can overwrite the other.</p>${overlaps.map(o => `<div class="ov-row"><span class="grow"><a href="#/s/${esc(o.id)}">${esc(o.title)}</a><span class="ov-files">${o.files.map(f => openLink(f, '', esc(shortPath(f)))).join(', ')}${o.count > o.files.length ? ` and ${o.count - o.files.length} more` : ''}</span></span><button type="button" class="ov-close" data-act="dismissOverlap" data-id="${esc(o.id)}" aria-label="Dismiss this overlap warning until its files change" title="Dismiss until the files change">✕</button></div>`).join('')}</div>` : ''}</div>`);
    }
    const fresh = [...alerts, ...overlaps.map(o => ({ key: 'ov:' + o.id, say: `Also edited by ${o.title}: ${plural(Math.max(o.count, o.files.length), '1 file', 'files')}` }))].filter(a => !alertSaid.has(s.id + '\0' + a.key));
    for (const a of fresh) alertSaid.add(s.id + '\0' + a.key);
    const live = $('#alertLive');
    if (live && fresh.length) live.textContent = fresh.map(a => a.say).join('. ');
    // The call controls must remain reachable even on a phone with all plugin widgets folded.
    if (s?._live) parts.push(voiceBar(s));
    // Phones: plugins take one sideways-scrolling row of pills (status) and folded cards (widgets); the full text is in the
    // Plugins sheet. Plugins hidden there ("Show in strip" off) leave the row and the cards, not the sheet. Widgets and
    // status lines share one box that scrolls in itself (.extra-plugins), so they never squeeze the alerts.
    const plugins = pluginsOf(s), changed = [];
    if (mobile) {
      const shown = plugins.filter(p => !S.hiddenPlugins.has(p.key)), cards = [];
      for (const p of shown) if (p.widget) cards.push(p.key === 'collab-qr' ? `<pre class="extra-widget" title="collab-qr">${esc(p.widget)}</pre>`
        : `<details class="extra-wdg" data-key="wdg:${esc(p.key)}"><summary><b>${esc(p.key)}</b><span class="wdg-first">${barText(p.widget.split('\n').find(l => l.trim()) || '')}</span></summary><pre>${esc(p.widget)}</pre></details>`);
      if (cards.length) parts.push(`<div class="extra-plugins">${cards.join('')}</div>`);
      const pills = shown.filter(p => p.status);
      for (const p of pills) { const k = s.id + '\0' + p.key, was = pillPrev.get(k); if (was !== undefined && was !== p.status) changed.push(p.key); pillPrev.set(k, p.status); }
      // One plugin: its pill opens the sheet. More, or every pill hidden: a Plugins (N) pill too, the way back to hidden ones.
      const all = plugins.length > 1 || (plugins.length && !pills.length) ? `<button type="button" class="ext-pill ext-all" data-act="plugins" aria-haspopup="dialog" aria-label="All plugins (${plugins.length})">Plugins (${plugins.length})</button>` : '';
      if (pills.length || all) parts.push(`<div class="extra-strip" data-key="strip" role="group" aria-label="Plugin status">${pills.map(p => `<button type="button" class="ext-pill" data-plugin-open="${esc(p.key)}" aria-haspopup="dialog" aria-label="${esc(p.key)}: ${esc(p.status)}" title="${esc(p.status)}"><b>${esc(p.key)}</b><span class="ext-val">${barText(p.status)}</span></button>`).join('')}${all}</div>`);
    } else {
      const out = Object.entries(s?._widgets || {}).filter(([key]) => key !== 'live' || !s._live).map(([key, lines]) => `<pre class="extra-widget" title="${esc(key)}">${esc(plain(lines.join('\n')))}</pre>`);
      const status = Object.entries(s?._status || {});
      if (status.length) out.push(`<div class="extra-status">${status.map(([k, v]) => `<span title="${esc(k)}">${esc(plain(v))}</span>`).join('')}</div>`);
      if (out.length) parts.push(`<div class="extra-plugins">${out.join('')}</div>`);
    }
    el.hidden = !parts.length;
    const html = parts.join(''), resized = el._html !== html;
    setIfChanged(el, html);
    // Keep focused controls mounted as the levels change. The square-root boost matches OMP's voiceEnergy.
    if (s?._live) for (const meter of el.querySelectorAll('meter[data-level]')) meter.value = Math.min(1, Math.sqrt(5 * s._live[meter.dataset.level]));
    // The draft's height cap leaves room for what sits on the composer: re-fit it (and the stack's budget) when that changes.
    if (resized && mobile) { const input = $('#input'); if (input) autosize(input); }
    // A changed status flashes its pill once (a still highlight with reduced motion).
    for (const k of changed) {
      const pill = el.querySelector(`[data-plugin-open="${CSS.escape(k)}"]`), cls = reduceMotion() ? 'flash-still' : 'flash';
      if (!pill) continue;
      pill.classList.add(cls);
      setTimeout(() => pill.classList.remove(cls), 1600);
    }
    const sheet = $('#modal');
    if (sheet?._plugins && sheet._plugins === s?.id) { const body = sheet.querySelector('.modal-body'); if (body) setIfChanged(body, pluginSheet(s)); }
  }
  // Plugin output by extension key: status text (ANSI and empty values dropped) and widget lines, for the strip and the sheet.
  function pluginsOf(s) {
    const status = new Map(Object.entries(s?._status || {}).map(([k, v]) => [k, plain(v).trim()]).filter(([, v]) => v));
    const widgets = new Map(Object.entries(s?._widgets || {}).filter(([key]) => key !== 'live' || !s._live).map(([k, lines]) => [k, plain([].concat(lines).join('\n'))]).filter(([, v]) => v.trim()));
    return [...new Set([...status.keys(), ...widgets.keys()])].map(key => ({ key, status: status.get(key) || '', widget: widgets.get(key) || '' }));
  }
  const pillPrev = new Map(); // session id + NUL + key → status text last shown, to flash pills whose text changed
  // Block-character bars (█▮▯░▒▓■□▰▱…) in a monospace run, so every cell has the same width and a glyph from one font.
  const barText = t => esc(t).replace(/[\u2580-\u259f\u25a0\u25a1\u25aa-\u25af\u25b0\u25b1\u2b1b\u2b1c]+/g, m => `<span class="ext-bar">${m}</span>`);
  const pluginSheet = s => {
    const list = pluginsOf(s);
    if (!list.length) return '<p class="muted">No plugin output in this session right now.</p>';
    return `<div class="plugin-list">${list.map(p => `<section class="plugin-card" data-plugin-card="${esc(p.key)}" aria-label="${esc(p.key)}"><div class="plugin-head"><strong>${esc(p.key)}</strong><label class="plugin-pin"><input type="checkbox" data-plugin-pin="${esc(p.key)}" ${S.hiddenPlugins.has(p.key) ? '' : 'checked'}> Show in strip</label></div>${p.status ? `<p class="plugin-status">${barText(p.status)}</p>` : ''}${p.widget ? `<pre class="plugin-widget${p.key === 'collab-qr' ? ' qr' : ''}">${esc(p.widget)}</pre>` : ''}</section>`).join('')}</div>`;
  };
  // The Plugins sheet: every plugin's full status and widgets, with its strip switch. Live while open (renderExtras).
  function openPlugins(key, trigger) {
    const s = S.store?.sessions.find(x => x.id === current().id);
    if (!s) return;
    const before = $('#modal');
    modal('Plugins', pluginSheet(s));
    const m = $('#modal');
    if (!m || m === before) return;
    m._plugins = s.id; m.classList.add('plugins-sheet');
    // A poll may rebuild the strip while the sheet is open: focus goes back to the same pill, found again by its key.
    if (trigger) Object.defineProperty(m, '_returnFocus', { configurable: true, get: () => trigger.isConnected ? trigger : $(`#extras [data-plugin-open="${CSS.escape(trigger.dataset.pluginOpen || '')}"]`) || $('#extras [data-act="plugins"]') || trigger });
    const card = key && m.querySelector(`[data-plugin-card="${CSS.escape(key)}"]`);
    if (card) { card.scrollIntoView({ block: 'nearest' }); card.querySelector('input')?.focus({ preventScroll: true }); }
  }
  // Toast notifications that arrived since this session was last on screen; the first look only records where we are.
  // Warnings read as warnings (amber), only errors as errors; Codex's config diagnostics offer their details.
  function showNotices(s) {
    const list = s._notices || [], seen = S.noticeSeen.get(s.id);
    S.noticeSeen.set(s.id, list.length ? list[list.length - 1].id : '');
    if (seen === undefined) return;
    const from = list.findIndex(n => n.id === seen) + 1;
    const details = { 'codex-config': openCodexDiag, 'omp-config': openOmpWarnings };
    for (const n of list.slice(from)) toast(n.text, n.level === 'error' ? 'err' : n.level === 'warning' ? 'warn' : '', details[n.kind] ? { label: 'Details', run: () => details[n.kind](s.id) } : undefined);
  }
  // The header's "OMP config: N warnings": what OMP reports wrong with its own configuration (its terminal UI's header).
  const ompWarnPill = s => s._configWarnings?.length ? `<button type="button" class="btn-reset pill warn" data-act="ompWarnings" aria-haspopup="dialog" title="Problems in your OMP configuration">OMP config: ${plural(s._configWarnings.length, '1 warning', 'warnings')}</button>` : '';
  function openOmpWarnings(id) {
    const list = S.store?.sessions.find(x => x.id === id)?._configWarnings;
    if (!list?.length) { toast('OMP reports no config problems for this session.'); return; }
    modal(`OMP config: ${plural(list.length, '1 warning', 'warnings')}`, `<div class="cdiag"><p>OMP keeps running: these come from your own OMP configuration, not from this session.</p>${list.map(w => `<section class="cdiag-group"><p>${esc(w)}</p></section>`).join('')}<p class="muted">Fix them in Settings or in OMP's config files; sessions started afterwards use the change.</p></div>`);
  }
  // Card texts an older companion wrote for each Codex config diagnostic (before they were grouped and kept out of the chat).
  const LEGACY_CODEX_DIAG = /^(?:Codex: Ignoring malformed agent role definition|MCP server \S+ did not start)/;
  // The header's "Codex config: N warnings": Codex's startup diagnostics for this session (codex-runner.mjs), on demand.
  const codexDiagPill = s => {
    const d = s._codexDiag;
    if (!d?.count) return '';
    return `<button type="button" class="btn-reset pill warn" data-act="codexDiag" aria-haspopup="dialog" title="${esc(d.summary || 'Problems in your Codex config')}">Codex config: ${d.count === 1 ? '1 warning' : d.count + ' warnings'}</button>`;
  };
  function codexDiagHtml(d) {
    const fileRow = (label, p, file) => p ? `<div class="cdiag-file"><span class="muted">${label}</span><code title="${esc(p)}">${esc(p)}</code><span class="cdiag-acts"><button type="button" class="btn sm ghost" data-copy-text="${esc(p)}" aria-label="Copy ${esc(p)}">Copy</button>${file ? `<button type="button" class="btn sm ghost" data-open-file="${esc(p)}" aria-label="Open ${esc(p)}">Open</button>` : ''}</span></div>` : '';
    const group = g => `<section class="cdiag-group"><h3>${esc(g.title)}</h3>${g.detail ? `<p class="muted">${esc(g.detail)}</p>` : ''}`
      + (g.names?.length ? `<p class="cdiag-names">${g.names.map(n => `<code>${esc(n)}</code>`).join(' ')}</p>` : '')
      + (g.kind === 'roles' ? fileRow('Agents folder', g.path, false) : '')
      + (g.kind === 'mcp' ? `<div class="cdiag-acts"><button type="button" class="btn sm" data-act="codexDiagMcp">Manage Codex MCP servers</button><button type="button" class="btn sm ghost" data-act="codexDiagRemove" data-name="${esc(g.name)}">Remove ${esc(g.name)}</button></div>` : '')
      + '</section>';
    return `<div class="cdiag"><p>Codex started without these and keeps running: they come from your own Codex setup, not from this session.</p>${fileRow('Config file', d.config, true)}${(d.groups || []).map(group).join('')}<p class="muted">Changes apply to Codex sessions started after them.</p></div>`;
  }
  function openCodexDiag(id) {
    const s = S.store?.sessions.find(x => x.id === id);
    if (!s?._codexDiag?.count) { toast('Codex reported no config problems for this session.'); return; }
    modal(`Codex config: ${s._codexDiag.count === 1 ? '1 warning' : s._codexDiag.count + ' warnings'}`, codexDiagHtml(s._codexDiag));
  }
  async function removeCodexMcpFromDiag(name) {
    if (!confirm(`Remove the MCP server ${name} from Codex CLI? Every Codex session, in the panel or a terminal, stops loading it.`)) return;
    try { S.codexMcp = await api('/codex/mcp', { action: 'remove', name }, { timeout: 100000 }); closeModal(); toast(`Removed MCP server ${name}. Codex sessions started from now on no longer load it.`); }
    catch (e) { toast(e.message, 'err'); }
  }

  // ---------- /btw side questions ----------
  // OMP answers them from the session's context in a separate turn; nothing is added to the conversation.
  // Per session: open, topic (record id; '' = a new question), history list shown, busy while asking.
  S.btw = new Map();
  const btwState = id => S.btw.get(id) || S.btw.set(id, { open: false, topic: '', history: false, busy: false, loading: false }).get(id);
  const btwLatest = r => r.followUps?.at(-1) || r;
  function renderBtw(s) {
    const el = $('#btw');
    if (!el) return;
    const st = s ? S.btw.get(s.id) : null;
    el.hidden = !st?.open;
    if (el.hidden) return;
    const recs = s._btw || [], rec = st.topic ? recs.find(r => r.id === st.topic) : null, running = !!rec && btwLatest(rec).status === 'running';
    setIfChanged($('#btwHead'), `<b>Side question</b><span class="muted grow">Answered from this session’s context; not added to the conversation.</span><button class="btn sm ghost${st.history ? ' on' : ''}" data-act="btwHistory" aria-pressed="${st.history}">History</button>${rec || st.history ? '<button class="btn sm ghost" data-act="btwNew">New question</button>' : ''}<button class="btn sm ghost" data-act="btwClose" aria-label="Close side questions">✕</button>`);
    const turn = t => `<div class="btw-turn"><div class="btw-q">${esc(t.question)}</div><div class="btw-a md">${t.answer ? md(t.answer) : t.status === 'running' ? '<span class="spinner"></span> Thinking…' : ''}${t.status === 'error' ? `<div class="err">${esc(t.error || 'The side question failed.')}</div>` : t.status === 'cancelled' || t.status === 'interrupted' ? `<div class="muted">${t.status === 'cancelled' ? 'Cancelled' : 'Interrupted'}</div>` : ''}</div></div>`;
    setIfChanged($('#btwBody'), st.history ? (st.loading ? '<div class="working"><span class="spinner"></span> Loading…</div>' : recs.length ? `<div class="btw-list">${recs.map(r => `<button class="btw-topic" data-btwtopic="${esc(r.id)}"><span>${esc(r.question)}</span><small class="muted">${r.followUps.length ? `${r.followUps.length + 1} questions · ` : ''}${esc(agoText(new Date(r.createdAt).toISOString()))}</small></button>`).join('')}</div>` : '<div class="muted">No side questions in this session yet.</div>')
      : rec ? [rec, ...rec.followUps].map(turn).join('') : '');
    setIfChanged($('#btwForm'), st.history ? '' : `<form class="btw-form" data-btwform><input name="q" autocomplete="off" maxlength="20000" aria-label="${rec ? 'Follow-up question' : 'Side question'}" placeholder="${rec ? 'Ask a follow-up…' : 'Ask about this session without interrupting it…'}" ${running || st.busy ? 'disabled' : ''}>${running ? '<button class="btn sm ghost" type="button" data-act="btwCancel">Cancel</button>' : `<button class="btn sm primary" type="submit" ${st.busy ? 'disabled' : ''}>Ask</button>`}</form>`);
    const body = $('#btwBody');
    if (running && body) body.scrollTop = body.scrollHeight;
  }
  async function askBtw(id, question, recordId) {
    const st = btwState(id);
    Object.assign(st, { open: true, history: false, busy: true }); update();
    try {
      const r = await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'btw', question, ...(recordId ? { recordId } : {}) }, { timeout: 70000 });
      if (r.record?.id) st.topic = r.record.id;
      await refresh(); return true;
    } catch (e) { toast(e.message, 'err'); return false; }
    finally { st.busy = false; update(); }
  }
  async function btwHistory(id) {
    const st = btwState(id);
    st.history = !st.history;
    if (st.history) { st.loading = true; update(); try { await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'btw_history' }, { timeout: 60000 }); await refresh(); } catch (e) { toast(e.message, 'err'); } st.loading = false; }
    update();
  }
  // ---------- subagents: stop / steer one from the Activity panel ----------
  async function stopSubagent(id, claude) {
    if (!confirm(claude ? `Stop subagent ${id}? Only this subagent stops; the main turn keeps going and gets told it was stopped. If Claude Code refuses, the whole turn is stopped instead. What it did so far stays in its transcript.` : `Stop subagent ${id}? What it did so far stays in its transcript.`)) return;
    try { const r = await sessionApi({ type: 'subagent_cancel', id }); toast(!r.cancelled ? 'That subagent had already finished' : r.scope === 'turn' ? 'Claude Code could not stop just the subagent, so the whole turn was stopped' : 'Subagent stopped'); }
    catch (e) { toast(e.message, 'err'); }
    loadBg(bgFile(), true);
  }
  const openSubSteer = id => modal('Steer subagent', `<form data-substeer-form="${esc(id)}"><p class="muted">Sent to subagent <code>${esc(id)}</code> at its next step. The parent session keeps running.</p><textarea name="message" rows="3" maxlength="20000" required placeholder="What should it do differently?"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Steer</button></div></form>`);
  // ---------- open files in the editor (on the companion's computer) ----------
  function openFile(path, line) {
    const c = current(), sid = c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : '';
    // Relative paths in tool calls are relative to the session's folder.
    const cwd = sid ? S.store?.sessions.find(x => x.id === sid)?.cwd : c.kind === 'native' ? S.native.find(x => x.file === c.file)?.cwd : c.kind === 'sub' ? S.subs.get(c.file)?.data?.cwd : c.kind === 'changes' ? S.native.find(x => x.file === c.parent.slice(2))?.cwd : '';
    api('/open-file', { path, ...(line ? { line } : {}), ...(cwd ? { cwd } : {}) }).then(r => toast(r.editor === 'reveal' ? `Showing ${baseName(r.path)} in its folder` : `Opened ${baseName(r.path)}${line ? ':' + line : ''}`), e => toast(e.message, 'err'));
  }
  // Composer "Merge into <base>": like "Commit related changes", it sends OMP a prompt (or queues it as a follow-up while
  // OMP is working) asking it to commit the worktree's changes on the omp-web/ branch and merge that into the branch
  // checked out in the project folder, leaving it ready to push without pushing it. The base is that folder's branch as
  // the store has it (the companion reads it again every 15 s), not a worktree_status run (7 git processes) per session;
  // a detached HEAD or a folder outside git names none. The companion skips hidden workspaces' folders, so their sessions
  // still ask git once per page.
  S.wtBase = new Map();
  const pushBase = s => {
    const p = projectOf(s);
    if (p?.hidden) { if (!S.wtBase.has(s.id)) { S.wtBase.set(s.id, ''); api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'worktree_status' }).then(st => { S.wtBase.set(s.id, st.base || ''); update(); }, () => {}); } return S.wtBase.get(s.id); }
    const b = p?.branch || ''; return b === 'detached' || b === 'workspace' ? '' : b;
  };
  function mergeButton(s) {
    // A folder copy has no branch in the project folder to merge into, and asks git nothing here: its changes are applied
    // from Finish copy, which this opens.
    if (isCopyS(s)) return s.copying || s.copyFailed ? '' : `<button class="btn sm ghost" data-act="applyCopy" type="button" title="${esc('Review the changes in this folder copy and apply them to ' + (s.copyOf || 'the project folder'))}">Apply to folder</button>`;
    if (!s.isolated || !s.branch?.startsWith('omp-web/')) return '';
    const base = pushBase(s) || 'main';
    return `<button class="btn sm ghost" data-act="mergeMain" type="button" title="Ask OMP to commit this worktree's changes on ${esc(s.branch)} and merge it into ${esc(base)} (the branch checked out in the project folder), resolving any conflicts, leaving ${esc(base)} ready to push without pushing it${s.status === 'running' || s.status === 'queued' ? ' (queued until it finishes)' : ''}" ${S.sending.has('session:' + s.id) ? 'disabled' : ''}>Merge into ${esc(base)}</button>`;
  }
  // ---------- finish an isolated session's worktree ----------
  function wtBody(s, st) {
    const off = (ok, why) => ok ? '' : ` disabled title="${esc(why)}"`, base = esc(st.base || 'its branch'), n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    return `<div class="wt-finish" data-wtsession="${esc(s.id)}">
      <dl class="wt-facts"><dt>Branch</dt><dd><code>${esc(st.branch)}</code>${st.upstream ? ` → <code>${esc(st.upstream)}</code>` : ''}</dd>
        <dt>Merges into</dt><dd>${st.base ? `<code>${esc(st.base)}</code>, checked out in ${esc(st.root)}` : st.rootDirty == null ? 'unknown' : `<span class="err">${esc(st.root)} is not on a branch</span>`}</dd>
        <dt>Commits</dt><dd>${st.ahead == null ? 'unknown' : `${st.ahead} ahead, ${st.behind} behind`}</dd>
        <dt>Worktree</dt><dd>${!st.exists ? 'folder already removed' : st.dirty == null ? 'unreadable' : st.dirty ? `${n(st.dirty, 'uncommitted change', 'uncommitted changes')}, not part of the branch yet` : 'clean'}</dd></dl>
      ${st.problem ? `<p class="err">${esc(st.problem)} Deleting still removes the folder.</p>` : ''}
      ${st.commits.length ? `<ul class="wt-commits">${st.commits.map(c => { const i = c.indexOf(' '); return `<li><code>${esc(c.slice(0, i))}</code> ${esc(c.slice(i + 1))}</li>`; }).join('')}</ul>` : ''}
      ${st.rootDirty ? `<p class="muted">${esc(st.root)} has ${n(st.rootDirty, 'uncommitted change', 'uncommitted changes')}; commit or stash them before merging.</p>` : ''}
      <div class="wt-acts">
        ${st.dirty ? '<button class="btn sm" data-wtact="commit">Commit worktree changes…</button>' : ''}
        <button class="btn sm primary" data-wtact="merge"${off(st.base && st.ahead && !st.rootDirty, 'Needs commits on the branch and a clean project folder')}>Merge into ${base}</button>
        <button class="btn sm" data-wtact="squash"${off(st.base && st.ahead && !st.rootDirty, 'Needs commits on the branch and a clean project folder')}>Squash-merge into ${base}</button>
        <button class="btn sm" data-wtact="rebase"${off(st.base && st.exists && st.dirty === 0, 'Needs a clean worktree')}>Rebase onto ${base}</button>
        <button class="btn sm" data-wtact="push"${off(st.remote, 'This repository has no remote')}>Push to ${esc(st.remote || 'remote')}</button>
        <button class="btn sm danger" data-wtact="delete">Delete worktree and branch</button>
      </div></div>`;
  }
  // ---------- finish a folder copy: apply its changes to the project folder, refresh it, delete it ----------
  // A folder copy (isolation 'copy') has no branch in the project folder: worktree_status lists the files that differ
  // from what was copied, each create/modify/delete, and a conflict when the folder changed that file too since. The
  // dialog keeps the reader's choices on its box (_sel): unticked files, and conflicts set to write the copy's version.
  const COPY_LIST = 500;
  const copyCounts = st => { const c = st.counts || {}, mod = c.modify || 0; return [mod + ' changed', (c.create || 0) + ' new', (c.delete || 0) + ' deleted', c.conflict ? `${c.conflict} ${c.conflict === 1 ? 'conflict' : 'conflicts'}` : ''].filter(Boolean).join(', '); };
  const copyOps = { create: ['new', '+'], modify: ['changed', '~'], delete: ['deleted', '−'] };
  function copyBody(s, st, sel = { off: new Set(), write: new Set() }) {
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`, ch = st.changed || [], shown = ch.slice(0, COPY_LIST);
    const picked = ch.filter(c => !sel.off.has(c.path)), held = picked.filter(c => c.conflict && !sel.write.has(c.path)).length, go = picked.length - held;
    const busy = s.status === 'running' || s.status === 'queued', off = (ok, why) => ok ? '' : ` disabled title="${esc(why)}"`;
    const row = (c, i) => { const [word, mark] = copyOps[c.op] || [c.op, '·'], id = 'copyf' + i; return `<li class="copy-file${c.conflict ? ' conflict' : ''}">
        <label class="copy-pick" for="${id}"><input type="checkbox" id="${id}" data-copypath="${esc(c.path)}"${sel.off.has(c.path) ? '' : ' checked'}>
          <span class="copy-op op-${esc(c.op)}" aria-hidden="true">${mark}</span><span class="copy-path" title="${esc(c.path)}">${esc(c.path)}</span>
          <span class="sr-only">, ${word}${c.conflict ? ', also changed in the folder' : ''}</span></label>
        ${c.conflict ? `<select class="copy-way" data-copyway="${esc(c.path)}" aria-label="${esc('Conflict in ' + c.path)}"><option value="keep"${sel.write.has(c.path) ? '' : ' selected'}>Keep the folder’s</option><option value="write"${sel.write.has(c.path) ? ' selected' : ''}>Write the copy’s</option></select>` : `<span class="copy-word">${word}</span>`}</li>`; };
    return `<div class="copy-finish" data-wtsession="${esc(s.id)}" data-copy="1">
      <div class="copy-scroll">
        <dl class="wt-facts"><dt>Copy</dt><dd><code>${esc(st.cwd)}</code></dd><dt>Applies to</dt><dd><code>${esc(st.root)}</code></dd>
          <dt>Changes</dt><dd>${st.problem ? 'unknown' : ch.length ? esc(copyCounts(st)) : 'none: the copy matches the folder'}</dd>
          ${st.rootChanged ? `<dt>Folder</dt><dd>${n(st.rootChanged, 'file', 'files')} changed there since the copy; Refresh brings them in</dd>` : ''}</dl>
        ${st.problem ? `<p class="err">${esc(st.problem)}</p>` : ''}
        ${ch.length ? `<p class="muted copy-help">Ticked files are written to the folder; a deleted one is removed from it. A conflict is a file the folder changed too: choose which version it keeps. The folder’s files are backed up first, so the apply can be undone.</p>
        <ul class="copy-files" role="list" aria-label="Files to apply">${shown.map(row).join('')}</ul>
        ${ch.length > shown.length ? `<p class="muted">…and ${n(ch.length - shown.length, 'more file', 'more files')}, applied with the rest.</p>` : ''}` : ''}
      </div>
      <div class="copy-bar wt-acts">
        <span class="copy-sum" aria-live="polite">${ch.length ? `${n(go, 'file', 'files')} to apply${held ? `, ${n(held, 'conflict', 'conflicts')} kept as in the folder` : ''}` : ''}</span>
        <button class="btn sm primary" data-wtact="apply"${off(go && !busy && !st.problem, busy ? 'Wait for the session to finish' : 'Nothing ticked to apply')}>Apply ${go || ''}</button>
        <button class="btn sm" data-wtact="apply-delete"${off(!busy && !st.problem, busy ? 'Wait for the session to finish' : st.problem || '')}>${go ? 'Apply and delete copy' : 'Delete copy'}</button>
        <button class="btn sm" data-wtact="refresh"${off(!busy && !st.problem, busy ? 'Wait for the session to finish' : st.problem || '')} title="Bring the folder’s newer files into the copy; files you changed in the copy stay as they are">Refresh from folder</button>
        ${st.undo ? `<button class="btn sm" data-wtact="undo-apply"${off(!busy, 'Wait for the session to finish')}>Undo last apply</button>` : ''}
        <button class="btn sm ghost" data-wtact="reveal"${off(st.exists, 'The copy no longer exists')}>Open copy folder</button>
        <button class="btn sm danger" data-wtact="delete">Delete copy</button>
        <button class="btn sm ghost" data-modal-close>Cancel</button>
      </div></div>`;
  }
  // What deleting a folder copy loses: its changes not applied to the folder yet.
  const copyDeleteText = st => {
    const ch = st.changed || [], list = ch.slice(0, 8).map(c => '  ' + (copyOps[c.op]?.[1] || '·') + ' ' + c.path + (c.conflict ? ' (also changed in the folder)' : '')).join('\n');
    return `Delete the folder copy ${st.cwd || ''}?${ch.length ? `\n\n${copyCounts(st)} in the copy are not in ${st.root || 'the folder'} and will be lost:\n${list}${ch.length > 8 ? `\n  …and ${ch.length - 8} more` : ''}\n\nApply them first to keep them.` : ''}${st.problem ? `\n\n${st.problem}` : ''}\n\nThe project folder is not touched. The session leaves the panel; its transcript stays in history.`;
  };
  function renderCopyBody(box, s, st, sel) {
    const body = box.closest('.modal-body'); if (!body) return;
    const focus = document.activeElement, key = focus?.dataset?.copypath ?? focus?.dataset?.copyway, act = focus?.dataset?.wtact;
    body.innerHTML = copyBody(s, st, sel);
    const nb = body.querySelector('[data-wtsession]'); nb._st = st; nb._sel = sel;
    const back = key != null ? [...body.querySelectorAll(focus.dataset.copypath != null ? '[data-copypath]' : '[data-copyway]')].find(x => (x.dataset.copypath ?? x.dataset.copyway) === key) : act ? body.querySelector(`[data-wtact="${act}"]:not([disabled])`) : null;
    (back || body.querySelector('[data-copypath], button:not([disabled])'))?.focus();
  }
  // Ticks, conflict choices and the keys of the copy dialog: Enter applies, ↑/↓ move between files, Space ticks (the
  // checkbox's own), Esc closes (the global handler).
  function wireCopyDialog(el) {
    el.addEventListener('change', e => {
      const box = e.target.closest('[data-copy]'); if (!box) return;
      const s = S.store?.sessions.find(x => x.id === box.dataset.wtsession), sel = box._sel;
      if (e.target.dataset.copypath != null) { if (e.target.checked) sel.off.delete(e.target.dataset.copypath); else sel.off.add(e.target.dataset.copypath); }
      else if (e.target.dataset.copyway != null) { if (e.target.value === 'write') sel.write.add(e.target.dataset.copyway); else sel.write.delete(e.target.dataset.copyway); }
      else return;
      if (s) renderCopyBody(box, s, box._st, sel);
    });
    el.addEventListener('keydown', e => {
      const box = el.querySelector('[data-copy]'); if (!box || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const rows = [...box.querySelectorAll('[data-copypath]')], i = rows.indexOf(e.target.closest('.copy-file')?.querySelector('[data-copypath]'));
        if (i < 0 || e.target.tagName === 'SELECT') return;
        e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      } else if (e.key === 'Enter' && !e.shiftKey && !e.target.closest('button, select, a')) {
        const b = box.querySelector('[data-wtact="apply"]:not([disabled])'); if (b) { e.preventDefault(); worktreeAct(b); }
      }
    });
  }
  async function copyAct(btn, box, s, st) {
    const action = btn.dataset.wtact, sel = box._sel || { off: new Set(), write: new Set() };
    if (action === 'delete' && !confirm(copyDeleteText(st))) return;
    const ch = st.changed || [], picked = ch.filter(c => !sel.off.has(c.path));
    const go = picked.filter(c => !c.conflict || sel.write.has(c.path));
    if (action === 'apply-delete' && !confirm(go.length ? `Apply ${go.length} ${go.length === 1 ? 'file' : 'files'} to ${st.root}, then delete the copy?${ch.length > go.length ? `\n\n${ch.length - go.length} other ${ch.length - go.length === 1 ? 'change in the copy is' : 'changes in the copy are'} not applied and will be lost.` : ''}` : copyDeleteText(st))) return;
    const body = { type: 'worktree_finish', action };
    if (action === 'apply' || action === 'apply-delete') { if (picked.length < ch.length) body.paths = picked.map(c => c.path); body.overwrite = picked.filter(c => c.conflict && sel.write.has(c.path)).map(c => c.path); }
    box.querySelectorAll('button, input, select').forEach(b => { b.disabled = true; });
    const path = `/sessions/${encodeURIComponent(s.id)}/command`;
    try {
      const r = await api(path, body, { timeout: 300000 });
      if (action === 'reveal') { renderCopyBody(box, s, st, sel); return; }
      if (r.deleted) { closeModal(); toast(r.result?.applied ? `Applied ${r.result.applied} ${r.result.applied === 1 ? 'file' : 'files'} and deleted the copy` : 'Deleted the folder copy'); await refresh(); location.hash = '#/new'; return; }
      const res = r.result || {};
      if (action === 'apply' || action === 'apply-delete') {
        const msg = `Applied ${res.applied} ${res.applied === 1 ? 'file' : 'files'} to ${base(st.root)}` + (res.skipped?.length ? `; kept the folder’s ${res.skipped.length} ${res.skipped.length === 1 ? 'conflict' : 'conflicts'}` : '') + (res.failed?.length ? `; ${res.failed.length} could not be written (${res.failed[0].path}: ${res.failed[0].reason})` : '');
        toast(msg, res.failed?.length ? 'err' : '', res.applied ? { label: 'Undo', run: () => api(path, { type: 'worktree_finish', action: 'undo-apply' }, { timeout: 300000 }).then(u => { toast(`Undid the apply: ${u.result?.restored ?? 0} ${u.result?.restored === 1 ? 'file' : 'files'} put back`); const b2 = $('#modal')?.querySelector('[data-copy]'); if (b2) renderCopyBody(b2, s, u, { off: new Set(), write: new Set() }); refresh(); }, e => toast(e.message, 'err')) } : undefined);
      } else if (action === 'undo-apply') toast(`Undid the last apply: ${res.restored ?? 0} ${res.restored === 1 ? 'file' : 'files'} put back${res.failed?.length ? `, ${res.failed.length} could not be` : ''}`, res.failed?.length ? 'err' : '');
      else if (action === 'refresh') toast(`Refreshed from the folder: ${res.pulled ?? 0} pulled${res.conflicts?.length ? `, ${res.conflicts.length} kept as in the copy (changed on both sides)` : ''}`);
      renderCopyBody(box, s, r, { off: new Set(), write: new Set() });
      refresh();
    } catch (e) {
      toast(e.message, 'err');
      renderCopyBody(box, s, st, sel);
    }
  }
  async function openWorktree() {
    const s = S.store?.sessions.find(x => x.id === current().id);
    if (!s) return;
    let st;
    try { st = await sessionApi({ type: 'worktree_status' }, { timeout: 120000 }); } catch (e) { return toast(e.message, 'err'); }
    if (st.mode === 'copy') {
      const el = modal('Finish copy', copyBody(s, st)); if (!el) return;
      el.classList.add('copy-modal');
      const box = el.querySelector('[data-wtsession]'); box._st = st; box._sel = { off: new Set(), write: new Set() };
      wireCopyDialog(el); return;
    }
    modal('Finish worktree', wtBody(s, st));
    const box = $('#modal')?.querySelector('[data-wtsession]'); if (box) box._st = st;
  }
  // What deleting an isolated session's worktree loses, from its worktree_status: unmerged commits and uncommitted changes.
  // Unknown when git could not read them (st.problem), or when worktree_status failed (st has only the branch).
  const wtDeleteText = st => `Delete the worktree folder and branch ${st.branch}?${st.ahead ? `\n\n${st.ahead} ${st.ahead === 1 ? 'commit is' : 'commits are'} not in ${st.base || 'the project branch'} and will be lost unless pushed.` : ''}${st.dirty ? `\n\n${st.dirty} uncommitted ${st.dirty === 1 ? 'change' : 'changes'} will be lost.` : ''}${st.problem || st.ahead === undefined ? `\n\n${st.problem || 'Git could not read the worktree.'} Any commits not in the project branch and any uncommitted changes in it will be lost.` : ''}\n\nThe session leaves the panel; its transcript stays in OMP history.`;
  // Stops a folder copy still being made and removes its session (copy_cancel); the project folder is not touched.
  async function cancelCopy(id) {
    if (!confirm('Stop copying the folder? The partial copy and this session are removed; the project folder is not touched.')) return;
    try { await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'copy_cancel' }, { timeout: 60000 }); } catch (e) { return toast(e.message, 'err'); }
    toast('Stopped the folder copy');
    if (current().kind === 'session' && current().id === id) location.hash = '#/new';
    await refresh();
  }
  // Sidebar row menu's Delete worktree and branch (Delete folder copy): the same delete as Finish worktree › Delete,
  // confirmed with what it would lose. The transcript stays in history.
  async function deleteRowWorktree(id) {
    const path = `/sessions/${encodeURIComponent(id)}/command`;
    const sess = S.store?.sessions.find(x => x.id === id), copy = isCopyS(sess);
    const st = await api(path, { type: 'worktree_status' }, { timeout: 120000 }).catch(() => ({ branch: sess?.branch || '', cwd: sess?.cwd, root: sess?.copyOf }));
    if (!confirm(copy || st.mode === 'copy' ? copyDeleteText(st) : wtDeleteText(st))) return;
    try { await api(path, { type: 'worktree_finish', action: 'delete' }, { timeout: 150000 }); } catch (e) { return toast(e.message, 'err'); }
    toast(copy || st.mode === 'copy' ? 'Deleted the folder copy' : `Deleted the worktree and ${st.branch}`);
    if (current().kind === 'session' && current().id === id) location.hash = '#/new';
    await refresh();
  }
  // Delete conversation (the sidebar row's trash button, its ⋯ menu and right-click menu): POST /sessions/delete, the
  // iOS app's path too. The companion first says what it would remove and keep (preview), which the confirmation lists;
  // nothing is deleted until that is confirmed. A running session is stopped first; one that does not stop is refused.
  async function deleteConversation(id) {
    let plan;
    try { plan = await api('/sessions/delete', { id, preview: true }, { timeout: 120000 }); } catch (e) { return toast(e.message, 'err'); }
    const list = a => a.map(x => '  • ' + x).join('\n');
    if (!confirm(`Delete the conversation “${plan.title}”?\n\nThis removes:\n${list(plan.removes)}${plan.warnings.length ? '\n\n' + plan.warnings.join('\n') : ''}${plan.keeps.length ? '\n\n' + plan.keeps.join('\n') : ''}\n\nThis can’t be undone.`)) return;
    let r;
    try { r = await api('/sessions/delete', { id }, { timeout: 150000 }); } catch (e) { return toast(e.message, 'err'); }
    // Its draft goes with it: nothing here may save it again, nor bring it back to New session (rescueDraft).
    const view = 'session:' + id;
    S.ownDrafts.delete(view); S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view);
    clearTimeout(draftTimers.get(view)); draftTimers.delete(view); draftRetry.delete(view); draftSynced.delete(view);
    Map.prototype.delete.call(drafts, view); S.attachments = S.attachments.filter(a => a.view !== view);
    toast(r.pending ? `Deleted “${plan.title}”. Windows still holds its folder; it is removed once Windows lets go of it.` : `Deleted “${plan.title}”`);
    // Its history row (the engine's transcript, now erased) leaves at once, and the history list is read again.
    S.native = (S.native || []).filter(n => n.managedId !== id); S.nativeAt = 0;
    if (current().kind === 'session' && current().id === id) location.hash = '#/new';
    await refresh();
  }
  async function worktreeAct(btn) {
    const box = btn.closest('[data-wtsession]'), st = box._st, action = btn.dataset.wtact, s = S.store?.sessions.find(x => x.id === box.dataset.wtsession);
    if (!s || !st) return;
    if (box.dataset.copy) return copyAct(btn, box, s, st);
    if (action === 'commit') { closeModal(); openTool('commit', 'run', { dryRun: true }, s.cwd); return; }
    if (action === 'delete' && !confirm(wtDeleteText(st))) return;
    box.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try {
      const r = await api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'worktree_finish', action }, { timeout: 150000 });
      if (r.deleted) { closeModal(); toast(`Deleted the worktree and ${st.branch}`); await refresh(); location.hash = '#/new'; return; }
      toast({ merge: `Merged ${st.branch} into ${st.base}`, squash: `Squash-merged ${st.branch} into ${st.base}`, rebase: `Rebased onto ${st.base}`, push: `Pushed ${st.branch}` }[action]);
      const body = box.closest('.modal-body');
      if (body) { body.innerHTML = wtBody(s, r); body.querySelector('[data-wtsession]')._st = r; body.querySelector('button:not([disabled])')?.focus(); }
      refresh();
    } catch (e) {
      toast(e.message, 'err');
      const body = box.closest('.modal-body');
      if (body) { body.innerHTML = wtBody(s, st); body.querySelector('[data-wtsession]')._st = st; }
    }
  }

  // ---------- dialogs ----------
  function modal(title, body) {
    // Opened from a ⋯ menu: the item is hidden once the menu closes, so return focus to the menu's trigger.
    const returnFocus = document.activeElement?.closest?.('.menu')?.querySelector('[data-act="menu"]') || document.activeElement;
    // A dialog that refuses to close (a plan review submitting, an unsaved edit the user keeps) stays.
    if (!closeModal()) { if ($('#modal')?._planOwner) toast('Wait for the current dialog to finish.', 'err'); return null; }
    const el = document.createElement('div');
    el.id = 'modal'; el.className = 'modal'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', title);
    el._returnFocus = returnFocus;
    el.innerHTML = `<div class="modal-card"><div class="modal-head"><strong>${esc(title)}</strong><button class="btn sm ghost" data-modal-close aria-label="Close">✕</button></div><div class="modal-body">${body}</div></div>`;
    document.body.appendChild(el);
    (el.querySelector('.modal-body textarea, .modal-body button:not([disabled])') || el.querySelector('[data-modal-close]')).focus();
    return el;
  }
  const closeModal = () => { const el = $('#modal'); if (el?._planOwner && S.planBusy.has(el._planOwner)) return false; if (el?._beforeClose && !el._beforeClose()) return false; const focus = el?._returnFocus; el?.remove(); if (focus?.isConnected && focus.offsetParent !== null) focus.focus(); else if (el) $('#input')?.focus(); return true; };
  // ?lean=1 (here and on the other session commands whose reply is the session): the reply leaves out the transcript and
  // /btw answers, which the poll that follows brings as changes; callers read only the session's other fields, if any.
  // Replies that are not the session (branch_messages, stats, tree, ...) are the same either way.
  const sessionApi = (body, opts) => api(`/sessions/${current().id}/command?lean=1`, body, opts);
  const COMMIT_RELATED = 'Commit only the changes related to your work in this session. Leave unrelated changes in this folder uncommitted. Use a clear commit message and report the commit.';
  const MERGE_INTO_BASE = (branch, base) => `Commit this worktree’s changes on ${branch} with a clear message, then merge ${branch} into ${base} in the project folder found via \`git worktree list\`. Fetch and merge any new remote ${base} commits. Do not push. For each merge, resolve conflicts by reviewing both sides and preserving each side’s intent. Run existing checks where practical and complete each merge. Ask only if a conflict needs my decision. Report commits, merges and conflict resolutions. Confirm ${base} is ready to push and remains unpushed.`;
  // Sends a prompt to session `id`, or queues it as a follow-up while OMP is working.
  function sendOrQueue(id, message) {
    const s = S.store?.sessions.find(x => x.id === id), view = 'session:' + id;
    if (S.sending.has(view)) return;
    const queue = s?.status === 'running' || s?.status === 'queued';
    S.sending.set(view, {}); update();
    api(`/sessions/${encodeURIComponent(id)}/command?lean=1`, { type: queue ? 'follow_up' : 'prompt', message })
      .then(r => { if (queue) toast((r.queuedMessages?.length || 0) > (s.queuedMessages?.length || 0) ? 'Queued. Sends when OMP finishes' : 'OMP was already done, so this was sent now'); return refresh(); }, e => toast(e.message, 'err'))
      .finally(() => { S.sending.delete(view); update(); });
  }
  async function togglePlan(id) {
    const s = S.store?.sessions.find(x => x.id === id);
    if (!s || s._planSupported === false || s.planMode?.available === false) return toast('Plan mode requires updated OMP RPC support.', 'err');
    if (S.planBusy.has(id)) return;
    S.planBusy.add(id); update();
    try { await api(`/sessions/${id}/command?lean=1`, { type: 'plan_mode', enabled: !s.planMode?.enabled }); await refresh(); }
    catch (e) { toast(e.message, 'err'); }
    finally { S.planBusy.delete(id); update(); }
  }
  async function openPlanReview(id) {
    if (S.planBusy.has(id)) return;
    const s = S.store?.sessions.find(x => x.id === id);
    if (!s?.planMode?.available) return toast('Plan review requires updated OMP RPC support.', 'err');
    S.planBusy.add(id); update();
    try {
      let proposal = s._planReview;
      if (!proposal || S.planSubmitted.has(id + ':' + proposal.id)) proposal = (await api(`/sessions/${id}/command`, { type: 'plan_review' })).proposal;
      if (!proposal) throw new Error('No plan is ready for review yet.');
      const owner = S.store?.sessions.find(x => x.id === id);
      if (owner) owner._planReview = proposal;
      if (current().kind !== 'session' || current().id !== id) return;
      const key = id + ':' + proposal.id;
      if (S.planSubmitted.has(key)) throw new Error('This proposal has already been submitted. Wait for the next plan.');
      const returnFocus = document.activeElement;
      modal(proposal.title || 'Review native plan', `<div class="plan-review-intro"><p>Read the plan before choosing how to continue. Closing this review does not approve or implement it.</p><p class="muted plan-review-path">${esc(proposal.planFilePath || '')}</p></div><article class="md plan-review-content" tabindex="0" aria-label="Proposed plan">${md(proposal.content || '')}</article><form data-plan-approval><fieldset><legend>Execution context</legend><label class="plan-context"><input type="radio" name="action" value="preserve" required><span><strong>Keep context</strong><small>Implement with the current conversation intact.</small></span></label><label class="plan-context"><input type="radio" name="action" value="fresh"><span><strong>Fresh context</strong><small>Start implementation in a fresh context with the plan.</small></span></label><label class="plan-context"><input type="radio" name="action" value="compact"><span><strong>Compact context</strong><small>Summarize the conversation before implementation.</small></span></label><label class="plan-context"><input type="radio" name="action" value="refine"><span><strong>Request refinement</strong><small>Stay in read-only planning and revise the plan using your feedback.</small></span></label><label class="plan-context"><input type="radio" name="action" value="save"><span><strong>Save and quit</strong><small>Save the plan to a project file without implementing it, leave plan mode and start a fresh session.</small></span></label></fieldset><label class="plan-feedback">Feedback <span class="muted">(required for refinement)</span><textarea name="feedback" rows="3" maxlength="20000" placeholder="What should change or guide implementation?"${spell()}></textarea></label><label class="plan-feedback">Save to <span class="muted">(Save and quit; path in the project folder)</span><input name="savePath" maxlength="1000" placeholder="Default: TITLE_PLAN.md"></label><div class="plan-model"><span>Execution model</span><button class="model-chip" type="button" data-plan-model>OMP default ▾</button></div><p class="plan-review-error" role="alert" hidden></p><div class="question-actions"><button class="btn" type="button" data-modal-close>Review later</button><button class="btn primary" type="submit">Confirm selected action</button></div></form>`);
      if ($('#modal')?._planOwner) return; // modal() refused: another plan review is still submitting
      const dialog = $('#modal'), form = dialog.querySelector('[data-plan-approval]');
      dialog.classList.add('plan-review-modal');
      dialog._planOwner = id; dialog._returnFocus = returnFocus;
      dialog.querySelector('.modal-body').scrollTop = 0;
      dialog.querySelector('.plan-review-content').focus({ preventScroll: true });
      let executionModel = '';
      dialog.querySelector('[data-plan-model]').onclick = () => openPicker({ model: splitSel(executionModel).sel, thinking: splitSel(executionModel).thinking, allowDefault: true, apply: (sel, th) => {
        if (!dialog.isConnected) return;
        executionModel = sel ? sel + (th ? ':' + th : '') : '';
        dialog.querySelector('[data-plan-model]').textContent = (sel ? modelLabel(sel, th) : 'OMP default') + ' ▾';
        dialog.querySelector('[data-plan-model]').focus();
      } });
      form.onsubmit = async e => {
        e.preventDefault();
        if (S.planBusy.has(id) || S.planSubmitted.has(key)) return;
        const action = form.elements.action.value, feedback = form.elements.feedback.value.trim();
        const error = form.querySelector('[role="alert"]');
        if (!action || action === 'refine' && !feedback) { error.hidden = false; error.textContent = !action ? 'Choose an execution context or request refinement.' : 'Add feedback describing the refinement.'; return; }
        if (action !== 'refine' && feedback) { error.hidden = false; error.textContent = 'Feedback is for Request refinement. Clear it to approve implementation.'; return; }
        const live = S.store?.sessions.find(x => x.id === id)?._planReview;
        if (!live || live.id !== proposal.id || live.content !== proposal.content) { error.hidden = false; error.textContent = 'This proposal is no longer current. Close this review and reopen the latest plan.'; return; }
        S.planBusy.add(id); error.hidden = true;
        dialog.querySelectorAll('button,input,textarea').forEach(x => x.disabled = true); update();
        try {
          const savePath = action === 'save' ? form.elements.savePath.value.trim() : '';
          await api(`/sessions/${id}/command?lean=1`, { type: 'plan_approve', proposalId: proposal.id, action, ...(feedback ? { feedback } : {}), ...(executionModel && action !== 'refine' && action !== 'save' ? { executionModel } : {}), ...(savePath ? { savePath } : {}) });
          S.planSubmitted.add(key);
          S.planBusy.delete(id);
          if ($('#modal') === dialog) closeModal();
          await refresh();
        } catch (err) { error.hidden = false; error.textContent = err.message; }
        finally { S.planBusy.delete(id); dialog.querySelectorAll('button,input,textarea').forEach(x => x.disabled = false); update(); }
      };
    } catch (e) { toast(e.message, 'err'); }
    finally { S.planBusy.delete(id); update(); }
  }
  async function openBranch() {
    try {
      const r = await sessionApi({ type: 'branch_messages' });
      if (!r.messages.length) return toast('There are no earlier messages to branch from.');
      const label = m => { const t = m.text || 'Image attached'; return t.length > 160 ? t.slice(0, 160) + '…' : t; };
      modal('Branch from an earlier message', `<p class="muted">OMP starts a new session with everything before the message you pick. That message goes back into the composer so you can change it.</p><div class="modal-list">${r.messages.map(m => `<button data-branch="${esc(m.entryId)}" title="${esc(m.text || '')}">${esc(label(m))}</button>`).join('')}</div>`);
    } catch (e) { toast(e.message, 'err'); }
  }
  // Puts a message OMP branched back to into the composer: its text, and its images as fresh attachments (replacing the draft).
  async function restoreComposer(r) {
    const input = $('#input'), view = S.view;
    if (input) { input.value = r.text || ''; if (r.text) drafts.set(view, r.text); else drafts.delete(view); autosize(input); input.focus(); }
    S.attachments = S.attachments.filter(a => a.view !== view); saveDraft(view);
    for (const [i, img] of (r.images || []).entries()) {
      const bytes = Uint8Array.from(atob(img.data), ch => ch.charCodeAt(0));
      await attachImage(new File([bytes], `message-image-${i + 1}.${img.mimeType.split('/')[1] || 'png'}`, { type: img.mimeType }));
    }
    update(); renderAttachments();
  }
  async function doBranch(entryId) {
    const buttons = document.querySelectorAll('#modal [data-branch]');
    if ([...buttons].some(b => b.disabled)) return;
    buttons.forEach(b => { b.disabled = true; });
    try {
      const r = await sessionApi({ type: 'branch', entryId });
      closeModal();
      await refresh(); S.lastSig = '';
      await restoreComposer(r);
      toast('Branched into a new session');
    } catch (e) { toast(e.message, 'err'); buttons.forEach(b => { b.disabled = false; }); }
  }
  // Moves the session itself to another entry of its tree. The companion carries on in the background (a branch summary
  // takes a model call) and puts the message gone back to in the composer behind any draft (_editorText).
  async function treeGo(entryId, summarize) {
    const buttons = document.querySelectorAll('#modal .tree-actions button');
    if ([...buttons].some(b => b.disabled)) return;
    buttons.forEach(b => { b.disabled = true; });
    try { await sessionApi({ type: 'navigate_tree', entryId, ...(summarize ? { summarize: true } : {}) }, { timeout: 70000 }); closeModal(); await refresh(); S.lastSig = ''; }
    catch (e) { toast(e.message, 'err'); buttons.forEach(b => { b.disabled = false; }); }
  }
  // The actions of one tree entry open below it; one entry at a time.
  function treeMenu(btn) {
    const node = btn.closest('.tree-node'), open = node.nextElementSibling?.matches('.tree-actions');
    document.querySelectorAll('#modal .tree-actions').forEach(x => x.remove());
    document.querySelectorAll('#modal [data-treemenu]').forEach(x => x.setAttribute('aria-expanded', 'false'));
    if (open) return;
    btn.setAttribute('aria-expanded', 'true');
    const id = esc(btn.dataset.treemenu), user = node.classList.contains('user');
    node.insertAdjacentHTML('afterend', `<div class="tree-actions"><button type="button" class="btn sm" data-treego="${id}" title="${user ? 'Go back to before this message and put it in the composer' : 'Continue the conversation from here'}">${user ? 'Edit from here' : 'Continue here'}</button><button type="button" class="btn sm" data-treego="${id}" data-summarize title="The model summarises what you leave behind, and the summary joins the conversation">${user ? 'Edit' : 'Continue'} with a summary</button>${user ? `<button type="button" class="btn sm" data-branch="${id}" title="Start a new session from this message">New session</button>` : ''}<form data-treelabel="${id}"><input name="label" maxlength="80" value="${esc(node.querySelector('.tag')?.textContent || '')}" placeholder="Label" aria-label="Label for this entry"><button class="btn sm" type="submit">Save label</button></form></div>`);
  }
  async function treeLabel(form) {
    const b = form.querySelector('button'), list = $('#modal .tree-list'), top = list?.scrollTop || 0;
    b.disabled = true;
    try { showTree(await sessionApi({ type: 'set_label', entryId: form.dataset.treelabel, label: form.elements.label.value.trim() })); const next = $('#modal .tree-list'); if (next) next.scrollTop = top; }
    catch (e) { toast(e.message, 'err'); b.disabled = false; }
  }
  // OMP's RPC branch is the only rewind it offers: a new session file holding everything before the last prompt.
  async function editLast() {
    if (($('#input')?.value.trim() || attached().length) && !confirm('Replace the draft in the composer with your last message?')) return;
    try {
      const r = await sessionApi({ type: 'edit_last' });
      await refresh(); S.lastSig = '';
      await restoreComposer(r);
      toast('Back to before your last message: edit it and send');
    } catch (e) { toast(e.message, 'err'); }
  }
  const regenerate = () => sessionAction({ type: 'regenerate' }, { timeout: 70000 }).then(ok => { if (ok) { S.lastSig = ''; toast('Sent your last message again'); } });
  const openHandoff = () => modal('Hand off to a fresh session', `<form data-handoff><p class="muted">OMP writes a summary of this session, then continues in a fresh context that starts from that summary.</p><textarea name="instructions" rows="3" maxlength="5000" placeholder="Optional: what the handoff should focus on"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Hand off</button></div></form>`);
  async function exportHtml() {
    try {
      toast('Exporting…');
      const r = await sessionApi({ type: 'export' }, { timeout: 130000 });
      const url = URL.createObjectURL(new Blob([r.html], { type: 'text/html' }));
      const a = document.createElement('a'); a.href = url; a.download = r.name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { toast(e.message, 'err'); }
  }
  async function showStats() {
    try {
      const { stats: x } = await sessionApi({ type: 'stats' });
      const t = x.tokens || {};
      const rows = [
        ['Messages', `${x.userMessages} from you · ${x.assistantMessages} from OMP · ${x.totalMessages} total`],
        ['Tool calls', x.toolCalls],
        ['Tokens', `${fmtTokens(t.total)} total · ${fmtTokens(t.input)} in · ${fmtTokens(t.output)} out`],
        ['Cache', `${fmtTokens(t.cacheRead)} read · ${fmtTokens(t.cacheWrite)} written`],
        ...(t.reasoning ? [['Reasoning', fmtTokens(t.reasoning) + ' tokens']] : []),
        ['Cost', '$' + (x.cost || 0).toFixed(4)],
        ...(x.premiumRequests ? [['Premium requests', x.premiumRequests]] : []),
        ...(x.contextUsage?.tokens ? [['Context', `${fmtTokens(x.contextUsage.tokens)} of ${fmtTokens(x.contextUsage.contextWindow)}`]] : []),
        ...Object.entries(x.routedModels || {}).map(([m, n]) => [m, `${n} ${n === 1 ? 'turn' : 'turns'}`]),
      ];
      modal('Session stats', `<dl class="stats">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v ?? ''))}</dd>`).join('')}</dl>`);
    } catch (e) { toast(e.message, 'err'); }
  }
  // The provider picker: the ⋯ menu's "Log in to a provider…" and /login typed in an OMP session. The list (each provider's
  // logged-in state read now) opens at once; the login itself is /login's flow, shown above the composer on every device.
  async function openLogin() {
    const title = 'Log in to a provider';
    if (!modal(title, '<p class="muted" role="status"><span class="spinner" aria-hidden="true"></span> Reading OMP’s providers…</p>')) return;
    const dialog = $('#modal');
    try {
      const { providers } = await sessionApi({ type: 'login_providers' });
      if ($('#modal') !== dialog) return;
      const state = p => !p.available ? 'Not available with this OMP build' : p.authenticated ? '✓ Logged in · adds another account' : esc(p.id);
      dialog.querySelector('.modal-body').innerHTML = providers.length
        ? `<div class="modal-list login-list">${providers.map(p => `<button data-login="${esc(p.id)}"${p.available ? '' : ' disabled'}${p.authenticated ? ' class="logged-in"' : ''}><span>${esc(p.name)}</span><small>${state(p)}</small></button>`).join('')}</div><p class="muted">The sign-in link appears above the composer, on every device connected to this companion: open it here, or copy it to sign in elsewhere.${providers.some(p => p.authenticated) ? ' Several accounts of one provider? Choose which one sessions use in <button type="button" class="linkish" data-act="accounts">Choose provider accounts…</button>' : ''}</p>`
        : '<p class="muted">OMP has no providers to log in to.</p>';
      dialog.querySelector('.modal-body button:not([disabled])')?.focus();
    } catch (e) { if ($('#modal') === dialog) closeModal(); toast(e.message, 'err'); }
  }
  // Providers with several logged-in OAuth accounts; the choice applies to every session's next message.
  // The dialog opens at once; the list is normally cached by the companion, and only the first read after startup or a login waits on OMP.
  async function openAccounts() {
    modal('Provider accounts', '<p class="muted" role="status">Reading logged-in accounts…</p>');
    const dialog = $('#modal');
    if (dialog?.getAttribute('aria-label') !== 'Provider accounts') return; // another dialog is still busy
    try {
      const { providers } = await api('/accounts', undefined, { timeout: 120000 });
      if ($('#modal') !== dialog) return;
      const many = providers.filter(p => p.accounts.length > 1);
      dialog.querySelector('.modal-body').innerHTML = many.length
        ? many.map(p => `<h4>${esc(p.name)}</h4><div class="modal-list">${p.accounts.map(a => `<button data-account="${esc(a)}" data-provider="${esc(p.id)}" aria-pressed="${a === p.selected}">${esc(a)}${a === p.selected ? ' <small>✓ in use</small>' : ''}</button>`).join('')}</div>${p.selected && !p.accounts.includes(p.selected) ? `<p class="muted">${esc(p.selected)} is no longer logged in. Pick another account.</p>` : p.selected ? '' : '<p class="muted">No choice yet: OMP picks between these accounts itself.</p>'}`).join('') + '<p class="muted">Each session switches to the chosen account before its next message.</p>'
        : '<p class="muted">No provider has more than one logged-in account. Log in again with another account to choose between them.</p>';
      dialog.querySelector('.modal-body button')?.focus();
    } catch (e) { if ($('#modal') === dialog) closeModal(); toast(e.message, 'err'); }
  }
  async function chooseAccount(provider, account) {
    try { await api('/accounts', { provider, account }); closeModal(); await refresh(); toast(`Using ${account} for ${provider}`); }
    catch (e) { toast(e.message, 'err'); }
  }
  async function sessionAction(body, opts) {
    try { await sessionApi(body, opts); await refresh(); return true; }
    catch (e) { toast(e.message, 'err'); return false; }
  }

  // ---------- slash command completion ----------
  async function loadCommands(key) {
    try { const r = await api('/commands?' + key); S.cmds.set(key, { at: Date.now(), list: r.commands }); }
    catch (e) { const failedBefore = S.cmds.get(key)?.error; S.cmds.set(key, { at: Date.now(), list: [], error: e.message }); if (!failedBefore) toast('Could not load slash commands: ' + e.message, 'err'); }
    finally { S.cmdsLoading.delete(key); }
    renderSlash();
  }
  function renderSlash() {
    const el = $('#slash'), input = $('#homePrompt') || $('#input'), c = current();
    if (!el) return;
    const value = input?.value || '';
    // `/name ` + partial word: the command's subcommands (OMP's own definitions), like OMP's argument completion.
    const m = value.match(/^\/(\S*)$/), sm = !m && value.match(/^\/(\S+) (\S*)$/);
    const key = c.kind === 'session' ? 'session=' + encodeURIComponent(c.id)
      : c.kind === 'home' && S.home.listing ? 'path=' + encodeURIComponent(S.home.listing.path) + (homeEngine() !== 'omp' ? '&engine=' + homeEngine() : '') : '';
    if (!key || !(m || sm)) { S.slash = null; el.hidden = true; input?.removeAttribute('aria-activedescendant'); input?.setAttribute('aria-expanded', 'false'); return; }
    const cached = S.cmds.get(key);
    if ((!cached || Date.now() - cached.at > 30000) && !S.cmdsLoading.has(key)) {
      S.cmdsLoading.add(key); loadCommands(key);
    }
    let items;
    if (sm) {
      const name = sm[1].toLowerCase(), q = sm[2].toLowerCase();
      const cmd = (cached?.list || []).find(x => x.name.toLowerCase() === name || x.aliases.some(a => a.toLowerCase() === name));
      items = (cmd?.subcommands || []).filter(x => x.name.toLowerCase().startsWith(q))
        .map(x => ({ name: cmd.name + ' ' + x.name, hint: x.usage, description: x.description, aliases: [] }));
    } else {
      const q = m[1].toLowerCase();
      items = (cached?.list || []).filter(x => {
        const name = x.name.toLowerCase();
        return name.startsWith(q) || (name.startsWith('skill:') && name.startsWith(q, 6)) || x.aliases.some(a => a.toLowerCase().startsWith(q));
      });
    }
    // bare: no subcommand typed yet, so Enter sends the bare command instead of picking one.
    S.slash = items.length ? { items, hi: Math.min(S.slash?.hi || 0, items.length - 1), bare: !!sm && !sm[2] } : null;
    el.hidden = !S.slash && !S.cmdsLoading.has(key);
    el.innerHTML = S.slash ? items.map((x, i) => `<button type="button" id="slash-option-${i}" role="option" aria-selected="${i === S.slash.hi}" class="${i === S.slash.hi ? 'hi' : ''}" data-slash="${esc(x.name)}"><b>/${esc(x.name)}</b>${x.hint ? ` <span class="muted">${esc(x.hint)}</span>` : ''}${x.description ? `<small>${esc(x.description)}</small>` : ''}</button>`).join('') : S.cmdsLoading.has(key) ? '<div role="status">Loading commands…</div>' : '';
    if (S.slash) input.setAttribute('aria-activedescendant', 'slash-option-' + S.slash.hi);
    else input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', String(!el.hidden));
  }
  function pickSlash(name) {
    const input = $('#homePrompt') || $('#input');
    input.value = '/' + name + ' ';
    if (input.id === 'homePrompt') S.home.prompt = input.value;
    else drafts.set(S.view, input.value);
    autosize(input); renderSlash(); input.focus(); update();
  }

  // ---------- actions ----------
  // Message previews: one data URL (older saved messages) or a list.
  const safeImg = src => /^(data:image\/|blob:|https?:|\/)/i.test(String(src || ''));
  // Off-screen thread images are decoded only as they scroll near (loading="lazy"), and off the main thread (decoding).
  // refs: the stored images themselves ({id,w,h,size}, matched to the previews by index), which the lightbox opens at full
  // size. A transcript's prompt has only those: each is its own thumbnail, fetched like a tool image.
  const images = (list, refs) => {
    const previews = [].concat(list || []), stored = Array.isArray(refs) ? refs.filter(r => r?.id) : [];
    const n = previews.length || stored.length, label = i => n > 1 ? `View attached image ${i + 1} of ${n} full size` : 'View attached image full size';
    if (!previews.length) return stored.map((r, i) => `<button type="button" class="msg-image-btn" aria-label="${label(i)}"${fullAttrs(r)}><img class="msg-image" data-tool-image="${esc(r.id)}" decoding="async" alt="Attached image"></button>`).join('');
    return previews.map((src, i) => safeImg(src) ? `<button type="button" class="msg-image-btn" aria-label="${label(i)}"${fullAttrs(refs?.[i])}><img class="msg-image" src="${esc(src)}" loading="lazy" decoding="async" alt="Attached image"></button>` : '').join('');
  };
  // The stored image a preview stands for, for the lightbox (see lbItem).
  const fullAttrs = r => r?.id ? ` data-full="${esc(r.id)}"${r.w > 0 && r.h > 0 ? ` data-w="${+r.w}" data-h="${+r.h}"` : ''}${r.size > 0 ? ` data-size="${+r.size}"` : ''}` : '';
  const attached = () => S.attachments.filter(a => a.view === S.view);
  // Images as images and previews, PDFs as {data,name}; a list without one kind sends none of its keys.
  const imagePayload = list => {
    const imgs = list.filter(a => a.image), docs = list.filter(a => a.pdf);
    return { ...(imgs.length ? { images: imgs.map(a => a.image), preview: imgs.map(a => a.preview) } : {}), ...(docs.length ? { pdfs: docs.map(a => ({ data: a.pdf.data, name: a.name })) } : {}) };
  };
  // ---------- PDF attachments ----------
  // A PDF goes up whole (base64) with the message; the companion stores it and adds a line naming its path, which OMP's
  // read tool opens. Same limits and estimates as companion/pdfs.mjs: 20 MB a file, ~1,500 tokens a page.
  const PDF_MAX = 20 * 1024 * 1024;
  const isPdf = f => f?.type === 'application/pdf' || /\.pdf$/i.test(f?.name || '');
  // Anything the composer cannot send as an image, PDF or video goes up as a plain file (attachUpload) and is named by its path.
  const attachFile = f => isVideo(f) ? attachVideo(f) : isPdf(f) ? attachPdf(f) : isSendableImage(f) ? attachImage(f) : attachUpload(f);
  const attachBytes = a => a.image ? a.image.data.length + a.preview.length : a.pdf ? a.pdf.data.length : 0;
  const attachLoading = list => list.some(a => a.loading);
  const pdfName = n => String(n || '').replace(/[\\/\u0000-\u001f\u007f]+/g, '_').trim();
  const pdfPages = n => n > 0 ? `${n} ${n === 1 ? 'page' : 'pages'}` : '';
  const pdfEstimate = (pages, bytes) => pages > 0 ? pages * 1500 : Math.ceil(bytes / 16);
  // Keeps both ends of a long name, the extension included: "Quarterly report for…ance 2024.pdf".
  const midTrunc = (s, n = 36) => s.length <= n ? s : s.slice(0, Math.ceil((n - 1) * .6)) + '…' + s.slice(s.length - Math.floor((n - 1) * .4));
  const PDF_ICON = '<svg class="pdf-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V8h4.5L13 3.5zM7.5 13v4h1v-1.3h.7a1.35 1.35 0 0 0 0-2.7H7.5zm1 1h.7a.35.35 0 0 1 0 .7h-.7V14zm3-1v4h1.2a2 2 0 0 0 0-4H11.5zm1 1h.2a1 1 0 0 1 0 2h-.2v-2zm3-1v4h1v-1.5h1.3v-1h-1.3V14h1.5v-1H15.5z"/></svg>';
  const pdfMeta = p => p.upload ? `Uploading ${Math.round(100 * (p.sent || 0) / Math.max(1, p.bytes))}% of ${fmtSize(p.bytes)}` : [p.loading ? 'Reading…' : p.bytes ? fmtSize(p.bytes) : '', p.loading ? '' : pdfPages(p.pages)].filter(Boolean).join(' · ');
  // The line the companion adds for each stored PDF (pdfRef in companion/pdfs.mjs): a retry rebuilds it from the
  // message's stored details so the resend points at the same file.
  const pdfRefLine = p => `Attached PDF: ${p.name} (${p.pages > 0 ? pdfPages(p.pages) : p.bytes >= 1048576 ? (p.bytes / 1048576).toFixed(p.bytes >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round((p.bytes || 0) / 1024)) + ' KB'}) — ${p.path}`;
  // Chips for a sent or queued message's PDFs; open: each one with a stored ID opens the file in a new tab.
  const pdfChips = (list, open) => list?.length ? `<div class="pdf-chips">${list.map(p => {
    const meta = pdfMeta(p), tip = p.title ? `${p.name}\n${p.title}` : p.name;
    const inner = `${PDF_ICON}<span class="pdf-chip-text"><span class="pdf-chip-name">${esc(midTrunc(p.name))}</span>${meta ? `<span class="pdf-chip-meta">${esc(meta)}</span>` : ''}</span>`;
    return open && /^[0-9a-f]{64}$/.test(p.id || '')
      ? `<button type="button" class="pdf-chip" data-pdf-open="${esc(p.id)}" data-name="${esc(p.name)}" title="${esc(tip)}" aria-label="${esc(`Open ${p.name}${meta ? ', ' + meta : ''}`)}">${inner}</button>`
      : `<span class="pdf-chip" title="${esc(tip)}">${inner}</span>`;
  }).join('')}</div>` : '';
  // A new tab sends no Authorization header, so the token goes as a cookie only /api/attachment accepts, set right before
  // the tab opens: window.open must run in the click itself, or popup blockers stop it.
  function openPdf(id, name) {
    document.cookie = `omp_attach=${encodeURIComponent(S.token || '')}; path=/api/attachment; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`;
    if (!window.open(`/api/attachment?id=${id}&name=${encodeURIComponent(name || 'attachment.pdf')}`, '_blank')) toast('Allow pop-ups for this page to open PDFs.', 'err');
  }
  // Page count and title from the PDF's own bytes, without a PDF library: the page tree's root /Count (the largest
  // one in a /Type /Pages object) and the trailer's /Info dictionary's /Title. Scans bytes in place, never decoding the
  // whole file into a string; an unusual file (object streams, encryption) just shows no count or title.
  function pdfInfo(b) {
    const at = (i, s) => { for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; };
    const find = (s, from) => { const c = s.charCodeAt(1); for (let i = b.indexOf(c, from + 1); i > 0; i = b.indexOf(c, i + 1)) if (at(i - 1, s)) return i - 1; return -1; };
    const findLast = s => { const c = s.charCodeAt(1); for (let i = b.lastIndexOf(c); i > 0; i = b.lastIndexOf(c, i - 1)) if (at(i - 1, s)) return i - 1; return -1; };
    const text = (a, z) => { a = Math.max(0, a); z = Math.min(b.length, z); let s = ''; for (let i = a; i < z; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(z, i + 8192))); return s; };
    let pages = null, title = '';
    for (let i = find('/Pages', -1); i >= 0; i = find('/Pages', i + 1)) {
      if (/[A-Za-z0-9]/.test(String.fromCharCode(b[i + 6] || 32)) || !/\/Type\s*$/.test(text(i - 16, i))) continue;
      // The object holding this /Type /Pages: from its "obj" to its "endobj", within a few KB either way.
      const before = text(i - 4096, i), start = before.lastIndexOf('obj'), after = text(i, i + 4096), end = after.indexOf('endobj');
      const m = /\/Count\s+(\d+)/.exec((start >= 0 ? before.slice(start) : before) + (end >= 0 ? after.slice(0, end) : after));
      if (m) { const n = Number(m[1]); if (n > 0 && n < 1e6 && n > (pages || 0)) pages = n; }
    }
    if (findLast('/Encrypt') < 0) {
      const info = findLast('/Info'), ref = info >= 0 && /^\/Info\s+(\d+)\s+(\d+)\s+R/.exec(text(info, info + 40));
      if (ref) {
        const head = `${ref[1]} ${ref[2]} obj`;
        let obj = -1;
        for (let i = find(head, -1); i >= 0; i = find(head, i + 1)) if (i === 0 || !/[0-9]/.test(String.fromCharCode(b[i - 1]))) obj = i;
        const dict = obj >= 0 ? text(obj, obj + 8192) : '', t = dict.indexOf('/Title');
        if (t >= 0) title = pdfString(dict.slice(t + 6, (dict.indexOf('endobj') + 1 || dict.length + 1) - 1));
      }
    }
    return { pages, title: title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
  }
  // One PDF string (literal "(…)" or hex "<…>") at the start of s, as text: UTF-16BE or UTF-8 with a byte-order mark,
  // otherwise one character per byte.
  function pdfString(s) {
    s = s.trimStart();
    let raw = '';
    if (s[0] === '<' && s[1] !== '<') { const hex = s.slice(1, s.indexOf('>') >>> 0).replace(/[^0-9a-f]/gi, ''); for (let i = 0; i < hex.length; i += 2) raw += String.fromCharCode(parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16)); }
    else if (s[0] === '(') {
      const esc1 = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
      for (let i = 1, depth = 1; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\\') { const n = s[++i]; if (n === undefined) break; if (esc1[n]) raw += esc1[n]; else if (/[0-7]/.test(n)) { const o = /^[0-7]{1,3}/.exec(s.slice(i))[0]; raw += String.fromCharCode(parseInt(o, 8) & 255); i += o.length - 1; } else if (n === '\r' || n === '\n') { if (n === '\r' && s[i + 1] === '\n') i++; } else raw += n; continue; }
        if (ch === '(') depth++;
        else if (ch === ')' && !--depth) break;
        raw += ch;
      }
    } else return '';
    const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0) & 255);
    try {
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
    } catch { return ''; }
    return raw;
  }
  const readBase64 = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Could not read this file.'));
    reader.readAsDataURL(blob);
  });
  // Context the attachments (and the draft) would take, against what the viewed chat has left: why another does not
  // fit, or '' when it does (or the window is unknown).
  function contextProblem(what, list, extra) {
    const room = contextLeft();
    if (!room) return '';
    const draft = (current().kind === 'home' ? S.home.prompt : $('#input')?.value) || '';
    const imgs = list.filter(a => a.image).concat(extra.image ? [extra] : []), docs = list.filter(a => a.pdf || (a.loading && !a.upload)).concat(extra.image ? [] : [extra]);
    const img = imgs.reduce((n, a) => n + (a.tokens || 0), 0), doc = docs.reduce((n, a) => n + (a.tokens || 0), 0), txt = Math.ceil(draft.length / 4);
    if (img + doc + txt <= room.left) return '';
    const parts = [imgs.length ? `${imgs.length} ${imgs.length > 1 ? 'images' : 'image'} ≈ ${fmtTokens(img)}` : '', docs.length ? `${docs.length} ${docs.length > 1 ? 'PDFs' : 'PDF'} ≈ ${fmtTokens(doc)}` : '', `text ≈ ${fmtTokens(txt)}`].filter(Boolean).join(', ');
    return `Not enough context left for another ${what}: this message would need about ${fmtTokens(img + doc + txt)} tokens (${parts}), but only ${fmtTokens(room.left)} of ${fmtTokens(room.win)} remain. Send what you have, or run /compact or start a new session.`;
  }
  async function attachPdf(file) {
    if (!file) return;
    const label = file.name || 'document.pdf', view = S.view;
    const base = pdfName(label).slice(0, 200) || 'document.pdf';
    if (file.size > PDF_MAX) return toast(`${label} is ${fmtSize(file.size)}; the limit is ${PDF_MAX / 1048576} MB.`, 'err');
    if (S.attachments.some(a => a.view === view && (a.pdf || a.loading) && a.bytes === file.size && (a.name === base || a.orig === label))) return toast(`${label} is already attached.`);
    // Distinct names within the composer: drafts and removal tell attachments apart by name.
    const taken = new Set(S.attachments.filter(a => a.view === view).map(a => a.name)), dot = base.lastIndexOf('.');
    let name = base;
    for (let n = 2; taken.has(name); n++) name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
    // Shown at once as a "Reading…" chip; Send waits until it is ready.
    const item = { view, loading: true, name, orig: label, bytes: file.size, pages: null, title: '', tokens: 0 };
    S.attachments.push(item);
    const drop = () => { S.attachments = S.attachments.filter(a => a !== item); };
    update(); renderAttachments();
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (!(buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d)) throw new Error(`${label} is not a valid PDF.`);
      const info = pdfInfo(buf);
      // crypto.subtle exists only in secure contexts (https, localhost); elsewhere the name and size guard alone apply.
      const subtle = globalThis.crypto?.subtle, hash = subtle?.digest ? [...new Uint8Array(await subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('') : '';
      const data = await readBase64(file);
      // Removed while it was read (its chip's ✕), or the view changed: nothing to attach it to here.
      if (!S.attachments.includes(item)) return;
      if (S.view !== view) { drop(); toast(`${label} was not attached: you left the chat while it was read.`); return; }
      const others = attached().filter(a => a !== item);
      if (hash && others.some(a => a.hash === hash)) { drop(); toast(`${label} is already attached.`); return; }
      const room = contextLeft(), tokens = Math.min(pdfEstimate(info.pages, file.size), room ? room.left : Infinity);
      const problem = contextProblem('PDF', others, { tokens });
      if (problem) throw new Error(problem);
      const bytes = others.reduce((n, a) => n + attachBytes(a), data.length);
      if (bytes > UPLOAD_MAX) throw new Error(`Too many large attachments for one message: they add up to ${(bytes / 1048576).toFixed(0)} MB, over the ${UPLOAD_MAX / 1048576} MB upload limit. Send these first, then attach the rest.`);
      Object.assign(item, { loading: false, pdf: { type: 'pdf', mimeType: 'application/pdf', data }, pages: info.pages, title: info.title, hash, tokens });
      update(); renderAttachments(); saveDraft(view);
    } catch (e) { drop(); update(); renderAttachments(); toast(e.message || `Could not read ${label}.`, 'err'); }
  }
  // Same estimates as the companion's imageTokens/textTokens: ~4 characters per token; images (w×h)/750 after
  // Anthropic's 1568px / 1.15 MP downscale. The companion checks again on send.
  const imageTokens = (w, h) => { const k = Math.min(1, 1568 / Math.max(w, h), Math.sqrt(1.15e6 / (w * h))); return Math.ceil(w * h * k * k / 750); };
  // Context left in the viewed chat, or null when its window is unknown (OMP default model, models not loaded): then only the upload size limits images.
  function contextLeft() {
    const c = current();
    let win, used = 0;
    if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); win = s && (s.contextWindow || modelInfo(sessionModel(s))?.contextWindow); used = s?.contextTokens || 0; }
    else if (c.kind === 'native') { const pv = S.previews.get(c.file), n = S.native.find(x => x.file === c.file); win = modelInfo(S.nativeChoice.get(c.file)?.model || n?.model || pv?.model)?.contextWindow; used = pv?.contextTokens || 0; }
    else if (c.kind === 'home') win = modelInfo(S.home.model)?.contextWindow;
    return win > 0 ? { left: Math.max(0, win - used), win } : null;
  }
  // ---------- raw uploads: videos and other files ----------
  // A video, or any file the composer cannot send as an image or PDF, goes up on its own as soon as it is attached (raw
  // bytes, see companion/videos.mjs: POST /api/video checks it is a video, POST /api/upload takes any file): the companion
  // stores it and answers its path, and the composer gets a line naming it, so the agent opens it with its own tools when
  // it can. Its chip shows the upload's progress; Send waits for it, and ✕ cancels it (no line is added then).
  const VIDEO_MAX = 1024 * 1024 * 1024;
  const isVideo = f => /^video\//.test(f?.type || '') || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(f?.name || '');
  // Adds a line at the end of a view's draft, whether or not that view is still the one shown. New session (home:…) keeps
  // its prompt in S.home.prompt; a chat's draft is in drafts, which saves it.
  function appendDraftLine(view, line) {
    const join = t => [String(t || '').trimEnd(), line].filter(Boolean).join('\n');
    const input = S.view === view && ($('#homePrompt') || $('#input'));
    if (view.startsWith('home:')) S.home.prompt = join(S.home.prompt);
    else drafts.set(view, join(Map.prototype.get.call(drafts, view)));
    if (input) { input.value = view.startsWith('home:') ? S.home.prompt : Map.prototype.get.call(drafts, view); autosize(input); update(); }
  }
  const attachVideo = file => uploadRaw(file, '/api/video', 'video.mp4', { video: true });
  const attachUpload = file => uploadRaw(file, '/api/upload', 'file', { file: true });
  function uploadRaw(file, endpoint, fallback, kind) {
    if (!file) return;
    const label = file.name || fallback, view = S.view;
    if (file.size > VIDEO_MAX) return toast(`${label} is ${fmtSize(file.size)}; the limit is 1 GB.`, 'err');
    const base = pdfName(label).slice(0, 200) || fallback, taken = new Set(S.attachments.filter(a => a.view === view).map(a => a.name)), dot = base.lastIndexOf('.');
    let name = base;
    for (let n = 2; taken.has(name); n++) name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
    const item = { view, loading: true, upload: true, ...kind, name, bytes: file.size, sent: 0 };
    S.attachments.push(item);
    update(); renderAttachments();
    const finish = () => { S.attachments = S.attachments.filter(a => a !== item); update(); renderAttachments(); };
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint + '?name=' + encodeURIComponent(label));
    for (const [name, value] of Object.entries(clientHeaders)) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = e => { if (!S.attachments.includes(item)) { xhr.abort(); return; } item.sent = e.loaded; renderAttachments(); };
    xhr.onload = () => {
      const kept = S.attachments.includes(item);
      let r = {}; try { r = JSON.parse(xhr.responseText); } catch {}
      finish();
      if (xhr.status !== 200 || !r.ref) toast(r.error ? `Could not upload ${label}: ${r.error}` : `Could not upload ${label} (HTTP ${xhr.status}).`, 'err');
      else if (kept) appendDraftLine(view, r.ref);
    };
    xhr.onerror = () => { finish(); toast(`Could not upload ${label}: the companion is not reachable.`, 'err'); };
    xhr.onabort = finish;
    xhr.send(file);
  }
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], IMAGE_MAX = 25 * 1024 * 1024;
  const isSendableImage = f => IMAGE_TYPES.includes(f?.type) && f.size <= IMAGE_MAX;
  const UPLOAD_MAX = 45 * 1024 * 1024; // the companion accepts 48 MB per chat request; the rest is text and JSON
  async function attachImage(file) {
    if (!file) return;
    if (!isSendableImage(file)) return toast('Choose a PNG, JPEG, WebP or GIF under 25 MB.', 'err');
    const view = S.view;
    try {
      const bitmap = await createImageBitmap(file);
      let blob = file, mimeType = file.type, preview, width = bitmap.width, height = bitmap.height, pw, ph;
      try {
        const canvas = document.createElement('canvas');
        const draw = max => {
          const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        };
        // Models see at most ~1568px, so larger images are scaled down here: fewer bytes to upload, same tokens.
        // PNGs (mostly screenshots) stay lossless so small text stays sharp; JPEG only when the PNG is still over 5 MB.
        if (file.size > 5 * 1024 * 1024 || Math.max(width, height) > 1568) {
          draw(1568);
          const encode = (type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
          blob = file.type === 'image/png' ? await encode('image/png') : null;
          mimeType = 'image/png';
          if (!blob || blob.size > 5 * 1024 * 1024) { blob = await encode('image/jpeg', .82); mimeType = 'image/jpeg'; }
          if (!blob) throw new Error('Could not resize this image.');
          width = canvas.width; height = canvas.height;
        }
        draw(1024);
        preview = canvas.toDataURL('image/jpeg', .8);
        pw = canvas.width; ph = canvas.height; // the strip reserves this box before the <img> decodes (see attachPreviewHtml)
      } finally { bitmap.close(); }
      if (blob.size > 5 * 1024 * 1024 || preview.length > 1024 * 1024) throw new Error('Image is too large to send.');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Could not read this image.'));
        reader.readAsDataURL(blob);
      });
      if (S.view !== view) return;
      // Checked after the last await, so images read in parallel are each measured against everything already attached.
      const list = attached(), tokens = imageTokens(width, height);
      const problem = contextProblem('image', list, { image: true, tokens });
      if (problem) throw new Error(problem);
      const bytes = list.reduce((n, a) => n + attachBytes(a), data.length + preview.length);
      if (bytes > UPLOAD_MAX) throw new Error(`Too many large ${list.some(a => a.pdf) ? 'attachments' : 'images'} for one message: they add up to ${(bytes / 1048576).toFixed(0)} MB, over the ${UPLOAD_MAX / 1048576} MB upload limit. Send these first, then attach the rest.`);
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mimeType];
      const stem = (file.name || 'pasted-image').replace(/\.[A-Za-z0-9]+$/, '') || 'pasted-image';
      const name = `${stem}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      S.attachments.push({ view, image: { type: 'image', mimeType, data }, preview, pw, ph, name, tokens });
      update(); renderAttachments(); saveDraft(view);
    } catch (e) { toast(e.message || 'Could not attach this image.', 'err'); }
  }

  // retryPdfs: the stored PDFs of the prompt a retry resends, whose reference lines go with it again.
  async function send(kind, retryText, retryPdfs) {
    const c = current();
    // A terminal claude has this session: nothing is sent; Take over first.
    if (c.kind === 'native' ? liveOfRow(S.native.find(n => n.file === c.file) || S.previews.get(c.file)) : cliLiveOfSession(S.store?.sessions.find(x => x.id === c.id))) { openTakeover(); return; }
    const input = $('#input');
    // A retry resends an earlier prompt as-is: the composer draft and staged images stay for the next message.
    const retry = retryText != null, text = retry ? retryText : input?.value.trim();
    const attachment = retry ? [] : attached();
    if ((!text && !attachment.length && !retryPdfs?.length) || S.sending.has(S.view) || S.enhance.has(S.view)) return;
    if (attachLoading(attachment)) return toast('Wait until the attachments finish loading.');
    const message = retryPdfs?.length ? [text, retryPdfs.map(pdfRefLine).join('\n')].filter(Boolean).join('\n\n') : text;
    keepSpaceAccept();
    const sendView = S.view;
    S.enhanceFail.delete(sendView); S.enhanceUndo.delete(sendView);
    if (c.kind === 'sub') return sendSub(c.file, text, attachment);
    // "/btw question" opens the side-question panel instead of joining the conversation.
    if (!retry && /^\/btw(\s|$)/i.test(text)) {
      if (c.kind !== 'session') return toast('Continue this session first, then ask a side question.', 'err');
      if (attachment.length) return toast(attachment.some(a => a.pdf) ? 'Side questions cannot include PDFs.' : 'Side questions cannot include images.', 'err');
      const q = text.slice(4).trim();
      input.value = ''; drafts.delete(S.view); autosize(input);
      if (!q) { Object.assign(btwState(c.id), { open: true, history: false, topic: '' }); update(); $('#btwForm input')?.focus(); return; }
      if (!await askBtw(c.id, q)) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
      return;
    }
    // "/copy" (its code, cmd, link and local forms too) copies on this device, not on the companion's PC.
    if (!retry && c.kind === 'session' && !attachment.length && /^\/copy(\s|$)/i.test(text)) {
      const s = S.store?.sessions.find(x => x.id === c.id), what = text.slice(5).trim();
      if (s && !isClaude(s) && !isAgy(s) && !isCodex(s)) {
        input.value = ''; drafts.delete(S.view); autosize(input);
        if (!what) { copyLastReply(); return; }
        if (!await copyCommand(what)) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
        return;
      }
    }
    // "/login" alone in an OMP session opens the provider picker; /login <provider> goes to the companion as typed.
    if (!retry && c.kind === 'session' && !attachment.length && /^\/login$/i.test(text)) {
      const s = S.store?.sessions.find(x => x.id === c.id);
      if (s && !isClaude(s) && !isAgy(s) && !isCodex(s)) { input.value = ''; drafts.delete(S.view); autosize(input); openLogin(); return; }
    }
    // "!command" runs in the session's shell (OMP's bash RPC); the output joins the conversation context. The CLI engines have no
    // such shell, so there it is an ordinary message.
    if (c.kind === 'session' && !retry && !attachment.length && /^!\S/.test(text) && (s => !isClaude(s) && !isAgy(s) && !isCodex(s))(S.store?.sessions.find(x => x.id === c.id))) {
      input.value = ''; drafts.delete(S.view); autosize(input);
      if (!await sessionAction({ type: 'bash', command: text.slice(1) })) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
      return;
    }
    // Everything below targets c / sendView as captured here: the user may switch views before the request settles.
    const docs = attachment.filter(a => a.pdf).map(({ name, pages, bytes, title }) => ({ name, pages, bytes, title }));
    const pending = { text, imagePreview: attachment.filter(a => a.image).map(a => a.preview), ...(docs.length || retryPdfs?.length ? { pdfs: docs.length ? docs : retryPdfs } : {}), queued: kind === 'follow_up', at: Date.now() };
    let pendingView = sendView;
    S.sending.set(pendingView, pending);
    if (!retry) { S.attachments = S.attachments.filter(a => a.view !== sendView); input.value = ''; drafts.delete(sendView); autosize(input); }
    S.lastSig = ''; update();
    let retryView = sendView;
    try {
      if (c.kind === 'native') {
        const ch = S.nativeChoice.get(c.file);
        const adv = S.nativeAdv.get(c.file);
        const nRow = S.native.find(n => n.file === c.file);
        const s = claudeRow(nRow) ? await api('/claude-sessions/resume', { file: c.file, message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) })
          : codexRow(nRow) ? await api('/codex-sessions/resume', { file: c.file, codexThreadId: codexIdOfRow(nRow), message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }, { timeout: 90000 })
          : agyRow(nRow) ? await api('/agy-sessions/resume', { id: nRow.id || nRow.agySessionId || c.file, message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) })
          : await api('/omp-sessions/resume', { file: c.file, message, ...imagePayload(attachment), ...(ch ? { model: ch.model, thinking: ch.thinking } : {}), ...(adv === undefined ? {} : { advisor: adv }) });
        if (s.status === 'error') { retryView = 'session:' + s.id; await refresh(); if (S.view === sendView) location.hash = '#/s/' + s.id; throw new Error(s.error || 'OMP could not send this message.'); }
        await refresh();
        // The resumed session's view shows the message as sending until the store has it.
        S.sending.delete(pendingView); pendingView = 'session:' + s.id; S.sending.set(pendingView, { ...pending, queued: false });
        if (S.view === sendView) location.hash = '#/s/' + s.id;
      } else {
        const s = S.store?.sessions.find(x => x.id === c.id);
        if (!s) throw new Error('This session no longer exists.');
        const type = kind === 'follow_up' ? kind : /^\/\S/.test(text) ? 'prompt' : kind || (s.status === 'running' || s.status === 'queued' ? 'steer' : 'prompt');
        const response = await api(`/sessions/${encodeURIComponent(c.id)}/command?lean=1`, { type, message, ...imagePayload(attachment) });
        if (response.status === 'error') throw new Error(response.error || 'OMP could not send this message.');
        if (type === 'follow_up') toast((response.queuedMessages?.length || 0) > (s.queuedMessages?.length || 0) ? 'Queued. Sends when OMP finishes' : 'OMP was already done, so this was sent now');
        await refresh();
      }
    } catch (e) {
      toast(e.message, 'err');
      if (text && !retry) { drafts.set(retryView, text); const target = S.view === retryView ? $('#input') : null; if (target && !target.value) { target.value = text; autosize(target); } }
      // Back in the draft under the same names, so the companion keeps (or rewrites) the same files, never copies.
      if (attachment.length) { S.attachments.push(...attachment.map(a => ({ ...a, view: retryView }))); saveDraft(retryView); }
    } finally {
      S.sending.delete(pendingView); S.lastSig = ''; update();
    }
  }
  async function sendSub(file, text, attachment) {
    const owner = subOwner(file), input = $('#input'), view = S.view;
    if (!owner) return toast('This subagent’s parent session is not in the panel.', 'err');
    if (attachment.length) return toast('Subagent messages are text only.', 'err');
    if (!text) return;
    S.sending.set(view, { text, at: Date.now() }); input.value = ''; drafts.delete(view); autosize(input); update();
    try {
      await api(`/sessions/${encodeURIComponent(owner.id)}/command?lean=1`, { type: 'subagent_message', file, message: text });
      toast('Sent to the subagent');
    } catch (e) {
      toast(e.message, 'err');
      drafts.set(view, text); if (S.view === view && !input.value) { input.value = text; autosize(input); }
    } finally { S.sending.delete(view); update(); loadSub(file, true); }
  }
  async function sessionCommand(type, extra) {
    const c = current();
    try {
      await api(`/sessions/${c.id}/command?lean=1`, { type, ...extra }); await refresh();
      if (type === 'complete') {
        const next = byUrgency(items().filter(it => it.key.startsWith('s:') && it.id !== c.id && needsYou(it)))[0];
        toast('Marked done', '', next ? { label: `Next: ${next.title.length > 26 ? next.title.slice(0, 25).trimEnd() + '…' : next.title}`, run: () => { location.hash = '#/s/' + next.id; } } : undefined);
      }
      return true;
    } catch (e) { toast(e.message, 'err'); return false; }
  }
  async function advisorCommand(action) {
    const c = current();
    try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'advisor', action }); await refresh(); }
    catch (e) { toast(e.message, 'err'); }
  }

  // ---------- session tools: compact, tree, new/switch session, cycling, launch options ----------
  const openCompact = () => modal('Compact context', `<form data-compact><p class="muted">OMP summarises the conversation so far and continues from the summary, freeing context space.</p><textarea name="instructions" rows="3" maxlength="5000" placeholder="Optional: what the summary should keep or focus on"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Compact now</button></div></form>`);
  const TREE_ICON = { user: '›', assistant: '◆', compaction: '⇣', branch: '⑂' };
  function showTree(r) {
    const forks = r.nodes.filter(n => n.forks).length;
    modal('Session tree', `<p class="muted">Every message OMP recorded, including earlier branches. The highlighted path is the conversation the session continues from${forks ? ` · ${forks} ${forks === 1 ? 'fork' : 'forks'}` : ''}. <b>Actions</b> moves this session to any entry (the branch you leave stays in the tree), starts a new session from one of your messages, or labels an entry.</p><div class="tree-list">${r.nodes.map(n => `<div class="tree-node ${n.onPath ? 'on' : ''} ${esc(n.kind)}" style="--d:${Math.min(n.depth, 12)}"><i aria-hidden="true">${TREE_ICON[n.kind] || '·'}</i><span class="tree-text" title="${esc(n.text)}">${n.label ? `<b class="tag">${esc(n.label)}</b> ` : ''}${esc(n.text || '(empty)')}</span>${n.forks ? `<small class="muted">${n.forks} branches</small>` : ''}<button type="button" class="btn sm ghost" data-treemenu="${esc(n.id)}" aria-expanded="false">Actions</button></div>`).join('')}${r.truncated ? '<div class="history-note">Showing the first 3,000 entries.</div>' : ''}</div>`);
    $('#modal')?.classList.add('wide-modal');
  }
  async function openTree() {
    try {
      const r = await sessionApi({ type: 'tree' });
      if (!r.nodes.length) return toast('This session has no messages yet.');
      showTree(r);
    } catch (e) { toast(e.message, 'err'); }
  }
  async function openSwitch() {
    const s = S.store?.sessions.find(x => x.id === current().id);
    if (!s) return;
    if (!S.native.length) { S.nativeAt = 0; await refresh(); }
    const list = S.native.filter(n => norm(n.cwd) === norm(s.cwd) && (!s.sessionFile || norm(n.file) !== norm(s.sessionFile))).slice(0, 60);
    modal('Switch to another saved session', list.length
      ? `<p class="muted">OMP loads the chosen session into this panel entry. The current conversation stays in its own session file.</p><div class="modal-list">${list.map(n => `<button data-switch="${esc(n.file)}" title="${esc(n.preview || n.title)}">${esc(n.title)} <span class="muted">· ${esc(ago(n.updatedAt))}</span></button>`).join('')}</div>`
      : '<p class="muted">There are no other saved OMP sessions for this folder.</p>');
  }
  async function cycle(type) {
    try {
      const s = await sessionApi({ type });
      await refresh();
      toast(type === 'cycle_model' ? `Model: ${modelLabel(sessionModel(s), s.thinking) || 'OMP default'}` : `Thinking: ${s.thinking || 'off'}`);
    } catch (e) { toast(e.message, 'err'); }
  }
  async function copyLastReply() {
    // Copy from the loaded messages while the click still counts as a user gesture (plain-HTTP LAN pages and Safari need one).
    const s = S.store?.sessions.find(x => x.id === current().id), last = [...(s?.messages || [])].reverse().find(m => m.role === 'assistant' && !m.adv && m.text?.trim());
    if (last) return copy(last.text, 'Last reply copied');
    try { const { text } = await sessionApi({ type: 'last_reply' }); text ? copy(text, 'Last reply copied') : toast('OMP has not replied yet.'); }
    catch (e) { toast(e.message, 'err'); }
  }
  // /copy code, cmd, link, local: what OMP picks from its last reply. A browser that no longer lets this click reach the
  // clipboard (the text came over the network) gets it in a dialog with its own Copy button.
  async function copyCommand(what) {
    let r;
    try { r = await sessionApi({ type: 'copy_text', what }); } catch (e) { toast(e.message, 'err'); return false; }
    const manual = () => { modal('Copy', `<textarea rows="8" readonly aria-label="Text to copy">${esc(r.text)}</textarea><div class="question-actions"><button type="button" class="btn sm primary" data-copytext>Copy</button></div>`); $('#modal textarea')?.select(); };
    if (navigator.clipboard) navigator.clipboard.writeText(r.text).then(() => toast('Copied'), manual); else manual();
    return true;
  }
  // Todo edits go straight to OMP (set_todos); clicking a task's marker advances its status.
  const NEXT_STATUS = { pending: 'in_progress', in_progress: 'completed', completed: 'pending', blocked: 'pending', abandoned: 'pending' };
  async function editTodos(fn) {
    const s = S.store?.sessions.find(x => x.id === current().id);
    if (!s) return;
    const phases = JSON.parse(JSON.stringify(s.todos || []));
    fn(phases);
    s.todos = phases; update();
    S.sx = null; // the summary just edited no longer matches any rev: the next poll fetches the whole list
    try { await sessionApi({ type: 'todos', phases }); await refresh(); }
    catch (e) { toast(e.message, 'err'); await refresh(); }
  }
  const launchCount = o => Object.keys(o || {}).length;
  const LAUNCH_FLAGS = [['prewalk', 'Prewalk: switch to a cheaper model once the plan has a todo list'], ['planYolo', 'Plan YOLO: plan read-only, auto-approve, then implement (first launch only)'], ['noLsp', 'Disable LSP tools, formatting and diagnostics'], ['noPty', 'Disable interactive (PTY) bash'], ['noSkills', 'Disable skills'], ['noRules', 'Disable rules'], ['noExtensions', 'Disable extension discovery'], ['noTools', 'Disable all built-in tools'], ['noTitle', 'Do not auto-generate a title']];
  // ctx: 'home' edits the next session's options; otherwise the open session's (OMP restarts to apply them).
  function openLaunch(ctx) {
    const s = ctx === 'home' ? null : S.store?.sessions.find(x => x.id === current().id);
    const o = (ctx === 'home' ? S.home.launch : s?.launch) || {};
    // A Claude Code or Antigravity CLI session (or New session with one picked) has only the options its CLI takes.
    const cc = ctx === 'home' ? homeEngine() === 'claude' : isClaude(s);
    const ag = ctx === 'home' ? homeEngine() === 'agy' : isAgy(s);
    const cx = ctx === 'home' ? homeEngine() === 'codex' : isCodex(s);
    const cli = cc || ag || cx, engLabel = cc ? 'Claude Code' : ag ? 'Antigravity CLI' : cx ? 'Codex CLI' : 'OMP';
    const models = (S.models?.models || []).map(m => `<option value="${esc(m.selector)}">${esc(m.name)}</option>`).join('');
    const model = (k, label) => `<label>${esc(label)}<input name="${k}" list="launchModels" value="${esc(o[k] || '')}" placeholder="provider/model" spellcheck="false" autocomplete="off"></label>`;
    modal('Launch options', `<form data-launch="${ctx === 'home' ? 'home' : 'session'}" class="launch-form">
      <p class="muted">${ctx === 'home' ? 'Command-line options for the next session you start here.' : `Command-line options for this session. ${engLabel} restarts (while idle) to apply them.`}</p>
      <datalist id="launchModels">${models}</datalist>
      <label>Tool approvals<select name="approvalMode"><option value="">${cli ? `Settings › ${engLabel} permission mode` : 'OMP setting (tools.approvalMode)'}</option>${['always-ask', 'write', 'yolo'].map(v => `<option value="${v}" ${o.approvalMode === v ? 'selected' : ''}>${cx ? { 'always-ask': 'always-ask (Ask: untrusted commands need approval)', write: 'write (Auto: works in the workspace sandbox)', yolo: 'yolo (Full access, no sandbox)' }[v] : cli ? { 'always-ask': 'always-ask (ask before edits)', write: 'write (accept edits)', yolo: 'yolo (bypass permissions)' }[v] : v}</option>`).join('')}</select></label>
      <label>Max run time<input name="maxTime" value="${esc(o.maxTime || '')}" placeholder="e.g. 600, 10m or 1h" spellcheck="false"></label>
      ${cx ? '' : `<label>Only these tools<input name="tools" value="${esc((o.tools || []).join(','))}" placeholder="${cli ? 'Allowed without asking, e.g. Read,Edit,Bash(git log:*)' : 'Comma-separated, e.g. read,grep,edit'}" spellcheck="false"></label>`}
      ${cli ? '' : `<label>Skill filter<input name="skills" value="${esc((o.skills || []).join(','))}" placeholder="Glob patterns, e.g. git-*,docker" spellcheck="false"></label>`}
      <label class="span2">Extra workspace folders<textarea name="addDirs" rows="2" placeholder="${cx ? 'One absolute path per line; Codex may write there too' : 'One absolute path per line'}" spellcheck="false">${esc((o.addDirs || []).join('\n'))}</textarea></label>
      ${cli ? '' : `${model('smol', 'Smol model (fast tasks)')}${model('slow', 'Slow model (deep reasoning)')}${model('plan', 'Plan model')}${model('prewalkInto', 'Prewalk target model')}${model('planYoloInto', 'Plan YOLO execution model')}`}
      ${cx ? '' : `<fieldset class="span2"><legend>Switches</legend>${(cli ? [['planYolo', 'Plan first: start in plan mode, then approve the plan to implement (first launch only)']] : LAUNCH_FLAGS).map(([k, label]) => `<label class="check"><input type="checkbox" name="${k}" ${o[k] ? 'checked' : ''}> ${esc(label)}</label>`).join('')}</fieldset>`}
      <label class="span2">Append to system prompt<textarea name="appendSystemPrompt" rows="2" maxlength="8000" placeholder="Extra instructions added to ${engLabel}'s system prompt"${spell()}>${esc(o.appendSystemPrompt || '')}</textarea></label>
      <label class="span2">Replace system prompt<textarea name="systemPrompt" rows="2" maxlength="8000" placeholder="Leave empty to keep ${engLabel}'s coding-assistant prompt"${spell()}>${esc(o.systemPrompt || '')}</textarea></label>
      <div class="question-actions span2">${launchCount(o) ? '<button class="btn sm ghost" type="button" data-launch-clear>Clear all</button>' : ''}<button class="btn sm primary" type="submit">${ctx === 'home' ? 'Use for next session' : `Save and restart ${engLabel}`}</button></div></form>`);
    $('#modal')?.classList.add('wide-modal');
  }
  function launchValues(form) {
    const f = form.elements, o = {}, v = k => f[k]?.value.trim() || ''; // a Claude Code form has fewer fields
    for (const k of ['approvalMode', 'maxTime', 'smol', 'slow', 'plan', 'prewalkInto', 'planYoloInto', 'appendSystemPrompt', 'systemPrompt']) if (v(k)) o[k] = v(k);
    for (const k of ['tools', 'skills']) { const list = v(k).split(',').map(x => x.trim()).filter(Boolean); if (list.length) o[k] = list; }
    const dirs = v('addDirs').split('\n').map(x => x.trim()).filter(Boolean); if (dirs.length) o.addDirs = dirs;
    for (const [k] of LAUNCH_FLAGS) if (f[k]?.checked) o[k] = true;
    return o;
  }
  async function saveLaunch(form, clear) {
    const o = clear ? {} : launchValues(form);
    if (form.dataset.launch === 'home') { S.home.launch = launchCount(o) ? o : undefined; closeModal(); renderHome(); toast(launchCount(o) ? `${launchCount(o)} launch ${launchCount(o) === 1 ? 'option' : 'options'} set` : 'Launch options cleared'); return; }
    form.querySelectorAll('button,input,select,textarea').forEach(x => { x.disabled = true; });
    try { await sessionApi({ type: 'launch', launch: o }); closeModal(); await refresh(); toast('Launch options saved'); }
    catch (e) { toast(e.message, 'err'); form.querySelectorAll('button,input,select,textarea').forEach(x => { x.disabled = false; }); }
  }

  // ---------- OMP command-line tools ----------
  S.tools = { catalog: null, jobs: [], tool: 'commit', action: '', values: {}, cwd: '', error: '', q: '' };
  function buildTools() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><h1>OMP tools</h1><div class="meta"><span>Run OMP's command-line tools from here. Output appears below each form.</span></div></div></div>
      <div class="settings"><nav class="set-nav" id="toolNav"><input type="search" id="toolQ" class="nav-search" placeholder="Filter tools" aria-label="Filter tools" autocomplete="off" spellcheck="false" value="${esc(S.tools.q)}" hidden><div id="toolNavList" class="nav-list"></div></nav><div class="set-main"><div id="toolForm"><div class="working"><span class="spinner"></span> Loading tools…</div>${SKEL_SET(4)}</div><div id="toolJobs"></div></div></div>`;
    loadTools();
  }
  // revs=1: every job carries its revision. Polls then name the jobs held at theirs (have=<id>.<rev>,…): one unchanged comes
  // back as { id, rev, unchanged } instead of its output (up to 200 KB) again, and catalog=0 leaves out the tools. A job
  // without a rev (a run just started here, or an older companion's) is sent whole.
  async function loadTools() {
    try { const r = await api('/cli?revs=1'); S.tools.catalog = r.tools; S.tools.jobs = r.jobs; S.tools.error = ''; }
    catch (e) { S.tools.error = e.message; }
    if (current().kind === 'tools') renderTools();
  }
  async function refreshJobs() {
    const running = () => S.tools.jobs.filter(j => j.status === 'running').map(j => j.id).join();
    const was = running(), held = new Map(S.tools.jobs.map(j => [j.id, j]));
    const have = S.tools.jobs.filter(j => Number.isInteger(j.rev)).map(j => j.id + '.' + j.rev).join(',');
    try { S.tools.jobs = (await api('/cli?revs=1&catalog=0&have=' + have)).jobs.map(j => j.unchanged ? held.get(j.id) : j); } catch { return; }
    if (current().kind !== 'tools') return;
    renderToolJobs();
    if (running() !== was) renderToolNav();
  }
  // Jump to a tool with fields already filled (from a session's menu).
  function openTool(tool, action, values = {}, cwd = '') {
    Object.assign(S.tools, { tool, action, values, cwd });
    if (location.hash === '#/tools') { S.view = ''; route(); } else location.hash = '#/tools';
  }
  function toolFolders() {
    const seen = new Set(), out = [];
    for (const p of [S.tools.cwd, ...(S.store?.projects || []).map(p => p.path), ...S.native.map(n => n.cwd)]) if (p && !seen.has(norm(p))) { seen.add(norm(p)); out.push(p); }
    return out.slice(0, 40);
  }
  function toolField(f, v) {
    const id = 'tf-' + f.name, req = f.required ? ' required' : '', lbl = `${esc(f.label)}${f.flag ? ` <code class="muted">${esc(f.flag)}</code>` : ''}`;
    if (f.type === 'bool') return `<label class="check span2"><input type="checkbox" name="${esc(f.name)}" ${v ?? f.default ? 'checked' : ''}> ${lbl}</label>`;
    if (f.type === 'select') return `<label for="${id}">${lbl}<select id="${id}" name="${esc(f.name)}"${req}>${f.options.map(o => `<option value="${esc(o)}" ${(v ?? '') === o ? 'selected' : ''}>${esc(o.replace(/^--/, '') || '(default)')}</option>`).join('')}</select></label>`;
    if (f.type === 'session') return `<label for="${id}" class="span2">${lbl}<select id="${id}" name="${esc(f.name)}"${req}><option value="">Choose a saved session…</option>${S.native.map(n => `<option value="${esc(n.file)}" ${v === n.file ? 'selected' : ''}>${esc(n.title)} · ${esc(base(n.cwd))} · ${esc(ago(n.updatedAt))}</option>`).join('')}</select></label>`;
    if (f.type === 'textarea') return `<label for="${id}" class="span2">${lbl}<textarea id="${id}" name="${esc(f.name)}" rows="3" maxlength="${f.max || 500}"${req}>${esc(v || '')}</textarea></label>`;
    const type = f.type === 'int' ? `type="number" step="1"${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}` : 'type="text"';
    return `<label for="${id}">${lbl}<input id="${id}" ${type} name="${esc(f.name)}" value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || (f.type === 'model' ? 'provider/model' : f.type === 'dir' ? 'Absolute folder path' : ''))}"${f.type === 'model' ? ' list="toolModels"' : ''} spellcheck="false" autocomplete="off"${req}></label>`;
  }
  function renderTools() {
    const T = S.tools, cat = T.catalog;
    if (!cat) { $('#toolForm').innerHTML = T.error ? `<div class="msg system err"><div class="bubble">${esc(T.error)}</div></div>` : ''; return; }
    if (T.tool === DISK) { renderToolNav(); $('#toolForm')._html = null; renderDisk(); renderToolJobs(); if (S.disk.data?.job) loadDisk(); return; }
    if (!cat[T.tool]) T.tool = Object.keys(cat)[0];
    const tool = cat[T.tool];
    if (!tool.actions[T.action]) T.action = Object.keys(tool.actions)[0];
    const a = tool.actions[T.action];
    renderToolNav();
    const folders = toolFolders();
    $('#toolForm').innerHTML = `<section class="set-group tool-pane"><h2>${esc(tool.title)}</h2><p class="set-desc">${esc(tool.description)}</p>
      ${Object.keys(tool.actions).length > 1 ? `<div class="tool-tabs" role="group" aria-label="Action">${Object.entries(tool.actions).map(([id, x]) => `<button type="button" class="${id === T.action ? 'on' : ''}" aria-pressed="${id === T.action}" data-toolaction="${esc(id)}">${esc(x.label)}</button>`).join('')}</div>` : ''}
      <form class="tool-form" data-toolform><datalist id="toolModels">${(S.models?.models || []).map(m => `<option value="${esc(m.selector)}">${esc(m.name)}</option>`).join('')}</datalist>
        ${a.cwd ? `<label class="span2" for="tf-cwd">Folder${a.cwd === 'required' ? '' : ' <span class="muted">(optional)</span>'}<input id="tf-cwd" name="__cwd" list="toolFolders" value="${esc(T.cwd)}" placeholder="Absolute folder path" spellcheck="false" autocomplete="off"${a.cwd === 'required' ? ' required' : ''}><datalist id="toolFolders">${folders.map(p => `<option value="${esc(p)}">`).join('')}</datalist></label>` : ''}
        ${a.fields.map(f => toolField(f, T.values[f.name])).join('')}
        <div class="tool-run span2"><code class="muted" title="Command">${esc(a.command)}</code><button class="btn primary" type="submit">Run</button></div>
      </form></section>`;
    renderToolJobs();
  }
  function renderToolJobs() {
    const el = $('#toolJobs');
    if (!el) return;
    const jobs = S.tools.jobs.filter(j => j.tool === S.tools.tool);
    const atEnd = new Map([...el.querySelectorAll('.tool-job[data-job]')].map(d => { const p = d.querySelector('.tool-out'); return [d.dataset.job, p.scrollHeight - p.scrollTop - p.clientHeight < 8]; }));
    setIfChanged(el, jobs.length ? `<section class="set-group"><h2>Recent runs</h2>${jobs.map(j => `<div class="tool-job ${esc(j.status)}" data-job="${esc(j.id)}"><div class="tool-job-head"><span class="dot ${j.status === 'running' ? 'running' : j.status === 'error' ? 'error' : 'done'}"></span><code title="${esc(j.cwd)}">${esc(j.command)}</code><span class="muted">${j.status === 'running' ? 'running…' : j.status === 'error' ? `failed${j.exitCode != null ? ' · exit ' + j.exitCode : ''}` : 'done'} · ${esc(ago(j.finishedAt || j.startedAt))}</span>${j.status === 'running' ? `<button class="btn sm danger" data-jobstop="${esc(j.id)}">Stop</button>` : `<button class="btn sm ghost" data-copy-text="${esc(plain(j.output || ''))}">Copy</button>`}</div><pre class="tool-out">${esc(plain(j.output || (j.status === 'running' ? 'Waiting for output…' : '')))}</pre></div>`).join('')}</section>` : '');
    // Follow running output only where the reader was already at the bottom (or the job is new).
    el.querySelectorAll('.tool-job.running').forEach(d => { if (atEnd.get(d.dataset.job) !== false) { const p = d.querySelector('.tool-out'); p.scrollTop = p.scrollHeight; } });
  }
  function renderToolNav() {
    const T = S.tools, running = id => T.jobs.filter(j => j.tool === id && j.status === 'running').length;
    const list = $('#toolNavList') || $('#toolNav'), q = $('#toolQ');
    if (!list) return;
    const all = [...Object.entries(T.catalog).map(([id, t]) => [id, t.title, running(id)]), [DISK, 'Disk space', S.disk.data?.job ? 1 : 0]];
    if (q) q.hidden = all.length < 8;
    const words = T.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = words.length ? all.filter(([id, title]) => id === T.tool || words.every(w => (title + ' ' + id + ' ' + (T.catalog[id]?.description || '')).toLowerCase().includes(w))) : all;
    list.innerHTML = shown.map(([id, title, run]) => `<a href="#" data-tool="${esc(id)}" class="${id === T.tool ? 'on' : ''}" ${id === T.tool ? 'aria-current="page"' : ''}>${esc(title)}<span>${run ? '<i title="Running" aria-hidden="true">●</i><span class="sr-only">Running</span>' : ''}</span></a>`).join('') || '<p class="nav-empty">No tool matches.</p>';
  }
  function toolValues(form) {
    const a = S.tools.catalog[S.tools.tool].actions[S.tools.action], values = {};
    for (const f of a.fields) {
      const el = form.elements[f.name];
      if (!el) continue;
      if (f.type === 'bool') values[f.name] = el.checked;
      else if (f.type === 'int') { if (el.value.trim() !== '') values[f.name] = Number(el.value); }
      else if (el.value.trim() !== '') values[f.name] = el.value.trim();
    }
    return values;
  }
  async function runTool(form) {
    const T = S.tools, a = T.catalog[T.tool].actions[T.action];
    T.values = toolValues(form); T.cwd = form.elements.__cwd?.value.trim() || '';
    if (a.confirm && (!a.confirmIf || T.values[a.confirmIf]) && !confirm(a.confirm)) return;
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      const job = await api('/cli', { tool: T.tool, action: T.action, values: T.values, ...(a.cwd && T.cwd ? { cwd: T.cwd } : {}) });
      T.jobs = [job, ...T.jobs.filter(j => j.id !== job.id)];
      renderTools();
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  }

  // ---------- Tools › Disk space: isolated sessions' worktrees and everything else OMP keeps on disk ----------
  // The companion measures in the background (POST /storage/scan) and the pane polls GET /storage while a scan or cleanup
  // runs. Bulk removal preselects only safe worktrees: archived, hidden or done, nothing uncommitted, every commit merged.
  // The other data locations are shown only; OMP's own storage is cleaned with Tools › Storage cleanup (gc).
  const DISK = '__disk';
  // open: <details> the user opened or closed, by data-key. Kept here, not only in the DOM: a scan empties its lists until
  // they are measured again, so a group can vanish for a few polls and must come back as the user left it.
  S.disk = { data: null, error: '', sel: new Set(), scannedAt: null, loading: false, open: new Map() };
  let diskPoll;
  const fmtSize = n => n >= 1073741824 ? (n / 1073741824).toFixed(n >= 10737418240 ? 0 : 1) + ' GB' : n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.round(n / 1024) + ' KB';
  async function loadDisk() {
    clearTimeout(diskPoll); S.disk.loading = true;
    try { setDisk(await api('/storage')); } catch (e) { S.disk.error = e.message; }
    S.disk.loading = false;
    if (current().kind !== 'tools' || S.tools.tool !== DISK) return;
    renderDisk(); renderToolNav();
  }
  function setDisk(d) {
    const D = S.disk, was = D.data?.job;
    D.data = d; D.error = '';
    // A new scan resets the selection to its safe worktrees.
    if (d.scannedAt !== D.scannedAt) { D.scannedAt = d.scannedAt; D.sel = new Set(d.worktrees.filter(r => r.safe).map(r => r.id)); }
    for (const id of D.sel) if (!d.worktrees.some(r => r.id === id && r.safe)) D.sel.delete(id);
    clearTimeout(diskPoll);
    if (d.job) diskPoll = setTimeout(() => { if (current().kind === 'tools' && S.tools.tool === DISK) loadDisk(); }, 1000);
    else if (was && was.kind !== 'scan') { const o = diskOutcome(was.kind, d.results); toast(o.text, o.failed.length ? 'err' : undefined); }
  }
  async function diskStart(path, body) {
    try { setDisk(await api('/storage/' + path, body)); } catch (e) { toast(e.message, 'err'); }
    renderDisk(); renderToolNav();
  }
  const diskState = r => r.error ? `<span class="err">${esc(r.error)}</span>` : [
    r.mode === 'copy' ? 'folder copy' : '', r.busy ? '<b>working</b>' : esc(r.status), r.archived ? 'archived' : '', r.hidden ? 'hidden' : '',
    r.problem ? `<span class="err">${esc(r.problem)}</span>` : '',
    !r.exists ? 'folder missing' : r.dirty == null ? '' : r.mode === 'copy' ? r.dirty ? `<span class="err">${r.dirty} not applied to the folder${r.conflicts ? `, ${r.conflicts} conflicting` : ''}</span>` : 'nothing to apply' : r.dirty ? `<span class="err">${r.dirty} uncommitted</span>` : 'clean',
    r.ahead == null ? '' : r.ahead ? `<span class="err">${r.ahead} ${r.ahead === 1 ? 'commit' : 'commits'} not in ${esc(r.base)}</span>` : r.base ? `merged into ${esc(r.base)}` : '<span class="err">project folder not on a branch</span>',
  ].filter(Boolean).join(' · ');
  const diskCount = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // Why Remove all archived keeps a scanned worktree that is not safe: OMP works in it, it could not be read, or removing
  // it would lose work (lost: one phrase per kind of work, from the companion). force: Remove anyway can take it.
  const keepReason = r => r.busy ? 'OMP is working in it' : r.error ? r.error : r.lost?.length ? 'would lose ' + r.lost.join(' and ') : r.problem || 'not safe to remove';
  // The last removal or cleanup, as one line: what went and what it freed (null freed: never measured), what was kept
  // because removing it would lose work (skipped), and what failed. Shared by the toast and the results box.
  function diskOutcome(kind, results) {
    const ok = results.filter(r => r.ok), kept = results.filter(r => r.skipped), failed = results.filter(r => !r.ok && !r.skipped);
    const measured = ok.filter(r => r.freed != null), unmeasured = ok.length - measured.length;
    const noun = results.every(r => r.orphan) ? ['folder', 'folders'] : ['worktree', 'worktrees'];
    const head = ok.length ? `${kind === 'clean' ? 'Cleaned' : 'Removed'} ${diskCount(ok.length, ...noun)}${measured.length ? ` · freed ${fmtSize(measured.reduce((n, r) => n + r.freed, 0))}` : ''}${unmeasured ? ` (${unmeasured} not measured)` : ''}` : `Nothing ${kind === 'clean' ? 'cleaned' : 'removed'}`;
    const text = [head, kept.length ? `${kept.length} kept: removing ${kept.length === 1 ? 'it' : 'them'} would lose work` : '', failed.length ? `${failed.length} failed` : ''].filter(Boolean).join(' · ');
    return { ok, kept, failed, text };
  }
  // One worktree or folder that was kept or could not go, with why and what to do next: open its session (to merge,
  // apply or commit the work), or Remove anyway, whose confirm says exactly what is lost. The title is its own line, so a
  // long or cut-off title never runs into the reason.
  const diskItem = ({ key, title, orphan, why, bytes, force }, off) => `<li><span class="disk-item-title">${orphan ? `<code>${esc(title || key)}</code>` : `<a href="#/s/${encodeURIComponent(key)}">${esc(title || key)}</a>`}</span>
    <span class="disk-item-why">${esc(why)}${bytes != null ? ` · ${fmtSize(bytes)}` : ''}</span>${orphan && !force ? '' : `<span class="disk-item-acts">${orphan ? '' : `<a class="btn sm ghost" href="#/s/${encodeURIComponent(key)}">Open session</a>`}${force ? `<button class="btn sm danger" data-disk="removeAnyway" data-key="${esc(key)}"${off}>Remove anyway…</button>` : ''}</span>`}</li>`;
  function renderDisk() {
    const el = $('#toolForm'), D = S.disk, d = D.data;
    if (!el) return;
    if (!d) { if (!D.loading && !D.error) loadDisk(); setIfChanged(el, D.error ? `<div class="msg system err"><div class="bubble">${esc(D.error)}</div></div>` : '<div class="working"><span class="spinner"></span> Loading…</div>'); return; }
    const job = d.job, off = job ? ' disabled' : '', rows = [...d.worktrees].sort((a, b) => b.bytes - a.bytes), orphans = [...d.orphans].sort((a, b) => b.bytes - a.bytes), locations = d.locations || [];
    const sum = (list, f) => list.reduce((n, r) => n + (f(r) || 0), 0), all = [...rows, ...orphans];
    const sel = rows.filter(r => D.sel.has(r.id)), safe = rows.filter(r => r.safe);
    // Remove all archived takes the safe archived worktrees plus archived ones the last scan has no row for (the companion
    // checks those when removing); the rest are kept, and listed with why before anything is clicked.
    const archived = rows.filter(r => r.archived), archGo = archived.filter(r => r.safe), archKeep = archived.filter(r => !r.safe), unscanned = d.unscanned || [];
    const archN = archGo.length + unscanned.length, out = !job && d.results.length ? diskOutcome(d.resultsOf, d.results) : null, count = diskCount;
    const keptRow = r => diskItem({ key: r.id, title: r.title, why: keepReason(r), bytes: r.bytes, force: !r.busy && !r.error && !!r.lost?.length }, off);
    const keptResult = r => diskItem({ key: r.key, title: r.title, orphan: r.orphan, why: 'Would lose ' + r.lost.join(' and '), bytes: r.bytes, force: true }, off);
    const failedResult = r => diskItem({ key: r.key, title: r.title, orphan: r.orphan, why: r.error }, off);
    const keepWhy = [[archKeep.filter(r => !r.busy && !r.error && r.lost?.length).length, 'would lose work'], [archKeep.filter(r => r.busy).length, 'in use'], [archKeep.filter(r => !r.busy && r.error).length, 'unreadable']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ');
    // A collapsible block: open as the user left it (S.disk.open, set by the toggle listener), else open by default.
    const group = (key, open, sum, body) => `<details class="disk-group" data-key="disk:${esc(key)}" data-def="${open ? 1 : 0}"${(D.open.get('disk:' + key) ?? open) ? ' open' : ''}><summary>${sum}</summary>${body}</details>`;
    const linkedTitle = r => r.linked ? ` title="${fmtSize(r.linked)} of it is hardlinked from elsewhere and is not freed"` : '';
    const byProject = [...rows.reduce((m, r) => m.set(r.project || 'No project', [...(m.get(r.project || 'No project') || []), r]), new Map())].sort((a, b) => sum(b[1], r => r.bytes) - sum(a[1], r => r.bytes));
    const worktreeRow = r => `<tr><td><input type="checkbox" data-disksel="${esc(r.id)}" aria-label="Select ${esc(r.title)}"${D.sel.has(r.id) ? ' checked' : ''}${r.safe && !job ? '' : ' disabled'}></td>
          <td><a href="#/s/${encodeURIComponent(r.id)}">${esc(r.title || r.id)}</a><div class="muted">${r.mode === 'copy' ? `<span class="tag" title="${esc('Copy of ' + (r.copyOf || 'the project folder'))}">folder copy</span> ` : ''}<code>${esc(r.branch)}</code></div></td>
          <td>${diskState(r)}</td><td class="num"${linkedTitle(r)}>${fmtSize(r.bytes)}</td><td class="num">${r.tracked == null ? '' : fmtSize(r.bytes - r.tracked)}</td>
          <td class="num"><button class="btn sm ghost" data-disk="clean" data-id="${esc(r.id)}"${off || (r.busy || !r.exists || r.error || r.mode === 'copy' ? ' disabled' : '')} title="${r.mode === 'copy' ? 'A folder copy is made without build output; remove it instead' : 'Delete only files .gitignore matches; keep the worktree and branch'}">Clean build output</button> <button class="btn sm danger" data-disk="remove" data-id="${esc(r.id)}"${off || (r.busy || r.error ? ' disabled' : '')}>Remove</button></td></tr>`;
    const locGroups = [['companion', 'Companion data'], ['omp', 'OMP']].map(([g, name]) => [g, name, locations.filter(l => l.group === g)]).filter(x => x[2].length);
    // A clearable location (PDF attachments) gets its own Clear button.
    const locRow = l => `<tr><td>${esc(l.label)}${l.cap ? `<div class="muted">capped at ${fmtSize(l.cap)}</div>` : ''}${l.clearable && !l.missing && l.bytes ? ` <button class="btn sm ghost" data-disk="clearAttachments"${off} title="Delete every stored PDF; messages keep their chips, but the files can no longer be opened">Clear</button>` : ''}</td><td><code>${esc(l.path)}</code></td><td class="num"${linkedTitle(l)}>${l.missing ? '<span class="muted">not present</span>' : fmtSize(l.bytes)}</td></tr>`;
    const total = sum(locations, l => l.bytes);
    setIfChanged(el, `<section class="set-group tool-pane"><h2>Disk space</h2>
      <p class="set-desc">Each isolated session works in its own Git worktree: a full checkout of the project plus whatever was installed or built in it (node_modules, target/…). A session in a folder without Git works in a folder copy instead (made without node_modules and build output); its changes not yet applied to the folder are counted as unapplied. Archiving or finishing a session keeps that folder, so they pile up. Measure them here, then remove the ones you are done with, or delete only their ignored build output. Measuring also sizes everything else the companion and OMP keep on disk.</p>
      <div class="disk-acts"><button class="btn sm primary" data-disk="scan"${off}>${d.scannedAt ? 'Measure again' : 'Measure worktrees'}</button>
        <span class="muted">${job ? `<span class="spinner"></span> ${job.kind === 'scan' ? 'Measuring' : job.kind === 'clean' ? 'Cleaning' : 'Removing'} ${job.done} of ${job.total}…` : d.scannedAt ? `Measured ${esc(ago(d.scannedAt))}` : 'Not measured yet: walking big worktrees can take a few minutes.'}</span></div>
      ${d.error ? `<div class="msg system err"><div class="bubble">${esc(d.error)}</div></div>` : ''}
      ${out ? `<div class="disk-outcome${out.failed.length ? ' err' : out.ok.length ? '' : ' warn'}" role="status"><p><b>${esc(out.text)}.</b></p>
        ${out.kept.length ? `<p class="muted">${out.kept.length === 1 ? 'This one has' : 'These have'} work that is not in the project yet. Open the session to merge, apply or commit what you want to keep, then remove it, or remove it anyway.</p><ul class="disk-items">${out.kept.map(keptResult).join('')}</ul>` : ''}
        ${out.failed.length ? `<ul class="disk-items err">${out.failed.map(failedResult).join('')}</ul>` : ''}</div>` : ''}
      ${all.length || locations.length ? group('overview', true, `Overview <span class="muted">${fmtSize(locations.length ? total : sum(all, r => r.bytes))}</span>`, `<div class="spend-cards">${locations.length ? `<div title="Every location under All OMP data${sum(locations, l => l.linked) ? `; ${fmtSize(sum(locations, l => l.linked))} of it is hardlinked from elsewhere` : ''}"><span>All OMP data</span><b>${fmtSize(total)}</b></div>` : ''}
        <div><span>${count(all.length, 'worktree folder', 'worktree folders')}</span><b>${fmtSize(sum(all, r => r.bytes))}</b></div>
        <div><span>Build output and untracked files</span><b>${fmtSize(sum(all, r => r.bytes - (r.tracked ?? 0)))}</b></div>
        <div title="Hardlinked files are not counted: removing one copy frees nothing"><span>Safe to remove (${safe.length})</span><b>${fmtSize(sum(safe, r => r.bytes - (r.linked || 0)))}</b></div></div>`) : ''}
      </section>
      ${locations.length ? `<section class="set-group">${group('data', true, `<h2>All OMP data</h2> <span class="muted">${count(locations.length, 'location', 'locations')} · ${fmtSize(total)}</span>`, `<p class="set-desc">Shown only. Session worktrees are removed below; OMP's own session store and blobs are cleaned with <a href="#" data-tool="gc">Storage cleanup (gc)</a>. Deleting these folders by hand can break running sessions.</p>
        ${locGroups.map(([g, name, list]) => group('data:' + g, true, `${esc(name)} <span class="muted">${fmtSize(sum(list, l => l.bytes))}</span>`, `<div class="md"><div class="table-wrap"><table><thead><tr><th>Location</th><th>Path</th><th class="num">Size</th></tr></thead><tbody>${[...list].sort((a, b) => b.bytes - a.bytes).map(locRow).join('')}</tbody></table></div></div>`)).join('')}`)}</section>` : ''}
      ${rows.length ? `<section class="set-group">${group('worktrees', true, `<h2>Session worktrees and folder copies</h2> <span class="muted">${count(rows.length, 'folder', 'folders')} · ${fmtSize(sum(rows, r => r.bytes))}</span>`, `
        <div class="disk-acts"><button class="btn sm danger" data-disk="removeSelected"${off || (sel.length ? '' : ' disabled')}>Remove selected (${sel.length}, ${fmtSize(sum(sel, r => r.bytes))})</button><button class="btn sm danger" data-disk="removeArchived"${off || (archN ? '' : ' disabled')}${archN ? '' : ` title="${archived.length ? 'Every archived worktree is kept; see the list below' : 'No archived session has a worktree'}"`}>Remove all archived (${archN}, ${fmtSize(sum(archGo, r => r.bytes))}${unscanned.length ? ' + unmeasured' : ''})</button><span class="muted">Only safe worktrees can be selected: archived, hidden or done, with nothing uncommitted and every commit already in the project's branch (a folder copy: every change applied to the folder). Others have their own Remove, which says what would be lost. Remove all archived removes only the safe archived ones and keeps the rest.${unscanned.length ? ` ${count(unscanned.length, 'archived session is', 'archived sessions are')} not measured yet; ${unscanned.length === 1 ? 'it is' : 'they are'} checked when removing and kept if removing would lose work.` : ''}</span></div>
        ${archKeep.length && !out?.kept.length ? group('kept', archKeep.length <= 3, `${count(archKeep.length, 'archived worktree', 'archived worktrees')} kept by Remove all archived <span class="muted">${esc(keepWhy)}</span>`, `<ul class="disk-items">${archKeep.map(keptRow).join('')}</ul>`) : ''}
        ${byProject.map(([name, list]) => group('project:' + name, list.some(r => r.safe || r.archived), `${esc(name)} <span class="muted">${count(list.length, 'worktree', 'worktrees')} · ${fmtSize(sum(list, r => r.bytes))}</span>`, `<div class="md"><div class="table-wrap"><table><thead><tr><th></th><th>Session</th><th>State</th><th class="num">Size</th><th class="num">Build output</th><th></th></tr></thead><tbody>
        ${list.map(worktreeRow).join('')}
        </tbody></table></div></div>`)).join('')}`)}</section>` : ''}
      ${orphans.length ? `<section class="set-group">${group('orphans', true, `<h2>Orphaned folders</h2> <span class="muted">${count(orphans.length, 'folder', 'folders')} · ${fmtSize(sum(orphans, o => o.bytes))}</span>`, `<p class="set-desc">Worktree folders no session uses: left behind when Windows held a folder during removal, or by a session that is gone. Removing one also prunes Git's record of it; its branch stays.</p>
        <div class="md"><div class="table-wrap"><table><thead><tr><th>Folder</th><th>State</th><th class="num">Size</th><th></th></tr></thead><tbody>
        ${orphans.map(o => `<tr><td><code>${esc(o.dir)}</code></td><td>${o.kind === 'removed' ? `worktree of ${esc(o.title || o.sessionId)}, already removed` : 'no session'}${o.branch ? ` · <code>${esc(o.branch)}</code>` : ''}${o.dirty ? ` · <span class="err">${o.dirty} uncommitted</span>` : ''}${o.root ? '' : ' · not part of a repository'}</td><td class="num">${fmtSize(o.bytes)}</td>
          <td class="num"><button class="btn sm danger" data-disk="removeOrphan" data-dir="${esc(o.dir)}"${off}>Remove</button></td></tr>`).join('')}
        </tbody></table></div></div>`)}</section>` : ''}`);
  }
  function diskAct(btn) {
    const d = S.disk.data, act = btn.dataset.disk, r = d?.worktrees.find(x => x.id === btn.dataset.id);
    if (act === 'scan') return diskStart('scan', {});
    if (act === 'clearAttachments') {
      const l = d?.locations?.find(x => x.key === 'data:attachments');
      if (!confirm(`Delete every stored PDF and video attachment${l?.bytes ? ` (${fmtSize(l.bytes)})` : ''}?\n\nMessages keep their PDF chips and video lines, but the files can no longer be opened, and OMP can no longer read them when a message is retried. Attachments waiting in a queued message are kept.`)) return;
      return api('/storage/clear-attachments', {}).then(r => { setDisk(r); toast(`Cleared ${r.cleared.count} ${r.cleared.count === 1 ? 'attachment' : 'attachments'} · freed ${fmtSize(r.cleared.freed)}`); renderDisk(); renderToolNav(); }, e => toast(e.message, 'err'));
    }
    if (act === 'removeSelected') {
      const sel = d.worktrees.filter(x => S.disk.sel.has(x.id));
      if (!sel.length || !confirm(`Remove ${sel.length === 1 ? '1 worktree' : `${sel.length} worktrees`} (${fmtSize(sel.reduce((n, x) => n + x.bytes, 0))}) and ${sel.length === 1 ? 'its omp-web/ branch' : 'their omp-web/ branches'}?\n\n${sel.length === 1 ? 'It has' : 'Each has'} nothing uncommitted and every commit is already in its project's branch. ${sel.length === 1 ? 'The session leaves the panel; its transcript stays' : 'The sessions leave the panel; their transcripts stay'} in OMP history.`)) return;
      return diskStart('remove', { sessions: sel.map(x => x.id) });
    }
    if (act === 'removeArchived') {
      const arch = d.worktrees.filter(x => x.archived), go = arch.filter(x => x.safe), keep = arch.filter(x => !x.safe), un = d.unscanned || [], n = go.length + un.length;
      const kept = keep.slice(0, 8).map(x => `• ${x.title || x.id}: ${keepReason(x)}`).concat(keep.length > 8 ? [`• and ${keep.length - 8} more`] : []);
      if (!n || !confirm(`Remove ${diskCount(n, 'archived worktree', 'archived worktrees')}${go.length ? ` (${fmtSize(go.reduce((s, x) => s + x.bytes, 0))}${un.length ? ' + unmeasured' : ''})` : ''} and ${n === 1 ? 'its omp-web/ branch' : 'their omp-web/ branches'}?\n\n${go.length ? `${go.length === 1 ? 'It has' : `${go.length === n ? 'Each has' : `${go.length} of them have`}`} nothing uncommitted and every commit already in its project's branch.` : ''}${un.length ? ` ${diskCount(un.length, 'archived session was', 'archived sessions were')} archived since the last measure: each is checked first and kept if removing it would lose work.` : ''}${keep.length ? `\n\nKept (${keep.length}):\n${kept.join('\n')}` : ''}\n\n${n === 1 ? 'The session leaves the panel; its transcript stays' : 'The sessions leave the panel; their transcripts stay'} in OMP history.`)) return;
      return diskStart('remove', { archived: true });
    }
    if (act === 'removeAnyway') {
      // From a kept result (fresh from the removal) or a kept scan row: what removing it anyway loses, said exactly.
      const key = btn.dataset.key, x = d.results.find(y => y.skipped && y.key === key), row = d.worktrees.find(y => y.id === key);
      const lost = x?.lost || row?.lost || [], orphan = !!x?.orphan, copy = x ? !!x.copy : row?.mode === 'copy', branch = x?.branch || row?.branch, bytes = x?.bytes ?? row?.bytes;
      if (!lost.length) return;
      const size = bytes != null ? ` (${fmtSize(bytes)})` : '';
      if (!confirm(orphan ? `Delete the folder ${key}${size} anyway?\n\nThis loses ${lost.join(' and ')}. Its branch stays.` : `Remove ${x?.title || row?.title || key} anyway?\n\nThis deletes ${copy ? `its folder copy${size}` : `its worktree folder${size} and branch ${branch}`} and loses ${lost.join(' and ')}.${copy ? ' The project folder is not touched.' : ' Commits survive only if they were pushed somewhere else.'}\n\nThe session leaves the panel; its transcript stays in OMP history.`)) return;
      return diskStart('remove', orphan ? { orphans: [key], confirm: true } : { sessions: [key], confirm: true });
    }
    if (act === 'remove' && r) {
      const loses = r.dirty || r.ahead || !r.base || r.problem;
      if (!confirm(`Delete the worktree folder (${fmtSize(r.bytes)}) and branch ${r.branch}?${r.ahead ? `\n\n${r.ahead} ${r.ahead === 1 ? 'commit is' : 'commits are'} not in ${r.base} and will be lost unless pushed.` : ''}${r.problem ? `\n\n${r.problem} Any commits not in the project branch and any uncommitted changes in it will be lost.` : r.base ? '' : '\n\nThe project folder is not on a branch, so whether its commits were merged is unknown; they will be lost unless pushed.'}${r.dirty ? `\n\n${r.dirty} uncommitted ${r.dirty === 1 ? 'change' : 'changes'} will be lost.` : ''}\n\nThe session leaves the panel; its transcript stays in OMP history.`)) return;
      return diskStart('remove', { sessions: [r.id], confirm: !!loses });
    }
    if (act === 'clean' && r) {
      if (!confirm(`Delete every file .gitignore matches in this worktree (${fmtSize(r.bytes - (r.tracked ?? 0))} of build output and untracked files): dependencies and build output, but also ignored local files such as .env?\n\nTracked files, untracked work, the folder and branch ${r.branch} stay. Rebuilding there reinstalls what it needs.`)) return;
      return diskStart('clean', { sessions: [r.id] });
    }
    if (act === 'removeOrphan') {
      const o = d.orphans.find(x => x.dir === btn.dataset.dir);
      if (!o || !confirm(`Delete the folder ${o.dir} (${fmtSize(o.bytes)})?${o.dirty ? `\n\n${o.dirty} uncommitted ${o.dirty === 1 ? 'change' : 'changes'} in it will be lost.` : ''}${o.branch ? `\n\nBranch ${o.branch} stays.` : ''}`)) return;
      return diskStart('remove', { orphans: [o.dir], confirm: !!o.dirty });
    }
  }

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
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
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

  // ---------- screen ----------
  // The screen of the PC running the companion, live, with mouse, keyboard and touch sent back to it. Windows only, and off until
  // allowed on the PC itself (tray item or OMP_WEB_SCREEN=1). Frames arrive over a WebSocket as JPEG patches of the area that
  // changed; each drawn frame is acked and the PC sends the next only then, so a slow link gets fewer frames instead of a backlog.
  // The socket opens with a single-use ticket bought with the token: browsers can't send the Authorization header on a WebSocket.
  // Input never fails silently: the PC reports the window keys go to (focus), and every press Windows dropped (dropped): a
  // window running as administrator or a protected app (an antivirus prompt) refuses input from normal apps, and the lock,
  // sign-in and administrator-prompt screens (desktop) refuse it from everyone. The banner over the picture says so and offers
  // what Windows still allows (switching to or minimizing another window); control comes back by itself when it goes.
  const SCREEN_QUALITY = { auto: 'Auto quality', sharp: 'Sharp', fast: 'Fast' };
  const SCREEN_MODS = { ctrl: ['ControlLeft', 'Ctrl'], alt: ['AltLeft', 'Alt'], shift: ['ShiftLeft', 'Shift'], win: ['MetaLeft', 'Win'] };
  // Keys a soft keyboard sends as keydown instead of text; everything else arrives through the hidden field's input events.
  const SCREEN_NAMED = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1))]);
  const SCREEN_TYPE = '\u00a0'; // the hidden field always holds this, so Backspace on an "empty" soft keyboard still has something to delete
  // Every shortcut the Keys row can carry: id → [label, key code, modifiers, group]. The browser on a phone has none of these keys.
  const SCREEN_CATALOG = {
    copy: ['Copy', 'KeyC', ['ctrl'], 'Editing'], paste: ['Paste', 'KeyV', ['ctrl'], 'Editing'], cut: ['Cut', 'KeyX', ['ctrl'], 'Editing'],
    undo: ['Undo', 'KeyZ', ['ctrl'], 'Editing'], redo: ['Redo', 'KeyY', ['ctrl'], 'Editing'], selectAll: ['Select all', 'KeyA', ['ctrl'], 'Editing'],
    save: ['Save', 'KeyS', ['ctrl'], 'Editing'], find: ['Find', 'KeyF', ['ctrl'], 'Editing'], refresh: ['Refresh', 'F5', [], 'Editing'],
    newTab: ['New tab', 'KeyT', ['ctrl'], 'Editing'], closeTab: ['Close tab', 'KeyW', ['ctrl'], 'Editing'], zoomIn: ['Zoom in', 'Equal', ['ctrl'], 'Editing'], zoomOut: ['Zoom out', 'Minus', ['ctrl'], 'Editing'],
    switchApp: ['Switch app', 'Tab', ['alt'], 'Windows'], desktop: ['Desktop', 'KeyD', ['win'], 'Windows'], close: ['Close', 'F4', ['alt'], 'Windows'],
    taskManager: ['Task Manager', 'Escape', ['ctrl', 'shift'], 'Windows'], start: ['Start', 'MetaLeft', [], 'Windows'], taskView: ['Task view', 'Tab', ['win'], 'Windows'],
    run: ['Run', 'KeyR', ['win'], 'Windows'], explorer: ['Files', 'KeyE', ['win'], 'Windows'], settings: ['Settings', 'KeyI', ['win'], 'Windows'],
    snapLeft: ['Snap left', 'ArrowLeft', ['win'], 'Windows'], snapRight: ['Snap right', 'ArrowRight', ['win'], 'Windows'], maximize: ['Maximize', 'ArrowUp', ['win'], 'Windows'],
    minimize: ['Minimize', 'ArrowDown', ['win'], 'Windows'], snip: ['Screenshot', 'KeyS', ['win', 'shift'], 'Windows'], emoji: ['Emoji', 'Period', ['win'], 'Windows'],
    clipHistory: ['Clipboard history', 'KeyV', ['win'], 'Windows'], notifications: ['Notifications', 'KeyN', ['win'], 'Windows'],
    printScreen: ['PrtSc', 'PrintScreen', [], 'Keys'], insert: ['Ins', 'Insert', [], 'Keys'], space: ['Space', 'Space', [], 'Keys'], contextMenu: ['Menu key', 'ContextMenu', [], 'Keys'],
    volDown: ['Volume −', 'AudioVolumeDown', [], 'Keys'], volUp: ['Volume +', 'AudioVolumeUp', [], 'Keys'], mute: ['Mute', 'AudioVolumeMute', [], 'Keys'], playPause: ['Play/Pause', 'MediaPlayPause', [], 'Keys'],
  };
  // The Keys row's shortcuts until the user picks their own (✎): the eleven it always had.
  const SCREEN_KEYSET = ['copy', 'paste', 'cut', 'undo', 'selectAll', 'save', 'find', 'switchApp', 'desktop', 'close', 'taskManager'];
  const SCREEN_PREFS = ['quality', 'monitor', 'viewOnly', 'trackpad', 'keys', 'keyset', 'follow', 'loupe', 'clipAuto', 'hintSeen'];
  // Plain words for why the PC dropped input (helper reasons) and what each touch gesture does in each mode.
  const SCREEN_WHY = {
    elevated: 'It runs as administrator, and Windows doesn\'t let normal apps (like this remote control) send it taps or keys.',
    protected: 'It\'s a protected app, such as security software, and Windows doesn\'t let other apps send it taps or keys.',
  };
  const SCREEN_WHAT = { key: 'key press', typing: 'typing', click: 'tap', 'right-click': 'right-click', 'middle-click': 'middle click', scroll: 'scroll' };
  const SCREEN_GESTURES = {
    direct: [['Tap', 'Click where you tap. Tap twice to double-click.'], ['Touch and hold', 'Right-click (the ring fills, then it clicks).'], ['Drag one finger', 'Drag and select (or scroll, with ↕ Scroll on).'],
      ['Two-finger tap', 'Right-click.'], ['Two-finger drag', 'Scroll. While zoomed in, it moves the picture.'], ['Pinch', 'Zoom in and out.'], ['Three-finger tap', 'Show or hide the keyboard.']],
    trackpad: [['Drag one finger', 'Move the pointer, faster the faster you move.'], ['Tap', 'Click where the pointer is. Tap twice to double-click.'], ['Tap, then touch and drag', 'Drag and select.'],
      ['Touch and hold', 'Right-click.'], ['Two-finger tap', 'Right-click.'], ['Two-finger drag', 'Scroll.'], ['Pinch', 'Zoom in and out.'], ['Three-finger tap', 'Show or hide the keyboard.']],
  };
  // cursor: Trackpad mode's pointer, 0..1 across the picture. max: in-page full screen where the browser has no element full screen.
  // minScale: how far pinching out may go; below 1 only on landscape phones, where scale 1 fills the width.
  // desk/focus/pc: what the PC reports about its desktop, the window keys go to and its cursor (and caret). rtt/lastPong: the
  // connection-quality indicator. panel: the sheet open over the picture (help, clip, windows, keys).
  S.screen = { info: null, error: '', state: 'idle', note: '', monitors: [], current: -1, mods: new Set(), held: new Set(), scale: 1, minScale: 1, left: 0, top: 0, w: 0, h: 0, drawn: false, retries: 0, reconnecting: 0, fps: 0, kbps: 0, frames: 0, bytes: 0, unacked: 0, scroll: false, sentWidth: 0,
    quality: 'auto', monitor: -1, viewOnly: false, trackpad: false, keys: false, keyset: [...SCREEN_KEYSET], follow: true, loupe: true, clipAuto: false, hintSeen: false, fn: false, more: false, max: false, cursor: { x: 0.5, y: 0.5 },
    desk: 'normal', focus: null, hideBlock: 0, pc: null, findPending: false, rtt: 0, lastPong: 0, stale: false, panel: '', windows: null, clipIn: null, clipOut: '', clipBusy: false, touching: false };
  try {
    const p = JSON.parse(localStorage.getItem('omp-screen') || '{}');
    if (Object.hasOwn(SCREEN_QUALITY, p.quality)) S.screen.quality = p.quality;
    if (Number.isInteger(p.monitor)) S.screen.monitor = p.monitor;
    for (const k of ['viewOnly', 'trackpad', 'keys', 'clipAuto', 'hintSeen']) S.screen[k] = p[k] === true;
    for (const k of ['follow', 'loupe']) if (typeof p[k] === 'boolean') S.screen[k] = p[k];
    if (Array.isArray(p.keyset)) S.screen.keyset = [...new Set(p.keyset.filter(id => typeof id === 'string' && Object.hasOwn(SCREEN_CATALOG, id)))];
  } catch {}
  const saveScreenPrefs = () => { try { localStorage.setItem('omp-screen', JSON.stringify(Object.fromEntries(SCREEN_PREFS.map(k => [k, S.screen[k]])))); } catch {} };
  let screenWs = null, screenRetry, screenInfoPoll, screenStats, screenPing, screenPingId = 0, screenPings = new Map(), screenResize, screenWake = null, screenDraw = Promise.resolve(), screenMove = null, screenWheel = { dx: 0, dy: 0, queued: false }, screenTypePrev = SCREEN_TYPE, screenKbOpen = false, screenDropAt = 0;
  const screenInput = () => S.screen.state === 'live' && !S.screen.viewOnly;
  const screenTouchUi = () => matchMedia('(pointer: coarse)').matches;
  const screenBuzz = p => { try { navigator.vibrate?.(p); } catch {} };
  // Input is dropped in view-only mode; acks, config, refresh, pings and the reports the picture needs keep coming.
  function screenSend(m) {
    if (screenWs?.readyState !== 1 || (S.screen.viewOnly && !['ack', 'config', 'refresh', 'ping', 'caret', 'release'].includes(m.t))) return;
    screenWs.send(JSON.stringify(m));
  }
  function buildScreen() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><h1>Screen</h1><div class="meta" id="screenMeta"></div></div><div class="actions" id="screenActs"></div></div>
      <div class="screen-view" id="screenView">
        <div class="screen-bar" id="screenBar" hidden></div>
        <div class="screen-stage" id="screenStage"><canvas id="screenCanvas" tabindex="0" hidden aria-label="The PC's screen. Click it to control the mouse; keys pressed here go to the PC."></canvas>
          <div class="screen-cursor" id="screenCursor" hidden></div><div class="screen-ring" id="screenRing"></div>
          <canvas class="screen-loupe" id="screenLoupe" hidden aria-hidden="true"></canvas>
          <div class="screen-block" id="screenBlock" role="alert" hidden></div>
          <div class="screen-note" id="screenNote" role="status" hidden></div><div class="screen-msg" id="screenMsg"></div></div>
        <div class="screen-panel" id="screenPanel" role="dialog" aria-modal="false" hidden></div>
        <textarea id="screenType" class="screen-type" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Type on the PC"></textarea>
      </div>`;
    wireScreen();
    renderScreen();
    loadScreenInfo();
  }
  // `connect`: connect as soon as it's allowed (opening the page is the intent); false only reports why it isn't.
  async function loadScreenInfo(connect = true) {
    clearTimeout(screenInfoPoll);
    try { S.screen.info = await api('/screen'); S.screen.error = ''; }
    catch (e) { S.screen.error = e.message === 'The companion is not reachable.' ? 'Can\'t reach the PC. It may be asleep, shut down or off the network. Check it\'s on and connected, then try again.' : e.message; }
    if (current().kind !== 'screen') return;
    const info = S.screen.info;
    if (info?.enabled && connect && S.screen.state === 'idle') return screenConnect();
    // Off: check again every few seconds, so turning it on at the PC connects the phone without a tap.
    if (info?.supported && !info.enabled) screenInfoPoll = setTimeout(() => { if (current().kind === 'screen' && !document.hidden) loadScreenInfo(); }, 4000);
    renderScreen();
  }
  async function screenConnect() {
    const sc = S.screen;
    screenDisconnect();
    Object.assign(sc, { state: 'connecting', error: '', note: '', code: 0, w: 0, h: 0, drawn: false, scale: 1, unacked: 0, frames: 0, bytes: 0, fps: 0, kbps: 0, desk: 'normal', focus: null, pc: null, rtt: 0, stale: false, windows: null });
    renderScreen();
    let ticket;
    try { ({ ticket } = await api('/screen/ticket', {})); }
    catch (e) {
      if (current().kind !== 'screen' || sc.state !== 'connecting') return;
      Object.assign(sc, { state: 'error', reconnecting: 0, error: e.message === 'The companion is not reachable.' ? 'Can\'t reach the PC. It may be asleep, shut down or off the network.' : e.message });
      return loadScreenInfo(false);
    }
    if (current().kind !== 'screen' || sc.state !== 'connecting') return;
    const ws = screenWs = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/screen/ws`, 'omp-screen.' + ticket);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      if (screenWs !== ws) return;
      sc.state = 'live'; sc.retries = 0; sc.reconnecting = 0; sc.lastPong = Date.now();
      screenConfig();
      screenSend({ t: 'caret', on: sc.follow });
      if (sc.clipAuto && !sc.viewOnly) screenSend({ t: 'clipboard', op: 'watch', on: true });
      screenStats = setInterval(screenTick, 1000);
      screenPing = setInterval(screenPingTick, 2000);
      screenPingTick();
      screenKeepAwake();
      renderScreen();
      $('#screenCanvas')?.focus({ preventScroll: true });
    };
    ws.onmessage = e => { if (screenWs === ws) screenMessage(e); };
    ws.onclose = e => {
      if (screenWs !== ws) return;
      screenWs = null; clearInterval(screenStats); clearInterval(screenPing); screenPings.clear(); sc.held.clear(); sc.mods.clear(); screenSleep();
      const off = e.code === 4002, taken = e.code === 4001;
      sc.code = e.code;
      Object.assign(sc, { state: off ? 'idle' : 'error', reconnecting: 0, panel: '', error: off ? '' : e.reason || (sc.drawn ? 'The connection to the PC was lost.' : 'Could not connect to the PC\'s screen.') });
      // Dropped links (Wi-Fi hop, the companion changing its network access) retry a few times; another device taking over,
      // a capture failure (1011) or sharing being turned off don't.
      if (!off && !taken && e.code !== 1011 && sc.retries < 5 && current().kind === 'screen' && !document.hidden) {
        sc.retries++; sc.reconnecting = sc.retries;
        screenRetry = setTimeout(() => { if (current().kind === 'screen' && sc.state === 'error') screenConnect(); }, 1500 * sc.retries);
      } else if (!off && !taken && e.code !== 1011 && sc.retries >= 5) sc.error = 'Can\'t reach the PC anymore. It may have gone to sleep, been shut down or lost its network.';
      if (off) return loadScreenInfo(false);
      renderScreen();
    };
  }
  function screenDisconnect() {
    clearTimeout(screenRetry); clearInterval(screenStats); clearInterval(screenPing); screenPings.clear();
    const ws = screenWs; screenWs = null;
    // The companion releases held keys and buttons when the viewer goes; this says so first, in case the close is lost.
    if (ws?.readyState === 1) ws.send('{"t":"release"}');
    ws?.close(1000);
    S.screen.held.clear(); S.screen.mods.clear(); S.screen.state = 'idle'; S.screen.reconnecting = 0; S.screen.panel = '';
    screenSleep();
  }
  function leaveScreen() {
    if (!S.screen) return;
    screenDisconnect(); clearTimeout(screenInfoPoll); clearTimeout(screenResize);
    if (document.fullscreenElement?.id === 'screenView') document.exitFullscreen?.().catch(() => {});
    S.screen.max = false;
  }
  // The phone's screen stays on while the picture is live (Screen Wake Lock); the browser drops the lock when the tab hides.
  async function screenKeepAwake() {
    if (screenWake || document.hidden || S.screen.state !== 'live' || !navigator.wakeLock?.request) return;
    try { screenWake = await navigator.wakeLock.request('screen'); screenWake.addEventListener?.('release', () => { screenWake = null; }); } catch { screenWake = null; }
    if (S.screen.state !== 'live') screenSleep();
  }
  function screenSleep() { const w = screenWake; screenWake = null; w?.release?.().catch(() => {}); }
  // Auto sizes the picture to this display's pixels (the PC never sends more than its own resolution).
  function screenConfig() {
    const sc = S.screen, stage = $('#screenStage');
    const width = sc.quality === 'sharp' ? 7680 : sc.quality === 'fast' ? 960 : Math.max(640, Math.min(1920, Math.round((stage?.clientWidth || 1280) * (devicePixelRatio || 1))));
    sc.sentWidth = width;
    screenSend({ t: 'config', monitor: sc.monitor, width, quality: sc.quality === 'sharp' ? 80 : sc.quality === 'fast' ? 40 : 60 });
  }
  // Every 2 s: a ping the companion answers (round-trip time for the quality indicator) and the helper takes as a sign of
  // life; without pings for 5 s it lets go of every held key and button by itself (phone locked, network gone).
  function screenPingTick() {
    const sc = S.screen, id = ++screenPingId, now = Date.now();
    screenPings.set(id, now);
    for (const [k, t] of screenPings) if (now - t > 20000) screenPings.delete(k);
    screenSend({ t: 'ping', id });
    const stale = sc.state === 'live' && now - sc.lastPong > 5000;
    if (stale !== sc.stale) { sc.stale = stale; renderScreenBlock(); renderScreenMeta(); }
  }
  // Connection quality as people say it: bars and a word, from the round trip (and no answer at all for 5 s).
  function screenQuality() {
    const sc = S.screen;
    if (sc.stale) return [0, 'Not responding'];
    if (!sc.rtt) return [3, 'Checking'];
    return sc.rtt < 90 ? [4, 'Excellent'] : sc.rtt < 200 ? [3, 'Good'] : sc.rtt < 450 ? [2, 'Fair'] : [1, 'Poor'];
  }
  function screenQualityHtml() {
    const [n, word] = screenQuality(), rtt = S.screen.rtt && !S.screen.stale ? ` · ${S.screen.rtt} ms` : '';
    return `<span class="screen-q q${n}" role="img" aria-label="Connection: ${word}${rtt}" title="Connection: ${word}${rtt}"><i></i><i></i><i></i><i></i><b>${word}</b></span>`;
  }
  const screenImage = blob => typeof createImageBitmap === 'function' ? createImageBitmap(blob) : new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad frame')); };
    img.src = url;
  });
  // Binary frame: [1][u16 LE x, y, w, h, frameWidth, frameHeight][JPEG of that patch]. Text: the helper's reports (see
  // screen-helper.mjs) and the companion's pong. Patches decode in order on one chain; a hidden tab stops acking, so the PC
  // stops sending until it's visible again.
  function screenMessage(e) {
    const sc = S.screen;
    if (typeof e.data === 'string') {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'monitors' && Array.isArray(m.list)) {
        const moved = sc.current !== m.current;
        sc.monitors = m.list; sc.current = m.current;
        if (moved) sc.cursor = { x: 0.5, y: 0.5 };
        renderScreenBar();
      }
      else if (m.t === 'status') { sc.note = String(m.text || ''); renderScreen(); }
      else if (m.t === 'pong') {
        const at = screenPings.get(m.id);
        screenPings.delete(m.id);
        sc.lastPong = Date.now();
        if (at) sc.rtt = Math.round(sc.rtt ? sc.rtt * 0.6 + (Date.now() - at) * 0.4 : Date.now() - at);
        if (sc.stale) { sc.stale = false; renderScreenBlock(); }
        renderScreenMeta();
      }
      else if (m.t === 'desktop') {
        const was = sc.desk; sc.desk = ['normal', 'locked', 'secure', 'saver'].includes(m.state) ? m.state : 'normal';
        if (was !== 'normal' && sc.desk === 'normal') { toast('The PC is back. You can control it again.'); screenBuzz(20); screenSend({ t: 'refresh' }); }
        renderScreenBlock();
      }
      else if (m.t === 'focus') {
        const was = sc.focus?.blocked;
        sc.focus = m.id ? m : null;
        if (was && !sc.focus?.blocked && sc.desk === 'normal') { toast('Control is back: the window in front accepts taps and keys again.'); screenBuzz(20); }
        if (sc.focus?.id !== sc.hideBlock) sc.hideBlock = 0;
        renderScreenBlock();
      }
      else if (m.t === 'dropped') screenDropped(m);
      else if (m.t === 'cursor') screenPcCursor(m);
      else if (m.t === 'clipboard') screenClipboard(m);
      else if (m.t === 'windows' && Array.isArray(m.list)) { sc.windows = m.list; if (sc.panel === 'windows') renderScreenPanel(); }
      else if (m.t === 'window') { toast(String(m.text || ''), m.ok ? '' : 'err'); if (sc.panel === 'windows') screenSend({ t: 'windows' }); }
      return;
    }
    if (!(e.data instanceof ArrayBuffer) || e.data.byteLength < 14) return;
    const d = new DataView(e.data);
    if (d.getUint8(0) !== 1) return;
    const [x, y, , , fw, fh] = [0, 1, 2, 3, 4, 5].map(i => d.getUint16(1 + i * 2, true));
    const blob = new Blob([new Uint8Array(e.data, 13)], { type: 'image/jpeg' });
    sc.frames++; sc.bytes += e.data.byteLength;
    screenDraw = screenDraw.then(() => screenImage(blob)).then(img => {
      const c = $('#screenCanvas');
      if (!c) return;
      if (c.width !== fw || c.height !== fh || sc.w !== fw) { c.width = fw; c.height = fh; sc.w = fw; sc.h = fh; layoutScreen(); }
      c.getContext('2d').drawImage(img, x, y);
      img.close?.();
      if (!sc.drawn) {
        sc.drawn = true;
        // The gestures, once, the first time a touch screen gets a picture.
        if (screenTouchUi() && !sc.hintSeen && !sc.viewOnly) sc.panel = 'help';
        renderScreen();
      }
    }).catch(() => {}).then(() => { if (document.hidden) sc.unacked++; else screenSend({ t: 'ack' }); });
  }
  // A press the PC dropped: said at once, in words, with a buzz; one notice per couple of seconds while taps keep coming.
  function screenDropped(m) {
    const sc = S.screen, now = Date.now(), what = SCREEN_WHAT[m.what] || 'input', who = m.app || m.title || 'The window in front';
    renderScreenBlock();
    if (now - screenDropAt < 2500) return;
    screenDropAt = now;
    screenBuzz([30, 40, 30]);
    const text = m.reason === 'locked' ? `Your ${what} didn't reach the PC: it's locked. Unlock it at the PC.`
      : m.reason === 'secure' ? `Your ${what} didn't reach the PC: Windows is showing a protected screen (an administrator prompt or sign-in). Answer it at the PC.`
      : m.reason === 'refused' ? `Windows refused your ${what}${m.detail ? ` (${m.detail.replace(/\.$/, '')})` : ''}. Try again in a moment.`
      : `Your ${what} didn't reach ${who}: it doesn't accept remote control.`;
    toast(text, 'err', m.reason === 'elevated' || m.reason === 'protected' ? { label: 'Switch window', run: () => openScreenPanel('windows') } : undefined);
    if (!sc.focus?.blocked && (m.reason === 'elevated' || m.reason === 'protected') && m.id) { sc.focus = { id: m.id, app: m.app, title: m.title, blocked: true, reason: m.reason }; sc.hideBlock = 0; renderScreenBlock(); }
  }
  // The PC's cursor and caret, 0..1 across the shared monitor: the zoomed view follows them (the caret while typing), and
  // Find cursor pans to it, switching to the monitor it's on.
  function screenPcCursor(m) {
    const sc = S.screen, prev = sc.pc;
    sc.pc = m;
    if (sc.findPending && m.on) { sc.findPending = false; findScreenCursor(); return; }
    if (!sc.follow || sc.touching || sc.scale <= 1.01 || !screenOverflows()) return;
    const caretMoved = m.cx !== undefined && (prev?.cx !== m.cx || prev?.cy !== m.cy), cursorMoved = m.on && (prev?.x !== m.x || prev?.y !== m.y);
    if (caretMoved) panScreenTo(m.cx, m.cy, false);
    else if (cursorMoved && !sc.trackpad) panScreenTo(m.x, m.y, false);
  }
  // Keeps a picture point (0..1) in view: centred when `center`, otherwise only once it nears the edge.
  function panScreenTo(x, y, center) {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c || !sc.w) return;
    const W = stage.clientWidth, H = stage.clientHeight, px = sc.left + x * c.offsetWidth, py = sc.top + y * c.offsetHeight, mx = W * 0.18, my = H * 0.18;
    if (center || px < mx || px > W - mx) sc.left += W / 2 - px;
    if (center || py < my || py > H - my) sc.top += H / 2 - py;
    layoutScreen();
  }
  function findScreenCursor() {
    const sc = S.screen, pc = sc.pc;
    if (!pc) { toast('Waiting for the PC to report its cursor…'); return; }
    if (!pc.on && pc.m >= 0 && pc.m !== sc.current) {
      sc.monitor = pc.m; sc.findPending = true; saveScreenPrefs(); screenConfig();
      toast(`The cursor is on display ${pc.m + 1}; switching to it.`);
      return;
    }
    if (!pc.on) { toast('The cursor isn\'t on any display right now.'); return; }
    const stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c) return;
    if (sc.scale < 1.99) zoomScreen(2 / sc.scale, sc.left + pc.x * c.offsetWidth, sc.top + pc.y * c.offsetHeight);
    panScreenTo(pc.x, pc.y, true);
    if (sc.trackpad) { sc.cursor = { x: pc.x, y: pc.y }; placeScreenCursor(); }
    const r = c.getBoundingClientRect();
    screenRing(r.left + pc.x * r.width, r.top + pc.y * r.height, 'find');
    screenBuzz(12);
  }
  function screenTick() {
    const sc = S.screen;
    sc.fps = sc.frames; sc.kbps = Math.round(sc.bytes / 1024); sc.frames = sc.bytes = 0;
    renderScreenMeta();
  }
  // Fit the picture in the stage, then apply pinch zoom (scale) and pan (left/top); panning stops at the picture's edges.
  // Landscape phones fill the stage's width instead of leaving black bars beside the picture, as long as that cuts off at most
  // about a quarter of it (a 16:9 or 16:10 PC screen fills it; 4:3 or a portrait display stops short): the cut strip is a pan
  // away, and pinching out (down to minScale) shows the whole picture.
  function layoutScreen() {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c || !sc.w) return;
    const W = stage.clientWidth, H = stage.clientHeight, whole = Math.min(W / sc.w, H / sc.h), fit = screenLandscape() ? Math.min(W / sc.w, whole * 1.3) : whole;
    sc.minScale = Math.min(1, whole / fit);
    if (sc.scale < sc.minScale) { sc.scale = sc.minScale; renderScreenBar(); }
    const w = sc.w * fit * sc.scale, h = sc.h * fit * sc.scale, fresh = sc.scale === 1;
    // At the fill size, a picture that has just outgrown the stage starts centred, so neither the taskbar nor the title bars are cut off whole.
    const place = (v, size, view, was) => size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, fresh && was <= view + 1 ? (view - size) / 2 : v));
    sc.left = place(sc.left, w, W, c.offsetWidth); sc.top = place(sc.top, h, H, c.offsetHeight);
    c.style.cssText = `width:${w}px;height:${h}px;left:${sc.left}px;top:${sc.top}px`;
    placeScreenCursor();
  }
  const screenLandscape = () => matchMedia('(pointer: coarse) and (max-height: 500px)').matches;
  // The picture is bigger than the stage: zoomed in, or filling a landscape phone's width.
  function screenOverflows() {
    const stage = $('#screenStage'), c = $('#screenCanvas');
    return Boolean(stage && c && (c.offsetWidth > stage.clientWidth + 1 || c.offsetHeight > stage.clientHeight + 1));
  }
  // Trackpad mode draws its pointer on the picture right away; the PC's own cursor in the stream follows a frame later.
  function placeScreenCursor() {
    const sc = S.screen, el = $('#screenCursor'), c = $('#screenCanvas');
    if (!el || !c) return;
    el.hidden = !(sc.trackpad && screenInput() && sc.w && screenTouchUi());
    if (!el.hidden) el.style.cssText = `left:${sc.left + sc.cursor.x * c.offsetWidth}px;top:${sc.top + sc.cursor.y * c.offsetHeight}px`;
  }
  // While the picture is bigger than the stage, the view scrolls along when the Trackpad pointer nears its edge, so the pointer never leaves sight.
  function followScreenCursor() {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!screenOverflows()) return placeScreenCursor();
    const m = 40, x = sc.left + sc.cursor.x * c.offsetWidth, y = sc.top + sc.cursor.y * c.offsetHeight;
    sc.left += Math.max(0, m - x) - Math.max(0, x - (stage.clientWidth - m));
    sc.top += Math.max(0, m - y) - Math.max(0, y - (stage.clientHeight - m));
    layoutScreen();
  }
  // Feedback at a stage point given in client coordinates: "hold" fills while a long press counts down, "tap" flashes a click,
  // "find" pulses where the PC's cursor is.
  function screenRing(x, y, kind) {
    const el = $('#screenRing'), r = $('#screenStage')?.getBoundingClientRect();
    if (!el || !r) return;
    el.className = 'screen-ring';
    if (!kind) return;
    void el.offsetWidth; // restart the animation
    el.style.cssText = `left:${x - r.left}px;top:${y - r.top}px`;
    el.className = 'screen-ring ' + kind;
  }
  // The magnifier: what's under the finger (or the Trackpad pointer), three times larger, above it, with a crosshair on the
  // exact pixel that will be clicked. Drawn from the picture already on the phone, so it costs no extra frames.
  function screenLoupe(x, y) {
    const el = $('#screenLoupe'), c = $('#screenCanvas'), stage = $('#screenStage');
    if (!el || !c || !stage) return;
    if (x === undefined || !S.screen.loupe || !S.screen.w) { el.hidden = true; return; }
    const r = c.getBoundingClientRect(), sr = stage.getBoundingClientRect(), size = 128, zoom = 3, dpr = devicePixelRatio || 1;
    if (el.width !== size * dpr) { el.width = el.height = size * dpr; }
    const k = c.width / r.width, src = size / zoom * k, sx = (x - r.left) * k - src / 2, sy = (y - r.top) * k - src / 2;
    const g = el.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, el.width, el.height);
    g.imageSmoothingEnabled = false;
    // Only the part inside the picture: Safari draws nothing for a source rectangle that reaches past the edge.
    const x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(c.width, sx + src), y1 = Math.min(c.height, sy + src), s = el.width / src;
    if (x1 > x0 && y1 > y0) g.drawImage(c, x0, y0, x1 - x0, y1 - y0, (x0 - sx) * s, (y0 - sy) * s, (x1 - x0) * s, (y1 - y0) * s);
    // The crosshair: the exact pixel a click goes to.
    const mid = el.width / 2, arm = 10 * dpr;
    g.strokeStyle = '#000c'; g.lineWidth = 3 * dpr;
    g.beginPath(); g.moveTo(mid - arm, mid); g.lineTo(mid + arm, mid); g.moveTo(mid, mid - arm); g.lineTo(mid, mid + arm); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, dpr); g.stroke();
    let lx = x - sr.left - size / 2, ly = y - sr.top - size - 48;
    if (ly < 4) ly = y - sr.top + 48;
    lx = Math.max(4, Math.min(sr.width - size - 4, lx));
    el.style.cssText = `left:${lx}px;top:${Math.min(sr.height - size - 4, ly)}px`;
    el.hidden = false;
  }
  // The Trackpad pointer in client coordinates, for feedback drawn where it clicks.
  function screenCursorClient() {
    const r = $('#screenCanvas').getBoundingClientRect(), p = S.screen.cursor;
    return [r.left + p.x * r.width, r.top + p.y * r.height];
  }
  function zoomScreen(factor, px, py) {
    // The toolbar shows Fit while zoomed in and Fill while zoomed out below the fill size; redraw it when that changes.
    const sc = S.screen, side = z => z > 1.01 ? 1 : z < 0.99 ? -1 : 0, s = Math.min(8, Math.max(sc.minScale, sc.scale * factor)), k = s / sc.scale, was = side(sc.scale);
    sc.left = px - (px - sc.left) * k; sc.top = py - (py - sc.top) * k; sc.scale = s;
    layoutScreen();
    if (was !== side(s)) renderScreenBar();
  }
  // Pointer position as 0..1 across the picture; the companion maps it onto the shared display.
  function screenPos(e) {
    const r = $('#screenCanvas').getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  // Sticky Ctrl/Alt/Shift/Win from the toolbar wrap the next key, click or typed character, then clear.
  function screenWithMods(fn, extra = []) {
    const codes = [...new Set([...extra, ...S.screen.mods])].map(m => SCREEN_MODS[m][0]);
    for (const code of codes) screenSend({ t: 'key', code, down: true });
    fn();
    for (const code of codes.reverse()) screenSend({ t: 'key', code, down: false });
    if (S.screen.mods.size) { S.screen.mods.clear(); renderScreenBar(); }
  }
  const screenTap = (code, extra) => screenWithMods(() => { screenSend({ t: 'key', code, down: true }); screenSend({ t: 'key', code, down: false }); }, extra);
  const screenClick = (b, p) => screenWithMods(() => { screenSend({ t: 'button', b, down: true, ...p }); screenSend({ t: 'button', b, down: false, ...p }); });
  const charCode = ch => /^[a-z]$/i.test(ch) ? 'Key' + ch.toUpperCase() : /^\d$/.test(ch) ? 'Digit' + ch : ch === ' ' ? 'Space' : '';
  function flushScreenMove() { if (screenMove) { screenSend({ t: 'move', ...screenMove }); screenMove = null; } }
  function queueScreenMove(p) { const queued = screenMove; screenMove = p; if (!queued) requestAnimationFrame(flushScreenMove); }
  // Wheel units: 120 is one notch. Positive dy scrolls up, positive dx scrolls right (Windows' convention).
  function queueScreenWheel(dx, dy) {
    screenWheel.dx += dx; screenWheel.dy += dy;
    if (screenWheel.queued) return;
    screenWheel.queued = true;
    requestAnimationFrame(() => {
      const dx = Math.trunc(screenWheel.dx), dy = Math.trunc(screenWheel.dy);
      screenWheel = { dx: screenWheel.dx - dx, dy: screenWheel.dy - dy, queued: false };
      if (dx || dy) screenSend({ t: 'wheel', dx, dy });
    });
  }
  function releaseScreenKeys() { if (S.screen.held.size) { S.screen.held.clear(); screenSend({ t: 'release' }); } }
  // Leaving the page in any way (another tab or app, the phone locking) lets go of everything on the PC at once: held keys,
  // a drag's button, latched modifiers. The helper also does this by itself once pings stop.
  function screenLetGo() {
    const sc = S.screen;
    if (sc.state !== 'live') return;
    sc.held.clear(); screenSend({ t: 'release' });
    if (sc.mods.size) { sc.mods.clear(); renderScreenBar(); }
  }
  // Soft keyboards: diff the hidden field against what it held before, sending the deleted count as Backspace and the rest as
  // text. Composing keyboards (Android) rewrite the current word in place, so the field resets only once composition ends.
  function resetScreenType(t) { t.value = SCREEN_TYPE; screenTypePrev = SCREEN_TYPE; try { t.setSelectionRange(1, 1); } catch {} }
  function screenTyped(t, composing) {
    const v = t.value, prev = screenTypePrev;
    let i = 0;
    while (i < v.length && i < prev.length && v[i] === prev[i]) i++;
    const back = prev.length - i, add = v.slice(i);
    if (screenInput()) {
      for (let k = 0; k < back; k++) screenTap('Backspace');
      // With a sticky modifier, a single letter is a shortcut (Ctrl+C), not text.
      const code = add && S.screen.mods.size && [...add].length === 1 ? charCode(add.toLowerCase()) : '';
      if (code) screenTap(code);
      else if (add) screenSend({ t: 'text', text: add });
    }
    if (composing) screenTypePrev = v; else resetScreenType(t);
  }
  function toggleScreenKeyboard() {
    const type = $('#screenType');
    if (!type || !screenInput()) return;
    if (document.activeElement === type) type.blur(); else { type.focus({ preventScroll: true }); resetScreenType(type); }
  }
  function wireScreen() {
    const stage = $('#screenStage'), c = $('#screenCanvas'), bar = $('#screenBar'), type = $('#screenType'), panel = $('#screenPanel'), block = $('#screenBlock');
    const overlay = t => t.closest('#screenMsg, #screenBlock');
    // Mouse and pen: exact pointer, buttons, wheel. Only on the picture itself; the letterbox around it does nothing.
    stage.addEventListener('contextmenu', e => e.preventDefault());
    stage.addEventListener('pointerdown', e => {
      // Connect/Reconnect and the blocked banner over the picture are buttons, not the PC: WebKit drops the click of a cancelled touch pointerdown.
      if (overlay(e.target)) return;
      if (e.pointerType === 'touch') return touchDown(e);
      if (e.target !== c) return;
      c.focus({ preventScroll: true });
      if (!screenInput() || e.button > 2) return;
      e.preventDefault(); c.setPointerCapture(e.pointerId);
      screenMove = null;
      screenSend({ t: 'button', b: e.button, down: true, ...screenPos(e) });
    });
    stage.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch') return touchMove(e);
      if (screenInput() && (e.target === c || c.hasPointerCapture(e.pointerId))) queueScreenMove(screenPos(e));
    });
    stage.addEventListener('pointerup', e => {
      if (e.pointerType === 'touch') return touchUp(e, false);
      if (!screenInput() || e.button > 2 || !c.hasPointerCapture(e.pointerId)) return;
      screenMove = null;
      screenSend({ t: 'button', b: e.button, down: false, ...screenPos(e) });
    });
    stage.addEventListener('pointercancel', e => { if (e.pointerType === 'touch') touchUp(e, true); else if (screenInput()) screenSend({ t: 'release' }); });
    stage.addEventListener('wheel', e => {
      if (overlay(e.target)) return;
      e.preventDefault();
      if (!screenInput()) return;
      const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 360 : 1.2;
      queueScreenWheel(e.deltaX * k, -e.deltaY * k);
    }, { passive: false });
    // Safari pinch-zooms and rubber-bands the whole page despite touch-action:none; cancelling touchmove and Safari's gesture
    // events keeps those on the picture. touchstart stays uncancelled: WebKit would drop the click of buttons over the picture.
    stage.addEventListener('touchmove', e => { if (!overlay(e.target)) e.preventDefault(); }, { passive: false });
    for (const ev of ['gesturestart', 'gesturechange']) stage.addEventListener(ev, e => e.preventDefault());
    // Physical keyboard: every key by its position (KeyboardEvent.code), so the PC's own layout decides the character.
    // Stopping propagation keeps the dashboard's shortcuts out while the picture has focus.
    c.addEventListener('keydown', e => {
      if (!screenInput() || !e.code || e.isComposing) return;
      e.preventDefault(); e.stopPropagation();
      S.screen.held.add(e.code);
      screenSend({ t: 'key', code: e.code, down: true });
    });
    c.addEventListener('keyup', e => {
      if (!screenInput() || !e.code) return;
      e.preventDefault(); e.stopPropagation();
      S.screen.held.delete(e.code);
      screenSend({ t: 'key', code: e.code, down: false });
    });
    c.addEventListener('blur', releaseScreenKeys);

    // Touch, in two modes with the same gestures. Direct: the pointer goes where the finger lands; tap = click (a second tap
    // close by lands on the same spot, so double taps double-click), long press = right click, drag = drag and select (or
    // scroll with "↕ Scroll" on). Trackpad: one finger moves the pointer like a laptop's touchpad, faster the faster it
    // moves, for targets smaller than a finger; tap = click where the pointer is, tap then touch-and-drag = drag, long press =
    // right click, and a view bigger than the stage follows the pointer. Both: two-finger tap = right click, two-finger drag =
    // scroll (pans instead while zoomed in Direct mode; at a landscape phone's fill size it pans to the picture's edge first,
    // then scrolls), pinch = zoom, three-finger tap = keyboard; the magnifier shows what's under the finger while it points.
    // View only: one finger pans. A gesture's kind is fixed once it starts moving.
    const touches = new Map();
    let g = null, lastTap = null, pendingClick = null, loupeTimer = 0;
    const pair = () => {
      const [a, b] = [...touches.values()], r = stage.getBoundingClientRect();
      return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    const pad = () => S.screen.trackpad;
    const cursorPos = () => ({ ...S.screen.cursor });
    const press = (b, down, p) => screenSend({ t: 'button', b, down, ...p });
    const loupeAt = (x, y) => { if (screenInput()) screenLoupe(x, y); };
    const loupeOff = () => { clearTimeout(loupeTimer); screenLoupe(); };
    function rightClick(p, at) { screenBuzz(15); screenRing(...at, 'tap'); screenClick(2, p); }
    function moveCursor(dx, dy, dt) {
      const sc = S.screen, r = c.getBoundingClientRect(), gain = Math.min(2.5, 0.5 + Math.hypot(dx, dy) / Math.max(8, dt) * 1.5);
      sc.cursor = { x: Math.min(1, Math.max(0, sc.cursor.x + dx * gain / r.width)), y: Math.min(1, Math.max(0, sc.cursor.y + dy * gain / r.height)) };
      queueScreenMove(cursorPos());
      followScreenCursor();
      loupeAt(...screenCursorClient());
    }
    function touchDown(e) {
      e.preventDefault();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      S.screen.touching = true;
      if (touches.size === 1) {
        const input = screenInput(), second = Boolean(pad() && pendingClick);
        if (second) { clearTimeout(pendingClick); pendingClick = null; }
        g = { kind: 'tap', x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, lt: e.timeStamp, at: Date.now(), second, p: pad() ? null : screenPos(e) };
        if (input && !second) {
          const at = pad() ? screenCursorClient() : [e.clientX, e.clientY];
          screenRing(...at, 'hold');
          g.timer = setTimeout(() => { if (g?.kind !== 'tap') return; g.kind = 'done'; loupeOff(); rightClick(g.p || cursorPos(), at); }, 550);
          // A finger resting on a target for a moment shows the magnifier, so the user sees what's under it before lifting.
          if (!pad()) loupeTimer = setTimeout(() => { if (g?.kind === 'tap') loupeAt(g.lx, g.ly); }, 180);
        }
      } else if (touches.size === 2 && g) {
        clearTimeout(g.timer); screenRing(); loupeOff();
        if (g.kind === 'drag') { screenMove = null; press(0, false, pad() ? cursorPos() : {}); }
        const p = pair();
        g = { kind: 'two', start: p, last: p, mode: '', at: Date.now(), p: g.p };
      } else if (touches.size === 3 && g) {
        if (g.kind === 'two' && g.mode) return;
        g = { kind: 'three', at: g.at, moved: false };
      }
    }
    function touchMove(e) {
      const t = touches.get(e.pointerId);
      if (!t || !g) return;
      t.x = e.clientX; t.y = e.clientY;
      if (g.kind === 'three') { if (Math.hypot(t.x - t.sx, t.y - t.sy) > 12) g.moved = true; return; }
      if (g.kind === 'two') {
        if (touches.size < 2) return;
        const p = pair(), l = g.last, sc = S.screen;
        if (!g.mode) {
          if (Math.abs(p.d - g.start.d) > 24) g.mode = 'zoom';
          else if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 10) g.mode = pad() && screenInput() ? 'scroll' : sc.scale > 1.01 ? 'pan' : screenOverflows() ? 'chain' : 'scroll';
          else return;
        }
        const dx = p.x - l.x, dy = p.y - l.y;
        if (g.mode === 'zoom') { sc.left += dx; sc.top += dy; zoomScreen(p.d / l.d, p.x, p.y); }
        else if (g.mode === 'pan') { sc.left += dx; sc.top += dy; layoutScreen(); }
        else if (g.mode === 'chain') {
          const x0 = sc.left, y0 = sc.top;
          sc.left += dx; sc.top += dy; layoutScreen();
          const rx = dx - (sc.left - x0), ry = dy - (sc.top - y0);
          if (screenInput() && (rx || ry)) queueScreenWheel(-rx * 4, ry * 4);
        }
        else if (screenInput()) queueScreenWheel(-dx * 4, dy * 4); // content follows the fingers; ~30px is a notch
        g.last = p;
        return;
      }
      if (touches.size !== 1) return;
      if (g.kind === 'tap') {
        g.lx = e.clientX; g.ly = e.clientY;
        if (!pad() && Date.now() - g.at > 180) loupeAt(g.lx, g.ly);
        // Trackpad pointing starts sooner, so small nudges move the pointer.
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (pad() && screenInput() && !g.second ? 6 : 10)) return;
        clearTimeout(g.timer); screenRing();
        // View only: one finger pans the zoomed picture instead.
        g.kind = !screenInput() ? 'pan' : pad() ? (g.second ? 'drag' : 'point') : S.screen.scroll ? 'scroll' : 'drag';
        if (g.kind === 'drag') { press(0, true, g.p || cursorPos()); screenBuzz(8); }
        if (g.kind === 'pan' || g.kind === 'scroll') loupeOff();
        g.lx = g.x; g.ly = g.y;
      }
      const dx = e.clientX - g.lx, dy = e.clientY - g.ly;
      if (g.kind === 'point' || (g.kind === 'drag' && pad())) moveCursor(dx, dy, e.timeStamp - g.lt);
      else if (g.kind === 'drag') { queueScreenMove(screenPos(e)); loupeAt(e.clientX, e.clientY); }
      else if (g.kind === 'scroll') queueScreenWheel(-dx * 4, dy * 4);
      else if (g.kind === 'pan') { S.screen.left += dx; S.screen.top += dy; layoutScreen(); }
      g.lx = e.clientX; g.ly = e.clientY; g.lt = e.timeStamp;
    }
    function touchUp(e, cancelled) {
      touches.delete(e.pointerId);
      if (!touches.size) S.screen.touching = false;
      if (!g) return;
      clearTimeout(g.timer); loupeOff();
      if (g.kind !== 'done') screenRing();
      const input = screenInput() && !cancelled, now = Date.now();
      if (g.kind === 'three') {
        if (touches.size) return;
        if (input && !g.moved && now - g.at < 600) { screenBuzz(10); toggleScreenKeyboard(); }
      } else if (g.kind === 'tap' && input && pad()) {
        const at = screenCursorClient();
        // A tap waits a moment: a second touch that drags turns it into a drag instead, a second tap into a double click.
        if (g.second) { screenRing(...at, 'tap'); screenWithMods(() => { for (let i = 0; i < 2; i++) { press(0, true, cursorPos()); press(0, false, cursorPos()); } }); }
        else pendingClick = setTimeout(() => { pendingClick = null; screenRing(...at, 'tap'); screenClick(0, cursorPos()); }, 250);
      } else if (g.kind === 'tap' && input) {
        // Fingers land a few pixels apart; the PC wants a double click's two clicks within a few of its pixels.
        const p = lastTap && now - lastTap.at < 400 && Math.hypot(g.x - lastTap.x, g.y - lastTap.y) < 24 ? lastTap.p : g.p;
        screenRing(g.x, g.y, 'tap');
        screenClick(0, p);
        lastTap = { at: now, x: g.x, y: g.y, p };
      } else if (g.kind === 'drag') { screenMove = null; press(0, false, pad() ? cursorPos() : screenPos(e)); }
      else if (cancelled && screenInput()) screenSend({ t: 'release' });
      else if (g.kind === 'two' && !g.mode && input && now - g.at < 400) rightClick(pad() ? cursorPos() : g.p || screenPos(e), pad() ? screenCursorClient() : [e.clientX, e.clientY]);
      // The fingers left after a two- or three-finger gesture do nothing until all are lifted.
      g = touches.size ? (g.kind === 'three' ? g : { kind: 'done' }) : null;
    }

    // Toolbar buttons keep focus where it is, so the soft keyboard stays open while tapping Ctrl, arrows, Esc… Only mousedown
    // (taps send one too): WebKit drops the click of a tap whose pointerdown was cancelled.
    bar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
    bar.addEventListener('click', e => {
      const b = e.target.closest('[data-skey]');
      if (b) screenBarAction(b.dataset.skey);
    });
    bar.addEventListener('change', e => {
      const s = e.target.closest('[data-sset]');
      if (!s) return;
      if (s.dataset.sset === 'monitor') { S.screen.monitor = Number(s.value); S.screen.cursor = { x: 0.5, y: 0.5 }; }
      else if (Object.hasOwn(SCREEN_QUALITY, s.value)) S.screen.quality = s.value;
      saveScreenPrefs(); screenConfig();
    });
    block.addEventListener('click', e => { const b = e.target.closest('[data-skey]'); if (b) screenBarAction(b.dataset.skey); });
    panel.addEventListener('mousedown', e => { if (e.target.closest('button') && document.activeElement === type) e.preventDefault(); });
    panel.addEventListener('click', e => { const b = e.target.closest('[data-skey]'); if (b) screenBarAction(b.dataset.skey); });
    panel.addEventListener('input', e => { if (e.target.id === 'screenClipOut') { S.screen.clipOut = e.target.value; $('#screenClipSend')?.toggleAttribute('aria-disabled', !e.target.value); } });
    panel.addEventListener('change', e => {
      if (e.target.dataset.sset !== 'clipAuto') return;
      const sc = S.screen;
      sc.clipAuto = e.target.checked; saveScreenPrefs();
      screenSend({ t: 'clipboard', op: 'watch', on: sc.clipAuto });
      toast(sc.clipAuto ? 'Text the PC copies now comes here by itself.' : 'The PC\'s clipboard now comes here only when you ask.');
    });
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeScreenPanel(); } });

    type.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || !screenInput()) return;
      const combo = (e.ctrlKey || e.altKey || e.metaKey) && e.key.length === 1;
      if (!SCREEN_NAMED.has(e.key) && !combo) return;
      const code = e.code || (SCREEN_NAMED.has(e.key) ? e.key : charCode(e.key.toLowerCase()));
      if (!code) return;
      e.preventDefault(); e.stopPropagation();
      screenTap(code, [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'win'].filter(Boolean));
    });
    type.addEventListener('input', e => screenTyped(type, e.isComposing));
    type.addEventListener('compositionend', () => screenTyped(type, false));
    for (const ev of ['focus', 'blur']) type.addEventListener(ev, () => renderScreenBar());

    // Re-fit on rotation or window resize; Auto quality asks for a new size when the stage changed a lot.
    new ResizeObserver(() => {
      layoutScreen();
      clearTimeout(screenResize);
      screenResize = setTimeout(() => {
        const sc = S.screen, stage = $('#screenStage');
        if (sc.state !== 'live' || sc.quality !== 'auto' || !stage) return;
        const want = Math.max(640, Math.min(1920, Math.round(stage.clientWidth * (devicePixelRatio || 1))));
        if (Math.abs(want - sc.sentWidth) / sc.sentWidth > 0.25) screenConfig();
      }, 500);
    }).observe(stage);
  }
  // Toolbar, banner and panel buttons share one set of actions (data-skey).
  function screenBarAction(k) {
    const sc = S.screen, type = $('#screenType');
    if (k === 'viewOnly') { screenLetGo(); sc.viewOnly = !sc.viewOnly; sc.mods.clear(); if (sc.viewOnly && ['clip', 'windows', 'keys'].includes(sc.panel)) sc.panel = ''; saveScreenPrefs(); renderScreenBar(); renderScreenMeta(); renderScreenPanel(); placeScreenCursor(); }
    else if (k === 'fit') { sc.scale = 1; layoutScreen(); renderScreenBar(); }
    // ⌨ again closes the keyboard: a phone keyboard has no reliable close key of its own.
    else if (k === 'keyboard') toggleScreenKeyboard();
    else if (k === 'scroll') { sc.scroll = !sc.scroll; renderScreenBar(); }
    else if (k === 'trackpad') { sc.trackpad = !sc.trackpad; if (sc.trackpad && sc.pc?.on) sc.cursor = { x: sc.pc.x, y: sc.pc.y }; saveScreenPrefs(); renderScreenBar(); placeScreenCursor(); if (sc.panel === 'help') renderScreenPanel(); }
    else if (k === 'keys') { sc.keys = !sc.keys; saveScreenPrefs(); renderScreenBar(); }
    else if (k === 'fn') { sc.fn = !sc.fn; renderScreenBar(); }
    else if (k === 'more') { sc.more = !sc.more; renderScreenBar(); }
    else if (k === 'full') toggleScreenFull();
    else if (k === 'find') findScreenCursor();
    else if (k === 'follow') { sc.follow = !sc.follow; saveScreenPrefs(); screenSend({ t: 'caret', on: sc.follow }); renderScreenBar(); toast(sc.follow ? 'While zoomed in, the view follows the PC\'s cursor and text caret.' : 'The zoomed view stays where you put it.'); }
    else if (k === 'loupe') { sc.loupe = !sc.loupe; saveScreenPrefs(); renderScreenBar(); }
    else if (k.startsWith('panel:')) openScreenPanel(k.slice(6));
    else if (k === 'close-panel') closeScreenPanel();
    else if (k === 'help-done') { sc.hintSeen = true; saveScreenPrefs(); closeScreenPanel(); }
    else if (k === 'hide-block') { sc.hideBlock = sc.focus?.id || 0; renderScreenBlock(); }
    else if (k === 'reconnect') { sc.retries = 0; screenConnect(); }
    else if (k === 'windows-refresh') { sc.windows = null; renderScreenPanel(); screenSend({ t: 'windows' }); }
    else if (k.startsWith('win:')) { const [, op, id] = k.split(':'); screenSend({ t: 'window', op, id: Number(id) }); screenBuzz(10); }
    else if (k === 'block-min' && sc.focus?.id) screenSend({ t: 'window', op: 'minimize', id: sc.focus.id });
    else if (k === 'clip-get') { sc.clipBusy = true; renderScreenPanel(); screenSend({ t: 'clipboard', op: 'get' }); }
    else if (k === 'clip-send' || k === 'clip-paste') screenClipSend(k === 'clip-paste');
    else if (k === 'clip-phone') screenClipFromPhone();
    else if (k === 'clip-copy') screenClipToPhone(sc.clipIn);
    // Tapping a held modifier again presses it on its own (Win opens Start).
    else if (k.startsWith('mod:')) { const m = k.slice(4); if (sc.mods.delete(m)) screenTap(SCREEN_MODS[m][0]); else { sc.mods.add(m); screenBuzz(10); } renderScreenBar(); }
    else if (k.startsWith('key:')) screenTap(k.slice(4));
    else if (k.startsWith('combo:')) { const s = SCREEN_CATALOG[k.slice(6)]; if (s) screenTap(s[1], s[2]); }
    else if (k.startsWith('kset:')) screenKeysetEdit(k.slice(5));
    if (type && document.activeElement !== type && k.startsWith('panel:')) $('#screenPanel')?.querySelector('button, textarea, input')?.focus({ preventScroll: true });
  }
  // The Keys row editor: kset:add:id, kset:del:id, kset:up:id, kset:down:id, kset:reset.
  function screenKeysetEdit(cmd) {
    const sc = S.screen, [op, id] = cmd.split(':'), list = sc.keyset, i = list.indexOf(id);
    if (op === 'reset') sc.keyset = [...SCREEN_KEYSET];
    else if (op === 'add' && Object.hasOwn(SCREEN_CATALOG, id) && i < 0) list.push(id);
    else if (op === 'del' && i >= 0) list.splice(i, 1);
    else if ((op === 'up' && i > 0) || (op === 'down' && i >= 0 && i < list.length - 1)) { const j = op === 'up' ? i - 1 : i + 1; [list[i], list[j]] = [list[j], list[i]]; }
    saveScreenPrefs(); renderScreenPanel(); renderScreenBar();
    // Keep focus on the moved item's control, so a screen reader or keyboard user can keep reordering.
    if (op === 'up' || op === 'down') $(`#screenPanel [data-skey="kset:${op}:${id}"]`)?.focus({ preventScroll: true });
  }
  function openScreenPanel(name) {
    const sc = S.screen;
    if (sc.viewOnly && ['clip', 'windows', 'keys'].includes(name)) return;
    sc.panel = sc.panel === name ? '' : name; sc.more = false;
    if (sc.panel === 'windows') { sc.windows = null; screenSend({ t: 'windows' }); }
    renderScreenBar(); renderScreenPanel();
  }
  function closeScreenPanel() { S.screen.panel = ''; renderScreenPanel(); renderScreenBar(); $('#screenCanvas')?.focus({ preventScroll: true }); }
  // Clipboard both ways. To the PC: the text goes onto its clipboard (optionally pasted with Ctrl+V). From the PC: on request,
  // or (Auto, off by default for privacy) whenever it changes; phones need a tap to put text on their own clipboard.
  function screenClipboard(m) {
    const sc = S.screen;
    sc.clipBusy = false;
    if (m.op === 'set') {
      if (!m.ok) toast(m.error || 'Couldn\'t put the text on the PC\'s clipboard.', 'err');
      else if (sc.clipPaste) { screenTap('KeyV', ['ctrl']); toast('Pasted on the PC.'); }
      else toast('On the PC\'s clipboard. Paste it there with Ctrl+V.');
      sc.clipPaste = false;
    } else if (m.error) { if (m.op !== 'auto') toast(m.error, 'err'); }
    else if (typeof m.text === 'string') {
      sc.clipIn = m.text;
      if (m.truncated) toast('The PC\'s clipboard holds more than 100,000 characters; only the start came over.', 'err');
      if (m.op === 'auto' && sc.panel !== 'clip') toast('The PC copied text.', '', { label: 'Copy here', run: () => screenClipToPhone(sc.clipIn) });
      else if (m.op === 'get') screenBuzz(10);
    }
    if (sc.panel === 'clip') renderScreenPanel();
  }
  function screenClipSend(paste) {
    const sc = S.screen, text = $('#screenClipOut')?.value ?? sc.clipOut;
    if (!text) { toast('Type or paste the text to send first.', 'err'); $('#screenClipOut')?.focus(); return; }
    if (text.length > 16000) { toast('That\'s more than 16,000 characters. Send a shorter piece.', 'err'); return; }
    sc.clipPaste = paste;
    screenSend({ t: 'clipboard', op: 'set', text });
  }
  async function screenClipFromPhone() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) { toast('This phone\'s clipboard has no text.', 'err'); return; }
      S.screen.clipOut = text; renderScreenPanel();
    } catch { toast('This browser didn\'t allow reading the clipboard. Paste into the box instead (touch and hold it, then Paste).', 'err'); $('#screenClipOut')?.focus(); }
  }
  async function screenClipToPhone(text) {
    if (typeof text !== 'string') return;
    let ok = false;
    try { if (navigator.clipboard?.writeText && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch {}
    if (!ok) {
      // Plain http (a LAN address) has no async clipboard; a selected text field and the copy command still work in a tap.
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
      try { ok = document.execCommand('copy'); } catch {}
      t.remove();
    }
    toast(ok ? 'Copied to this phone.' : 'This browser didn\'t allow copying. Select the text in the box and copy it.', ok ? '' : 'err');
    if (ok) screenBuzz(10);
  }
  document.addEventListener('visibilitychange', () => {
    if (current().kind !== 'screen' || !S.token) return;
    const sc = S.screen;
    if (document.hidden) { screenLetGo(); return; }
    for (; sc.unacked > 0; sc.unacked--) screenSend({ t: 'ack' });
    screenKeepAwake();
    // Not after another device took over (4001) or capture failed (1011): coming back to this tab must not grab it back.
    if (sc.state === 'error' && sc.code !== 4001 && sc.code !== 1011) { sc.retries = 0; screenConnect(); }
    else if (sc.info && !sc.info.enabled) loadScreenInfo();
  });
  window.addEventListener('pagehide', () => { if (current().kind === 'screen') screenLetGo(); });
  window.addEventListener('blur', () => { if (current().kind === 'screen' && S.screen.held.size) releaseScreenKeys(); });
  // On-screen keyboards cover the bottom of the page without resizing it (iOS, and Android Chrome by default). The view gives
  // up the covered strip, so the toolbar and the whole picture stay above the keyboard; the hidden field sits at the top of
  // the view, so focusing it gives the browser no reason to scroll the page.
  function fitScreenView() {
    const view = $('#screenView'), vv = window.visualViewport;
    if (!view || !vv) return;
    const cover = vv.scale > 1.01 ? 0 : Math.round(document.documentElement.clientHeight - vv.height - vv.offsetTop);
    view.style.paddingBottom = cover > 1 ? cover + 'px' : '';
    if (cover > 1 && (scrollX || scrollY)) scrollTo(0, 0);
    // Closed with the keyboard's own key (Android back, iOS ⌄), the field keeps focus: drop it so ⌨ shows the keyboard as closed.
    const open = cover > 80;
    if (screenKbOpen && !open && document.activeElement?.id === 'screenType') document.activeElement.blur();
    screenKbOpen = open;
  }
  window.visualViewport?.addEventListener('resize', fitScreenView);
  window.visualViewport?.addEventListener('scroll', fitScreenView);
  // Full screen: the browser's own where it has one for page elements; elsewhere (iPhone) the view covers the page instead.
  function toggleScreenFull() {
    const sc = S.screen, view = $('#screenView');
    if (!view) return;
    if (document.fullscreenEnabled) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else view.requestFullscreen?.().catch(() => {});
      return;
    }
    sc.max = !sc.max;
    view.classList.toggle('max', sc.max);
    renderScreenBar();
  }
  document.addEventListener('fullscreenchange', () => renderScreenBar());
  function renderScreenMeta() {
    const sc = S.screen, el = $('#screenMeta');
    if (!el) return;
    const rate = sc.kbps >= 1024 ? (sc.kbps / 1024).toFixed(1) + ' MB/s' : sc.kbps + ' KB/s';
    el.innerHTML = sc.state === 'live'
      ? `<span class="pill running">${sc.viewOnly ? 'Viewing' : 'Live'}</span>${screenQualityHtml()}${sc.w ? `<span class="screen-res">${sc.w}×${sc.h}</span>` : ''}<span>${sc.fps} fps · ${rate}</span>`
      : sc.state === 'error' && sc.reconnecting ? '<span class="pill">Reconnecting</span>'
      : '<span>See and control the PC running the companion.</span>';
    const land = $('#screenBar .screen-q');
    if (land) land.outerHTML = screenQualityHtml();
  }
  // The banner over the picture, most important first: a Windows screen nothing can reach (locked, administrator prompt),
  // the PC not answering, then a window in front that refuses remote input, with what can still be done about it.
  function renderScreenBlock() {
    const sc = S.screen, el = $('#screenBlock');
    if (!el) return;
    const live = sc.state === 'live', f = sc.focus;
    let html = '';
    const action = (k, label) => `<button class="btn sm" data-skey="${k}">${label}</button>`;
    if (live && sc.desk === 'locked') html = '<b>This PC is locked</b><span>Windows keeps the lock screen away from remote apps, so the picture and your input pause here. Unlock it at the PC; control comes back by itself.</span>';
    else if (live && sc.desk === 'secure') html = '<b>Windows is showing a protected screen</b><span>An administrator prompt (User Account Control), Ctrl+Alt+Del or the sign-in screen is open. Windows doesn\'t let remote apps see or answer it. Answer it at the PC; control comes back by itself.</span>';
    else if (live && sc.desk === 'saver') html = '<b>The screen saver is on</b><span>It asks for sign-in when it ends, and Windows keeps it away from remote apps. Move the mouse or press a key at the PC.</span>';
    else if (live && sc.stale) html = `<b>The PC isn't answering</b><span>It may have gone to sleep or lost its network. Waiting for it… Nothing you tap now reaches it.</span><div>${action('reconnect', 'Reconnect')}</div>`;
    else if (live && !sc.viewOnly && f?.blocked && sc.hideBlock !== f.id) {
      const who = f.app || f.title || 'The window in front';
      html = `<b>${esc(who)} doesn't accept remote control</b>${f.title && f.app && f.title !== f.app ? `<span>“${esc(f.title)}”</span>` : ''}<span>${esc(SCREEN_WHY[f.reason] || SCREEN_WHY.elevated)} Keys and taps on it are dropped; you'll be told each time. Answer it at the PC, or move it out of the way: clicks on other windows still work.</span>
        <div>${action('panel:windows', 'Switch window')}${action('block-min', 'Minimize it')}<button class="btn sm ghost" data-skey="hide-block" aria-label="Hide this notice">Hide</button></div>`;
    }
    el.hidden = !html;
    el.innerHTML = html;
    el.classList.toggle('warn', Boolean(html) && !(f?.blocked && sc.desk === 'normal' && !sc.stale));
  }
  function screenPanelHtml() {
    const sc = S.screen, head = (title, extra = '') => `<div class="screen-panel-head"><h2 id="screenPanelTitle">${title}</h2>${extra}<button class="btn sm ghost" data-skey="close-panel" aria-label="Close">✕</button></div>`;
    if (sc.panel === 'help') {
      const mode = sc.trackpad ? 'trackpad' : 'direct';
      return `${head(sc.trackpad ? 'Trackpad gestures' : 'Touch gestures')}
        <dl class="screen-gestures">${SCREEN_GESTURES[mode].map(([g, d]) => `<dt>${g}</dt><dd>${d}</dd>`).join('')}</dl>
        <p class="muted">${sc.trackpad ? 'Trackpad moves a pointer for small targets. Turn it off for Direct: tap right where you want to click.' : 'For small targets, use the magnifier that appears under your finger, zoom in, or turn on Trackpad.'} ◎ finds the PC's cursor. Holding a key or button never outlasts this page: leave it, lock the phone or lose the network, and the PC lets go.</p>
        <div class="screen-panel-acts"><button class="btn sm" data-skey="trackpad">${sc.trackpad ? 'Use Direct touch' : 'Use Trackpad'}</button><button class="btn sm primary" data-skey="help-done">Got it</button></div>`;
    }
    if (sc.panel === 'clip') {
      const canRead = Boolean(navigator.clipboard?.readText && window.isSecureContext);
      return `${head('Clipboard')}
        <label class="screen-field"><span>Text for the PC</span><textarea id="screenClipOut" rows="3" maxlength="16000" placeholder="Type or paste text here">${esc(sc.clipOut)}</textarea></label>
        <div class="screen-panel-acts">${canRead ? '<button class="btn sm ghost" data-skey="clip-phone">Paste from phone</button>' : ''}<button class="btn sm" id="screenClipSend" data-skey="clip-send">Send to PC clipboard</button><button class="btn sm primary" data-skey="clip-paste">Send and paste</button></div>
        <div class="screen-field"><span>The PC's clipboard</span>${sc.clipBusy ? '<div class="working"><span class="spinner"></span> Getting it…</div>' : sc.clipIn === null ? '<p class="muted">Nothing fetched yet.</p>' : `<textarea readonly rows="3" aria-label="The PC's clipboard text">${esc(sc.clipIn)}</textarea>`}</div>
        <div class="screen-panel-acts"><button class="btn sm" data-skey="clip-get">Get PC clipboard</button>${typeof sc.clipIn === 'string' ? '<button class="btn sm primary" data-skey="clip-copy">Copy to this phone</button>' : ''}</div>
        <label class="screen-check"><input type="checkbox" data-sset="clipAuto"${sc.clipAuto ? ' checked' : ''}> Bring text the PC copies here automatically</label>
        <p class="muted">Off, text only moves when you tap. The PC shows a notice when its clipboard is read.</p>`;
    }
    if (sc.panel === 'windows') {
      const list = sc.windows;
      const rows = !list ? '<div class="working"><span class="spinner"></span> Listing the PC\'s windows…</div>' : !list.length ? '<p class="muted">No windows are open on the PC.</p>'
        : `<ul class="screen-wins">${list.map(w => `<li><div><b>${esc(w.app || w.title)}</b><span class="muted">${esc(w.app ? w.title : '')}</span>
            <span class="screen-tags">${w.active ? '<span class="pill running">In front</span>' : ''}${w.min ? '<span class="pill">Minimized</span>' : ''}${w.blocked ? '<span class="pill error">No remote control</span>' : ''}${w.monitor >= 0 && sc.monitors.length > 1 ? `<span class="pill">Display ${w.monitor + 1}</span>` : ''}</span></div>
            <div class="screen-win-acts">${w.active ? '' : `<button class="btn sm" data-skey="win:focus:${w.id}" aria-label="Switch to ${esc(w.app || w.title)}">Switch</button>`}${w.min ? '' : `<button class="btn sm ghost" data-skey="win:minimize:${w.id}" aria-label="Minimize ${esc(w.app || w.title)}">Minimize</button>`}<button class="btn sm ghost" data-skey="win:close:${w.id}" aria-label="Close ${esc(w.app || w.title)}">Close</button></div></li>`).join('')}</ul>`;
      return `${head('Windows on the PC', '<button class="btn sm ghost" data-skey="windows-refresh" aria-label="Refresh the list">↻</button>')}${rows}
        <p class="muted">Windows marked “No remote control” run as administrator or are protected (like antivirus prompts): answer them at the PC, or switch to another window.</p>`;
    }
    if (sc.panel === 'keys') {
      const chosen = sc.keyset, groups = {};
      for (const [id, [label, , , group]] of Object.entries(SCREEN_CATALOG)) if (!chosen.includes(id)) (groups[group] ||= []).push([id, label]);
      const combo = id => { const [, code, m] = SCREEN_CATALOG[id]; return [...m.map(x => SCREEN_MODS[x][1]), code.replace(/^(Key|Digit)/, '').replace('MetaLeft', 'Win')].join('+'); };
      return `${head('Customize Keys')}
        <p class="muted">These shortcuts sit in the Keys row, in this order. Esc, Tab, the arrows and F1–F12 (Fn) are always there.</p>
        <ol class="screen-kset">${chosen.map((id, i) => `<li><span>${esc(SCREEN_CATALOG[id][0])} <small class="muted">${esc(combo(id))}</small></span>
          <button class="btn sm ghost" data-skey="kset:up:${id}" aria-label="Move ${esc(SCREEN_CATALOG[id][0])} earlier"${i ? '' : ' hidden'}>↑</button><button class="btn sm ghost" data-skey="kset:down:${id}" aria-label="Move ${esc(SCREEN_CATALOG[id][0])} later"${i < chosen.length - 1 ? '' : ' hidden'}>↓</button><button class="btn sm ghost" data-skey="kset:del:${id}" aria-label="Remove ${esc(SCREEN_CATALOG[id][0])}">✕</button></li>`).join('') || '<li class="muted">No shortcuts chosen. Add some below.</li>'}</ol>
        ${Object.entries(groups).map(([g, items]) => `<h3>${g}</h3><div class="screen-kadd">${items.map(([id, label]) => `<button class="btn sm ghost" data-skey="kset:add:${id}" title="${esc(combo(id))}">+ ${esc(label)}</button>`).join('')}</div>`).join('')}
        <div class="screen-panel-acts"><button class="btn sm ghost" data-skey="kset:reset">Reset to default</button><button class="btn sm primary" data-skey="close-panel">Done</button></div>`;
    }
    return '';
  }
  function renderScreenPanel() {
    const el = $('#screenPanel');
    if (!el) return;
    const html = S.screen.state === 'live' ? screenPanelHtml() : '';
    // Keep the scroll position, and focus and selection in the text box being typed in, across re-renders.
    const top = el.scrollTop, a = document.activeElement, id = el.contains(a) ? a.id : '', sel = id ? [a.selectionStart, a.selectionEnd] : null;
    el.hidden = !html;
    el.innerHTML = html;
    el.setAttribute('aria-labelledby', 'screenPanelTitle');
    el.scrollTop = top;
    const b = id && document.getElementById(id);
    if (b) { b.focus({ preventScroll: true }); try { b.setSelectionRange(...sel); } catch {} }
  }
  function renderScreenBar() {
    const sc = S.screen, bar = $('#screenBar');
    if (!bar || sc.state !== 'live') return;
    const touch = screenTouchUi(), ctl = !sc.viewOnly;
    const tog = (k, label, on, title) => `<button class="btn sm ${on ? 'on' : 'ghost'}" data-skey="${k}" aria-pressed="${on}" title="${esc(title)}" aria-label="${esc(title)}">${label}</button>`;
    const act = (k, label, title) => `<button class="btn sm ghost" data-skey="${k}" title="${esc(title)}" aria-label="${esc(title)}">${label}</button>`;
    const key = (code, label, title) => `<button class="btn sm ghost" data-skey="key:${code}" title="${esc(title || label)}" aria-label="${esc(title || label)}">${label}</button>`;
    const mons = sc.monitors.length > 1 ? `<select data-sset="monitor" aria-label="Display">${sc.monitors.map((m, i) => `<option value="${i}"${i === sc.current ? ' selected' : ''}>Display ${i + 1}${m.primary ? ' (main)' : ''} · ${m.w}×${m.h}</option>`).join('')}</select>` : '';
    const quality = `<select data-sset="quality" aria-label="Picture quality">${Object.entries(SCREEN_QUALITY).map(([k, v]) => `<option value="${k}"${k === sc.quality ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
    const viewOnly = tog('viewOnly', 'View only', sc.viewOnly, 'Watch without sending mouse or keyboard input');
    // Fill: on a landscape phone, pinched out below the size that fills the width.
    const fit = sc.scale > 1.01 ? act('fit', 'Fit', 'Zoom back out to fit') : sc.scale < 0.99 ? act('fit', 'Fill', 'Fill the width again') : '';
    const mods = Object.entries(SCREEN_MODS).map(([k, [, label]]) => tog('mod:' + k, label, sc.mods.has(k), `${label} for the next key, click or tap; tap again to press ${label} alone`)).join('');
    const keys = key('Escape', 'Esc', 'Escape') + key('Tab', 'Tab') + key('ArrowLeft', '←', 'Left') + key('ArrowUp', '↑', 'Up') + key('ArrowDown', '↓', 'Down') + key('ArrowRight', '→', 'Right') + key('Enter', '⏎', 'Enter') + key('Backspace', '⌫', 'Backspace') + key('Delete', 'Del', 'Delete');
    const nav5 = key('Home', 'Home') + key('End', 'End') + key('PageUp', 'PgUp', 'Page Up') + key('PageDown', 'PgDn', 'Page Down');
    const fkeys = Array.from({ length: 12 }, (_, i) => key('F' + (i + 1), 'F' + (i + 1))).join('');
    const combos = sc.keyset.map(id => { const [label, code, m] = SCREEN_CATALOG[id]; return `<button class="btn sm ghost" data-skey="combo:${id}" title="${esc([...m.map(x => SCREEN_MODS[x][1]), code.replace(/^(Key|Digit)/, '').replace('MetaLeft', 'Win')].join('+'))}">${esc(label)}</button>`; }).join('');
    const edit = act('panel:keys', '✎', 'Customize the Keys row');
    const find = act('find', '◎', 'Find the PC\'s cursor');
    const tools = (ctl ? act('panel:clip', '📋', 'Clipboard: send text to the PC, get its clipboard') + act('panel:windows', '▣', 'Windows on the PC: switch, minimize or close') : '')
      + tog('follow', '⌖', sc.follow, 'While zoomed in, follow the PC\'s cursor and text caret') + act('panel:help', '?', 'Gestures and help');
    if (!touch) {
      bar.innerHTML = `${mons}${quality}${viewOnly}${fit}${find}${tools}<span class="screen-sep"></span>${ctl ? `${mods}${keys}${tog('fn', 'Fn', sc.fn, 'F1–F12')}${sc.fn ? fkeys : ''}${act('panel:keys', 'Shortcuts', 'Customize and use shortcuts')}` : ''}`;
      if (ctl && sc.keyset.length) bar.insertAdjacentHTML('beforeend', `<span class="screen-combos">${combos}</span>`);
      return;
    }
    // Phones: one row of what's used all the time; settings (⋯) and the extra keys (Keys) open as rows below it on demand,
    // so the picture keeps the height. The key rows scroll sideways; their fading edge shows there is more. Held sideways, the
    // header goes and the main row becomes a column beside the picture, so it carries ☰, the connection bars and ⋯ carries
    // Disconnect (screen-land).
    const full = document.fullscreenElement?.id === 'screenView' || sc.max;
    const typing = document.activeElement?.id === 'screenType';
    const more = sc.more ? `<div class="screen-row">${mons}${quality}${viewOnly}${ctl && !sc.trackpad ? tog('scroll', '↕ Scroll', sc.scroll, 'One-finger drag scrolls instead of dragging') : ''}${ctl ? tog('loupe', '🔍 Magnifier', sc.loupe, 'Show a magnifier under your finger while pointing') : ''}${tools}<button class="btn sm screen-land" data-act="screenStop">Disconnect</button></div>` : '';
    const extra = ctl && sc.keys ? `<div class="screen-row screen-keys">${mods}${keys}${nav5}</div>
      <div class="screen-row screen-keys">${tog('fn', 'Fn', sc.fn, sc.fn ? 'Back to your shortcuts' : 'F1–F12')}${sc.fn ? fkeys : edit + combos}</div>` : '';
    const nav = `<button class="btn sm ghost screen-land" data-act="nav" aria-label="Open navigation" aria-expanded="${$('#app').classList.contains('nav-open')}" aria-controls="sidebar">☰</button>`;
    bar.innerHTML = `<div class="screen-row">${nav}${ctl ? tog('trackpad', 'Trackpad', sc.trackpad, 'Move the pointer like a laptop touchpad instead of touching where to click') + tog('keyboard', '⌨', typing, typing ? 'Close the keyboard' : 'Open the keyboard') + tog('keys', 'Keys', sc.keys, 'Ctrl, Alt, Win, arrows, Esc, F-keys and shortcuts') : ''}
      ${sc.viewOnly && !sc.more ? viewOnly : ''}${find}${fit}<span class="screen-sep"></span><span class="screen-land">${screenQualityHtml()}</span>${tog('full', '⛶', full, full ? 'Leave full screen' : 'Full screen')}${tog('more', '⋯', sc.more, 'Display, quality, clipboard, windows and more')}</div>${more}${extra}`;
  }
  function screenMsgHtml() {
    const sc = S.screen, info = sc.info, spin = t => `<div class="working"><span class="spinner"></span> ${esc(t)}</div>`;
    if (sc.state === 'live') return sc.drawn ? '' : spin('Waiting for the first picture…');
    if (sc.state === 'connecting') return spin(sc.reconnecting || sc.retries ? 'Reconnecting to the PC\'s screen…' : 'Connecting to the PC\'s screen…');
    if (!info) return sc.error ? `<p>${esc(sc.error)}</p><button class="btn sm" data-act="screenCheck">Try again</button>` : spin('Loading…');
    if (!info.supported) return '<p>Screen sharing needs the companion to run on Windows.</p>';
    if (!info.enabled) return `<h2>Screen sharing is off</h2><p>${info.desktop
      ? 'On the PC, open the OMP Control Room tray menu and turn on <b>Allow screen sharing and control</b>.'
      : 'Start the companion on the PC with <code>OMP_WEB_SCREEN=1</code> set, for example <code>setx OMP_WEB_SCREEN 1</code>, then run <code>start.bat</code> again from a new console.'}</p>
      <p class="muted">It can only be turned on at the PC. Then anyone with this dashboard's password or connection token can see its screen and use its mouse and keyboard.</p>
      <button class="btn sm" data-act="screenCheck">Check again</button>`;
    if (sc.state === 'error' && sc.reconnecting) return `${spin(`Connection lost. Reconnecting (try ${sc.reconnecting} of 5)…`)}<p class="muted">Nothing is held down on the PC meanwhile.</p><button class="btn sm" data-act="screenStart">Reconnect now</button>`;
    if (sc.state === 'error') return `<p>${esc(sc.error)}</p><button class="btn sm primary" data-act="screenStart">Reconnect</button>`;
    // Another device viewing now (GET /api/screen): connecting takes over from it.
    const other = info.viewer ? `<p class="muted">${esc(info.viewer.address || 'Another device')} is viewing this PC now${info.viewer.input?.blocked ? `, and ${esc(info.viewer.input.blocked.app || 'a window')} in front doesn't accept remote control` : ''}. Connecting takes over from it.</p>` : '';
    return `${other}<button class="btn primary" data-act="screenStart">Connect</button>`;
  }
  function renderScreen() {
    if (!$('#screenMeta')) return;
    const sc = S.screen, live = sc.state === 'live';
    renderScreenMeta();
    if (!live) sc.max = false;
    $('#screenView').classList.toggle('max', sc.max);
    $('#screenView').classList.toggle('live', live);
    // Phones get ⛶ in the toolbar, which stays on screen in full screen; desktops keep it up here, next to Disconnect.
    $('#screenActs').innerHTML = (live && document.fullscreenEnabled && !screenTouchUi() ? '<button class="btn sm ghost" data-act="screenFull" title="Full screen" aria-label="Full screen">⛶</button>' : '')
      + (live || sc.state === 'connecting' || (sc.state === 'error' && sc.reconnecting) ? '<button class="btn sm" data-act="screenStop">Disconnect</button>' : '');
    const bar = $('#screenBar');
    bar.hidden = !live;
    bar.classList.toggle('rows', screenTouchUi());
    renderScreenBar();
    const msg = screenMsgHtml(), m = $('#screenMsg');
    m.hidden = !msg; m.innerHTML = msg;
    const note = $('#screenNote');
    note.hidden = !(live && sc.note); note.textContent = sc.note;
    $('#screenStage').classList.toggle('off', !live);
    $('#screenCanvas').hidden = !sc.w;
    renderScreenBlock();
    if ($('#screenPanel').hidden === Boolean(live && sc.panel)) renderScreenPanel();
  }

  // ---------- OMP settings ----------
  const GROUPS =[['model', 'Models'], ['interaction', 'Interaction & approvals'], ['context', 'Context & compaction'], ['tools', 'Tools'], ['tasks', 'Tasks & subagents'], ['appearance', 'Appearance'], ['shell', 'Shell'], ['files', 'Files'], ['memory', 'Memory'], ['providers', 'Providers'], ['other', 'Other'], ['internal', 'Advanced']];
  const groupLabel = g => (GROUPS.find(x => x[0] === g) || [g, g[0].toUpperCase() + g.slice(1)])[1];
  // Records that map a name to a model selector get the model picker instead of raw JSON.
  const MODEL_MAPS = new Set(['modelRoles', 'task.agentModelOverrides']);
  const human = key => { const last = key.split('.').pop().replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2'); return last[0].toUpperCase() + last.slice(1); };
  const fmtVal = v => v === undefined ? 'not set' : typeof v === 'string' ? v : JSON.stringify(v);
  const stringList = v => Array.isArray(v) && v.every(x => typeof x === 'string');
  // saving/pluginSaving: in-flight keys and plugin ids, so any re-render keeps their rows locked.
  S.set = { data: null, q: '', group: '', changed: false, error: '', plugins: null, pluginError: '', saving: new Set(), pluginSaving: new Set(), descOpen: new Set(), mcp: null, mcpError: '', mcpSaving: new Set() };
  const setId = key => 'set-' + String(key).replace(/[^\w-]/g, '_');
  // Focus-preserving re-renders: keepFocus(), next to swapHtml().
  // Re-render one setting row by key, never a captured node: a full re-render may have replaced it meanwhile.
  function redrawRow(key, flash) {
    const row = document.querySelector(`[data-row="${CSS.escape(key)}"]`), x = S.set.data?.settings.find(s => s.key === key);
    if (!row || !x) return;
    keepFocus(row.parentElement, () => { row.outerHTML = settingRow(x); });
    if (!flash) return;
    const nr = document.querySelector(`[data-row="${CSS.escape(key)}"]`);
    nr?.classList.add('saved'); setTimeout(() => nr?.classList.remove('saved'), 1200);
  }

  // Settings shows one engine's page: the one the route names, else the sidebar's engine filter (Claude Code or OMP).
  const settingsEngine = () => current().engine || (S.engineFilter === 'claude' ? 'claude' : S.engineFilter === 'agy' ? 'agy' : S.engineFilter === 'codex' ? 'codex' : 'omp');
  function buildSettings() {
    S.set.engine = settingsEngine();
    const cl = S.set.engine === 'claude', ag = S.set.engine === 'agy', cx = S.set.engine === 'codex';
    const pick = (e, label) => `<a class="btn sm ${S.set.engine === e ? 'primary' : 'ghost'}" href="#/settings/${e}" aria-current="${S.set.engine === e ? 'page' : 'false'}">${label}</a>`;
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button>
      <div class="title-block"><h1>${cl ? 'Claude Code settings' : ag ? 'Antigravity CLI settings' : cx ? 'Codex CLI settings' : 'OMP settings'}</h1><div class="meta" id="setMeta"></div></div>
      <div class="actions">${cl || ag || cx ? '' : '<button class="btn sm" data-act="ompUpdate">Update OMP</button>'}<button class="btn sm ghost" data-act="setReload" title="Read the settings again" aria-label="Reload settings">↻ <span class="lbl">Reload</span></button></div>
      <nav class="settings-engines" aria-label="Engine">${pick('omp', 'OMP')}${pick('claude', 'Claude Code')}${pick('agy', 'Antigravity CLI')}${pick('codex', 'Codex CLI')}</nav></div>
      <div class="settings"><nav class="set-nav" id="setNav"></nav>
        ${cl || ag || cx ? '' : '<button class="btn sm set-update" data-act="ompUpdate">Update OMP</button>'}
        <div class="set-main" id="setMain"><div class="update-status" id="updateStatus" role="status" aria-live="polite" hidden></div><div class="set-tools"><input id="setSearch" aria-label="${cl ? 'Search Claude Code settings' : ag ? 'Search Antigravity CLI settings' : cx ? 'Search Codex CLI settings' : 'Search settings and plugins'}" placeholder="${cl ? 'Search Claude Code settings… (e.g. effort, permission, code mode)' : cx ? 'Search Codex CLI settings… (e.g. effort, sandbox, mcp)' : ag ? 'Search Antigravity CLI settings… (e.g. model, effort, permission)' : 'Search settings and plugins… (e.g. approval, compaction, theme)'}" value="${esc(S.set.q)}" spellcheck="false" autocomplete="off">
          <label class="check"><input type="checkbox" id="setChanged" ${S.set.changed ? 'checked' : ''}> Changed only</label></div>
          <div id="setList"><div class="working"><span class="spinner"></span> Reading ${cl ? 'Claude Code' : ag ? 'Antigravity CLI' : cx ? 'Codex CLI' : 'OMP'} settings…</div>${SKEL_SET(8)}</div></div></div>`;
    renderUpdateStatus();refreshUpdater();loadSettings();
  }
  function renderUpdateStatus() {
    const el = $('#updateStatus');
    if (!el) return;
    const u = S.ompUpdate;
    for (const ub of document.querySelectorAll('[data-act="ompUpdate"]')) ub.disabled = u.status === 'running';
    el.hidden = u.status === 'idle';
    el.className = 'update-status' + (u.status === 'error' ? ' err' : '');
    if (!el.hidden) setIfChanged(el, u.status === 'running'
      ? '<span class="spinner"></span> Updating OMP… this may take several minutes.'
      : `<strong>OMP update ${u.status === 'error' ? 'failed' : 'command finished'}</strong><pre>${esc(u.output || '')}</pre>${u.status === 'done' ? '<small>New sessions use any installed update. Restart existing sessions to use it.</small>' : ''}`);
  }
  async function refreshUpdater() {
    try { S.ompUpdate = await api('/omp-update'); }
    catch {} // a failed status read is not a failed update: keep what we knew
    if (current().kind === 'settings') renderUpdateStatus();
  }
  async function updateOmp() {
    if (S.ompUpdate.status === 'running') return;
    S.ompUpdate = { status: 'running' }; renderUpdateStatus();
    try { S.ompUpdate = await api('/omp-update', {}); }
    catch (e) { await refreshUpdater(); if (S.ompUpdate.status !== 'running') S.ompUpdate = { status: 'error', output: e.message }; }
    if (current().kind === 'settings') renderUpdateStatus();
  }

  // Settings and plugins render as soon as they arrive; the slow model list (`omp models --json`) only fills in chip labels afterwards.
  async function loadSettings() {
    claudeLoad = null; loadClaude(); if (S.claudeRaw === undefined) loadClaudeSettings(true);
    agyLoad = null; loadAgy();
    codexLoad = null; loadCodex();
    // Claude Code / Antigravity CLI / Codex CLI pages need none of OMP's settings, plugins or models.
    if (S.set.engine === 'codex') { renderSettings(); await codexLoad; return; }
    if (S.set.engine === 'claude') { renderSettings(); await Promise.all([claudeLoad, claudeSettingsLoad]); return; }
    if (S.set.engine === 'agy') { renderSettings(); await agyLoad; return; }
    // MCP servers load on their own: the first read imports OMP's SDK, which must not hold up the rest of the page.
    api('/mcp').then(m => { S.set.mcp = m; S.set.mcpError = ''; }, e => { S.set.mcpError = e.message; }).then(() => { if (current().kind === 'settings') renderSettings(); });
    const [d, p] = await Promise.all([api('/settings').catch(e => ({ _error: e.message })), api('/plugins').catch(e => ({ _error: e.message }))]);
    if (d._error) { S.set.error = d._error; if (S.set.data) toast(d._error, 'err'); } else { S.set.data = placeSettings(d); S.set.error = ''; }
    if (p._error) S.set.pluginError = p._error; else { S.set.plugins = p; S.set.pluginError = ''; }
    if (current().kind === 'settings') renderSettings();
    if (!S.models) ensureModels().then(() => { if (current().kind === 'settings') renderSettings(); }, () => {});
  }
  // OMP files the model role map under "internal", but it is the setting people look for first.
  const placeSettings = d => { for (const x of d.settings) if (MODEL_MAPS.has(x.key)) x.group = x.key === 'modelRoles' ? 'model' : 'tasks'; d.settings.sort((a, b) => (b.key === 'modelRoles') - (a.key === 'modelRoles')); return d; };
  // Settings search: the query's words; a row matches when its text (tags dropped) holds every one of them.
  function settingsQuery() { return S.set.q.trim().toLowerCase().split(/\s+/).filter(Boolean); }
  function matchesQuery(text, q = settingsQuery()) {
    if (!q.length) return true;
    const t = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e])).toLowerCase();
    return q.every(w => t.includes(w));
  }
  // A row of a hand-built section (Claude Code, Notifications, Enhance): shown when the search matches its text and,
  // with Changed only on, when it differs from its default.
  const rowShown = (text, changed) => (!S.set.changed || !!changed) && matchesQuery(text);
  function settingsView() {
    const q = settingsQuery();
    return (S.set.data?.settings || []).filter(x => (!S.set.changed || x.modified) && matchesQuery(x.key + ' ' + x.description + ' ' + human(x.key) + ' ' + (x.options || []).join(' '), q));
  }
  const settingGroups = d => GROUPS.map(g => g[0]).concat([...new Set(d.settings.map(x => x.group))].filter(g => !GROUPS.some(x => x[0] === g)));
  // claudeHtml: the Claude Code page's rendered HTML, so its menu dims the sections the search or Changed only left out.
  function renderSettingsChrome(claudeHtml = '') {
    if (S.set.engine === 'claude') {
      const nav = (id, label) => `<a href="#sg-${id}" data-setgroup="${id}" class="${claudeHtml.includes(`id="sg-${id}"`) ? '' : 'dim'}">${label}</a>`;
      const f = S.claudeSettings?.file;
      $('#setMeta').innerHTML = f ? `<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(f)}" title="Copy path" aria-label="Copy path ${esc(f)}">${esc(f)}</button>` : '';
      $('#setNav').innerHTML = nav('claude', 'Claude Code') + nav('claude-settings', 'settings.json') + nav('dashboard', 'Notifications &amp; editor') + nav('hotkeys', 'Hotkeys');
      return;
    }
    if (S.set.engine === 'agy') {
      const nav = (id, label) => `<a href="#sg-${id}" data-setgroup="${id}" class="${claudeHtml.includes(`id="sg-${id}"`) ? '' : 'dim'}">${label}</a>`;
      $('#setMeta').innerHTML = '';
      $('#setNav').innerHTML = nav('agy', 'Antigravity CLI') + nav('dashboard', 'Notifications &amp; editor') + nav('hotkeys', 'Hotkeys');
      return;
    }
    if (S.set.engine === 'codex') {
      const nav = (id, label) => `<a href="#sg-${id}" data-setgroup="${id}" class="${claudeHtml.includes(`id="sg-${id}"`) ? '' : 'dim'}">${label}</a>`;
      const f = (S.codexCfg || S.codex?.config)?.file;
      $('#setMeta').innerHTML = f ? `<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(f)}" title="Copy path" aria-label="Copy path ${esc(f)}">${esc(f)}</button>` : '';
      $('#setNav').innerHTML = nav('codex', 'Codex CLI') + nav('dashboard', 'Notifications &amp; editor') + nav('hotkeys', 'Hotkeys');
      return;
    }
    const d = S.set.data, plug = S.set.plugins?.plugins || [];
    const shown = d ? settingsView() : [];
    const changed = d ? d.settings.filter(x => x.modified).length : 0;
    $('#setMeta').innerHTML = `${d ? `<span>${d.settings.length} settings · ${changed} changed</span>${d.file ? `<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(d.file)}" title="Copy path" aria-label="Copy path ${esc(d.file)}">${esc(d.file)}</button>` : ''}` : ''}${S.set.plugins ? `<span>${plug.length} plugins</span>` : ''}`;
    const mcp = S.set.mcp?.servers || [];
    $('#setNav').innerHTML = `<a href="#sg-dashboard" data-setgroup="dashboard">Notifications &amp; editor</a><a href="#sg-hotkeys" data-setgroup="hotkeys">Hotkeys</a><a href="#sg-enhance" data-setgroup="enhance">Enhance</a><a href="#sg-plugins" data-setgroup="plugins">Plugins<span>${plug.filter(x => x.enabled).length}/${plug.length}</span></a><a href="#sg-mcp-servers" data-setgroup="mcp-servers">MCP servers<span>${mcp.filter(x => x.state === 'active').length}/${mcp.length}</span></a>` + (d ? settingGroups(d).filter(g => d.settings.some(x => x.group === g)).map(g => {
      const n = shown.filter(x => x.group === g).length, m = d.settings.filter(x => x.group === g && x.modified).length;
      return `<a href="#" data-setgroup="${esc(g)}" class="${n ? '' : 'dim'}">${esc(groupLabel(g))}<span>${m ? `<i title="${m} changed">●</i>` : ''}${n}</span></a>`;
    }).join('') : '');
  }
  function renderSettings() { renderSettingsBody(); spySettings(); }
  // Scroll-spy: the section nav marks the section at the top of the page while it scrolls.
  let setSpy = null, setSpyOn = '';
  function spySettings() {
    const nav = $('#setNav'), list = $('#setList');
    const mark = () => nav?.querySelectorAll('a[data-setgroup]').forEach(a => a.classList.toggle('on', 'sg-' + a.dataset.setgroup === setSpyOn));
    if (!nav || !list || typeof IntersectionObserver !== 'function') return;
    setSpy?.disconnect();
    setSpy = new IntersectionObserver(entries => {
      const top = entries.filter(x => x.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top && top.target.id !== setSpyOn) { setSpyOn = top.target.id; mark(); }
    }, { rootMargin: '0px 0px -70% 0px' });
    list.querySelectorAll('section[id^="sg-"]').forEach(s => setSpy.observe(s));
    mark();
  }
  function renderSettingsBody() {
    const d = S.set.data;
    if (S.set.engine === 'claude') {
      const html = claudeSection() + dashboardSection() + hotkeysSection();
      renderSettingsChrome(html);
      keepFocus($('#setList'), () => { $('#setList').innerHTML = html || '<div class="history-note">No settings match.</div>'; });
      return;
    }
    if (S.set.engine === 'agy') {
      const html = agySection() + dashboardSection() + hotkeysSection();
      renderSettingsChrome(html);
      keepFocus($('#setList'), () => { $('#setList').innerHTML = html || '<div class="history-note">No settings match.</div>'; });
      return;
    }
    if (S.set.engine === 'codex') {
      const html = codexSection() + dashboardSection() + hotkeysSection();
      renderSettingsChrome(html);
      keepFocus($('#setList'), () => { $('#setList').innerHTML = html || '<div class="history-note">No settings match.</div>'; });
      return;
    }
    if (!d && !S.set.plugins) { keepFocus($('#setList'), () => { $('#setList').innerHTML = dashboardSection() + hotkeysSection() + (S.set.error ? `<div class="msg system err"><div class="bubble">${esc(S.set.error)}</div></div>` : `<div role="status" aria-label="Reading OMP settings">${SKEL_SET(8)}</div>`); }); return; }
    renderSettingsChrome();
    const groups = d ? (() => { const by = new Map(settingGroups(d).map(g => [g, []])); for (const x of settingsView()) (by.get(x.group) || by.set(x.group, []).get(x.group)).push(x); return [...by].filter(([, list]) => list.length).map(([g, list]) => `<section class="set-group" id="sg-${esc(g)}"><h2>${esc(groupLabel(g))}${g === 'internal' ? ' <small>used by OMP itself; change with care</small>' : ''}</h2>${list.map(settingRow).join('')}</section>`).join(''); })() : (S.set.error ? `<div class="msg system err"><div class="bubble">${esc(S.set.error)}</div></div>` : '');
    // The other engines have their own pages (the tabs above); here their rows show only as search or Changed only results.
    const engines = S.set.q.trim() || S.set.changed ? claudeSection() + agySection() + codexSection() : '';
    keepFocus($('#setList'), () => { $('#setList').innerHTML = dashboardSection() + hotkeysSection() + enhanceSection() + pluginsSection() + mcpSection() + (groups || (d ? '<div class="history-note">No settings match.</div>' : '')) + engines; });
  }
  function hotkeysSection() {
    const q = settingsQuery(), h = hotkeys();
    const rows = HOTKEYS.filter(([a, label, desc]) => !q.length || q.every(w => ('hotkeys keyboard shortcuts ' + label + ' ' + desc + ' ' + h[a]).toLowerCase().includes(w))).filter(([a, , , def]) => !S.set.changed || h[a] !== def);
    if (!rows.length) return '';
    return `<section class="set-group" id="sg-hotkeys"><h2>Hotkeys <small>composer, while OMP is working · saved in this browser</small></h2><p class="set-desc">Comma-separated, e.g. <code>Ctrl+Enter, Alt+Q</code>. Modifiers: Ctrl, Alt, Shift, Meta/Cmd. Keys: a letter, digit, Enter, Space, Tab, Up/Down/Left/Right, Esc or F1–F12. Leave empty to turn off. Plain Enter always steers. Some browsers keep Ctrl+Q or Cmd+Q for themselves.</p>`
      + rows.map(([a, label, desc, def]) => `<div class="set-row ${h[a] !== def ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="hk-${a}-name">${esc(label)}${h[a] !== def ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">${esc(desc)}</div>${h[a] !== def ? `<div class="set-def">Default: <code>${esc(def || 'none')}</code></div>` : ''}</div>
        <div class="set-ctl"><input data-hotkey="${a}" aria-labelledby="hk-${a}-name" value="${esc(h[a])}" placeholder="None" spellcheck="false" autocomplete="off">${h[a] !== def ? `<button class="btn sm ghost" data-hotkeyreset="${a}" aria-label="Reset ${esc(label)} hotkey">Reset</button>` : ''}</div></div>`).join('') + '</section>';
  }
  function saveHotkey(action, value) {
    try { localStorage.setItem('omp-hotkeys', JSON.stringify({ ...hotkeys(), [action]: value })); } catch {}
    renderSettings(); toast('Saved hotkeys');
  }
  // ✨ Enhance: the model is OMP's `enhance` role (same entry as the Model roles row, picked with its own level);
  // without one it follows the composer's model and reasoning level.
  function enhanceSection() {
    const roles = S.set.data?.settings.find(s => s.key === 'modelRoles'), role = roles?.value?.enhance || '';
    const mode = S.store?.enhanceMode || 'full', tests = !!S.store?.enhanceTests, smoke = !!S.store?.enhanceSmoke, review = !!S.store?.enhanceVideoReview;
    const r = splitSel(role), label = role ? modelLabel(r.sel, r.thinking) || role : "Composer's model";
    const levels = S.models?.thinkingLevels || ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    // With a role, the row edits the role's `:level` suffix; no suffix means OMP's default level (shown, not offered).
    const lv = r.thinking;
    const opts = !lv ? [['', 'OMP default'], ...levels.map(l => [l, l])] : (levels.includes(lv) ? levels : [lv, ...levels]).map(l => [l, l]);
    const k = 'enhance prompt enhancer ';
    const rows = [
      rowShown(k + 'Mode full spec fast max best ' + ENHANCE_MODES.map(m => m[0] + ' ' + m[1]).join(' '), mode !== 'full') ? `<div class="set-row ${mode !== 'full' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-mode-name">Mode${mode !== 'full' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">${esc(ENHANCE_MODES.find(m => m[0] === mode)?.[2] || '')} Used by ✨ and Ctrl+Shift+E, saved by the companion.</div>${mode !== 'full' ? '<div class="set-def">Default: <code>Full spec</code></div>' : ''}</div>
        <div class="set-ctl"><select data-enhmode aria-labelledby="enh-mode-name">${ENHANCE_MODES.map(([v, t]) => `<option value="${v}" ${v === mode ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div></div>` : '',
      rowShown(k + 'Write new tests testing typecheck lint build', tests) ? `<div class="set-row ${tests ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-tests-name">Write new tests${tests ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">The enhanced prompt asks the agent to add tests for the new behaviour. Off: it only runs the repo's existing typecheck, lint, tests or build. Applies to every mode.</div>${tests ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhtests aria-labelledby="enh-tests-name" ${tests ? 'checked' : ''}><span></span></label></div></div>` : '',
      rowShown(k + 'Allow smoke runs app dev server browser', smoke) ? `<div class="set-row ${smoke ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-smoke-name">Allow smoke runs${smoke ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">The enhanced prompt lets the agent start the app, a dev server or a browser once to check the change. These runs can freeze the computer. Off: no smoke runs. Applies to every mode.</div>${smoke ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhsmoke aria-labelledby="enh-smoke-name" ${smoke ? 'checked' : ''}><span></span></label></div></div>` : '',
      rowShown(k + 'Preview before render video review render frames', review) ? `<div class="set-row ${review ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-review-name">Preview before render${review ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">For a requested final render, the enhanced prompt asks the agent to inspect key frames and preview the riskiest movement at low resolution before the final export. Takes extra rendering time. Off: no extra previews. Applies to Video only.</div>${review ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhreview aria-labelledby="enh-review-name" ${review ? 'checked' : ''}><span></span></label></div></div>` : '',
      rowShown(k + 'Model role composer', !!role) ? `<div class="set-row ${role ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-model-name">Model${role ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Composer's model: the model of the session (or New session) you enhance in. A picked model is saved as OMP's <code>enhance</code> model role, together with its reasoning level.</div></div>
        <div class="set-ctl">${roles ? `<button class="model-chip" data-mmkey="modelRoles" data-mmname="enhance" title="${esc(role || "Composer's model")}" aria-label="Enhance model: ${esc(label)}"><span aria-hidden="true">◆</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button>${role ? `<button class="btn sm ghost" data-mmdel="modelRoles" data-mmname="enhance">Use composer's model</button>` : ''}` : '<span class="muted">Needs OMP settings</span>'}</div></div>` : '',
      rowShown(k + 'Reasoning level thinking', !!role) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="enh-think-name">Reasoning level</div><div class="set-desc">${role ? `Saved with the <code>enhance</code> model role${lv ? '' : '. None set: OMP\'s default level applies, which may be slow. Pick one'}.` : "The composer's reasoning level: the level picked for the session (or New session) you enhance in."}</div></div>
        <div class="set-ctl">${role ? `<select data-enhthinking aria-labelledby="enh-think-name">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === lv ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : '<span class="muted">Composer\'s level</span>'}</div></div>` : '',
    ].join('');
    return rows ? `<section class="set-group" id="sg-enhance"><h2>✨ Enhance <small>prompt enhancer</small></h2>${rows}</section>` : '';
  }
  // Notifications (this browser's permission) and the editor "Open in editor" uses (saved by the companion).
  const EDITOR_LABELS = [['auto', 'Automatic (first found: VS Code, Cursor, Windsurf)'], ['vscode', 'VS Code'], ['vscode-insiders', 'VS Code Insiders'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf'], ['reveal', 'Show in folder']];
  function dashboardSection() {
    const ed = S.store?.editor || 'auto';
    const perm = isDesktop ? 'desktop' : typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
    const state = { desktop: 'The desktop app shows Windows notifications while its window is in the background.', unsupported: 'This browser has no notifications here (plain-HTTP LAN pages are not allowed to show them).', granted: 'On: this browser notifies you while the tab is in the background or shows another session.', denied: 'Blocked in this browser’s site settings. Allow notifications for this page there to turn them on.', default: 'Off: allow them to be told when a session finishes, fails or asks a question.' }[perm];
    const rows = [
      rowShown('dashboard Notifications desktop alerts tab title badge sessions waiting ' + state, false) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="dash-notify-name">Notifications</div><div class="set-desc">${esc(state)} The tab title always counts sessions waiting for you, e.g. <code>(2) OMP Control Room</code>.</div></div>
        <div class="set-ctl">${perm === 'default' ? '<button class="btn sm" data-act="notifyEnable" aria-describedby="dash-notify-name">Allow notifications</button>' : `<span class="muted">${perm === 'granted' ? 'On' : perm === 'desktop' ? 'Desktop app' : perm === 'denied' ? 'Blocked' : 'Unavailable'}</span>`}</div></div>` : '',
      rowShown('dashboard Open in editor vscode cursor windsurf reveal show in folder file manager links diffs ' + EDITOR_LABELS.map(e => e[1]).join(' '), ed !== 'auto') ? `<div class="set-row ${ed !== 'auto' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-editor-name">Open in editor${ed !== 'auto' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Where file links in diffs and tool calls open, on the computer running the companion. Editors open through their <code>vscode://</code>-style links; Show in folder selects the file in the file manager.</div>${ed !== 'auto' ? '<div class="set-def">Default: <code>Automatic</code></div>' : ''}</div>
        <div class="set-ctl"><select data-editor aria-labelledby="dash-editor-name">${EDITOR_LABELS.map(([v, t]) => `<option value="${v}" ${v === ed ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div></div>` : '',
      rowShown('dashboard Density compact comfortable rows spacing layout this device', density() !== 'compact') ? `<div class="set-row ${density() !== 'compact' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-density-name">Density${density() !== 'compact' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">How tightly session rows, bars and settings rows are spaced. Saved on this device.</div>${density() !== 'compact' ? '<div class="set-def">Default: <code>Compact</code></div>' : ''}</div>
        <div class="set-ctl"><span class="seg sm" role="group" aria-labelledby="dash-density-name">${['compact', 'comfortable'].map(d => `<button type="button" data-density="${d}" class="${density() === d ? 'on' : ''}" aria-pressed="${density() === d}">${d === 'compact' ? 'Compact' : 'Comfortable'}</button>`).join('')}</span></div></div>` : '',
      rowShown('dashboard Spell check prompts composer red underlines squiggles typing this device', S.spellcheck) ? `<div class="set-row ${S.spellcheck ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-spell-name">Spell check in prompts${S.spellcheck ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Browser spell-check underlines in the composer, the New session prompt and the steer, queued-message and handoff boxes. Off by default: prompts are full of paths and identifiers it marks as errors. Saved on this device.</div>${S.spellcheck ? '<div class="set-def">Default: <code>Off</code></div>' : ''}</div>
        <div class="set-ctl"><span class="seg sm" role="group" aria-labelledby="dash-spell-name">${[false, true].map(on => `<button type="button" data-spellcheck="${on}" class="${S.spellcheck === on ? 'on' : ''}" aria-pressed="${S.spellcheck === on}">${on ? 'On' : 'Off'}</button>`).join('')}</span></div></div>` : '',
      rowShown('dashboard devices access audit revoke Pair iOS app mobile phone iphone qr code tailscale omp://connect pairing link companion', false) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="dash-pair-ios-name">Devices &amp; access</div><div class="set-desc">Pair the iOS app or a browser, choose permissions, revoke a device and review its activity.</div></div>
        <div class="set-ctl"><button type="button" class="btn sm" data-act="pairIos" aria-describedby="dash-pair-ios-name">Manage devices</button></div></div>` : '',
    ].join('');
    return rows ? `<section class="set-group" id="sg-dashboard"><h2>Notifications &amp; editor <small>dashboard</small></h2>${rows}</section>` : '';
  }
  function qrSvg(text) {
    const bytes = new TextEncoder().encode(text);
    const V = [null,[21,16,10,1,16,0,0],[25,28,16,1,28,0,0],[29,44,26,1,44,0,0],[33,64,18,2,32,0,0],[37,86,24,2,43,0,0],[41,108,16,4,27,0,0],[45,124,18,4,31,0,0],[49,154,22,2,38,2,39],[53,182,22,3,36,2,37],[57,216,26,4,43,1,44],[61,254,30,1,50,4,51],[65,290,22,6,36,2,37],[69,334,22,8,37,1,38],[73,365,24,4,40,5,41]];
    let ver = 1;
    while (ver < V.length && bytes.length > V[ver][1] - (ver < 10 ? 2 : 3)) ver++;
    if (ver >= V.length) return '';
    const [n, cap, ecLen, b1, d1, b2, d2] = V[ver], bits = [], push = (v, len) => { for (let i = len - 1; i >= 0; i--) bits.push((v >> i) & 1); };
    push(4, 4); push(bytes.length, ver < 10 ? 8 : 16); for (const b of bytes) push(b, 8);
    push(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    for (let p = 0; bits.length < cap * 8; p++) push(p & 1 ? 0x11 : 0xec, 8);
    const cw = new Uint8Array(cap);
    for (let i = 0; i < cap; i++) { let v = 0; for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]; cw[i] = v; }
    const gfMul = (x, y) => { let r = 0; for (let i = 0; i < 8; i++) { if (y & 1) r ^= x; x = (x << 1) ^ (x & 0x80 ? 0x11d : 0); y >>= 1; } return r; };
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      let e = 1; for (let k = 0; k < i; k++) e = gfMul(e, 2);
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= gfMul(gen[j], e); }
      gen = next;
    }
    const rs = data => { const rem = new Uint8Array(ecLen); for (const b of data) { const f = b ^ rem[0]; rem.copyWithin(0, 1); rem[ecLen - 1] = 0; if (f) for (let i = 0; i < ecLen; i++) rem[i] ^= gfMul(gen[i + 1], f); } return rem; };
    const blocks = [], ecs = []; let off = 0;
    for (let i = 0; i < b1 + b2; i++) { const len = i < b1 ? d1 : d2, sl = cw.subarray(off, off + len); off += len; blocks.push(sl); ecs.push(rs(sl)); }
    const sbits = [];
    for (let i = 0; i < Math.max(d1, d2); i++) for (const bl of blocks) if (i < bl.length) for (let b = 7; b >= 0; b--) sbits.push((bl[i] >> b) & 1);
    for (let i = 0; i < ecLen; i++) for (const e of ecs) for (let b = 7; b >= 0; b--) sbits.push((e[i] >> b) & 1);
    const m = Array.from({ length: n }, () => new Int8Array(n).fill(-1)), fn = Array.from({ length: n }, () => new Uint8Array(n));
    const setFn = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) { m[r][c] = v ? 1 : 0; fn[r][c] = 1; } };
    const finder = (tr, tc) => { for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) setFn(tr + dr, tc + dc, dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))); };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    const AP = [[],[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66]][ver];
    for (const r of AP) for (const c of AP) if (m[r][c] === -1) for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    for (let i = 8; i < n - 8; i++) { setFn(6, i, (i & 1) === 0); setFn(i, 6, (i & 1) === 0); }
    setFn(n - 8, 8, 1);
    for (let i = 0; i < 9; i++) { if (m[8][i] === -1) setFn(8, i, 0); if (m[i][8] === -1) setFn(i, 8, 0); }
    for (let i = 0; i < 8; i++) { setFn(8, n - 1 - i, 0); if (i < 7) setFn(n - 1 - i, 8, 0); }
    if (ver >= 7) {
      let rem = ver; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      const vbits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) { const v = (vbits >> i) & 1; setFn(Math.floor(i / 3), n - 11 + (i % 3), v); setFn(n - 11 + (i % 3), Math.floor(i / 3), v); }
    }
    let bi = 0;
    for (let right = n - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let vert = 0; vert < n; vert++) { const r = ((right + 1) & 2) === 0 ? n - 1 - vert : vert; for (const c of [right, right - 1]) if (!fn[r][c]) m[r][c] = bi < sbits.length ? sbits[bi++] : 0; } }
    const maskBit = (k, r, c) => [(r+c)%2===0, r%2===0, c%3===0, (r+c)%3===0, (Math.floor(r/2)+Math.floor(c/3))%2===0, ((r*c)%2+(r*c)%3)===0, ((r*c)%2+(r*c)%3)%2===0, ((r+c)%2+(r*c)%3)%2===0][k];
    const drawFormat = (grid, mask) => {
      let rem = mask << 10; for (let i = 4; i >= 0; i--) if ((rem >> (i + 10)) & 1) rem ^= 0x537 << i;
      const f = ((mask << 10) | rem) ^ 0x5412, bit = k => (f >> k) & 1;
      for (let i = 0; i <= 5; i++) grid[8][i] = bit(14 - i);
      grid[8][7] = bit(8); grid[8][8] = bit(7); grid[7][8] = bit(6);
      for (let i = 0; i <= 5; i++) grid[5 - i][8] = bit(5 - i);
      for (let i = 0; i < 7; i++) grid[n - 1 - i][8] = bit(14 - i);
      for (let i = 0; i < 8; i++) grid[8][n - 8 + i] = bit(7 - i);
    };
    let best = null, bestScore = 1e9;
    for (let k = 0; k < 8; k++) {
      const g = m.map((row, r) => row.map((v, c) => fn[r][c] ? v : v ^ (maskBit(k, r, c) ? 1 : 0)));
      drawFormat(g, k);
      let pen = 0, dark = 0;
      for (let r = 0; r < n; r++) {
        let runR = 1, runC = 1;
        for (let c = 0; c < n; c++) {
          dark += g[r][c];
          if (c > 0) { if (g[r][c] === g[r][c - 1]) runR++; else { if (runR >= 5) pen += runR - 2; runR = 1; } if (g[c][r] === g[c - 1][r]) runC++; else { if (runC >= 5) pen += runC - 2; runC = 1; } }
          if (r < n - 1 && c < n - 1 && g[r][c] === g[r][c + 1] && g[r][c] === g[r + 1][c] && g[r][c] === g[r + 1][c + 1]) pen += 3;
        }
        if (runR >= 5) pen += runR - 2; if (runC >= 5) pen += runC - 2;
      }
      pen += Math.floor(Math.abs(dark * 100 / (n * n) - 50) / 5) * 10;
      if (pen < bestScore) { bestScore = pen; best = g; }
    }
    const paths = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (best[r][c]) paths.push(`M${c + 4},${r + 4}h1v1h-1z`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 8} ${n + 8}" width="220" height="220" shape-rendering="crispEdges" style="background:#fff;padding:4px;border-radius:12px;display:block"><path fill="#111" d="${paths.join('')}"/></svg>`;
  }
  async function openPairIos() {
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
  async function saveEditor(editor) {
    try { await api('/editor', { editor }); if (S.store) S.store.editor = editor; toast('Saved editor'); }
    catch (e) { toast(e.message, 'err'); }
    if (current().kind === 'settings') renderSettings();
  }
  function saveEnhanceThinking(thinking) {
    const x = S.set.data?.settings.find(s => s.key === 'modelRoles'), role = x?.value?.enhance;
    if (role && thinking) saveSetting('modelRoles', { ...x.value, enhance: splitSel(role).sel + ':' + thinking });
  }
  // Applied at once (✨ title, every composer's picker), then saved; a failed save puts the previous mode back.
  async function saveEnhanceMode(mode) {
    const prev = S.store?.enhanceMode || 'full';
    const redraw = () => { if (current().kind === 'settings') renderSettings(); else refreshComposer(); };
    if (S.store) S.store.enhanceMode = mode;
    redraw();
    try { await api('/enhance-mode', { mode }); }
    catch (e) { if (S.store) S.store.enhanceMode = prev; toast(e.message, 'err'); redraw(); }
  }
  // Write new tests / Allow smoke runs / Preview before render: applied at once, then saved; a failed save puts the previous value back.
  async function saveEnhanceCheck(key, on) {
    const prop = { tests: 'enhanceTests', smoke: 'enhanceSmoke', videoReview: 'enhanceVideoReview' }[key], prev = !!S.store?.[prop];
    if (S.store) S.store[prop] = on;
    renderSettings();
    try { await api('/enhance-mode', { [key]: on }); }
    catch (e) { if (S.store) S.store[prop] = prev; toast(e.message, 'err'); renderSettings(); }
  }
  function settingRow(x) {
    const id = setId(x.key), long = x.description?.length > 220, open = S.set.descOpen.has(x.key);
    return `<div class="set-row ${x.modified ? 'mod' : ''}${S.set.saving.has(x.key) ? ' saving' : ''}" data-row="${esc(x.key)}">
      <div class="set-info"><div class="set-name" id="${id}-name">${x.key.includes('.') ? `<span class="set-parent">${esc(x.key.split('.').slice(0, -1).map(human).join(' › '))} ›</span>` : ''}${esc(human(x.key))}${x.modified ? '<span class="tag mod">changed</span>' : ''}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.key)}" title="Copy key" aria-label="Copy key ${esc(x.key)}"><code class="set-key">${esc(x.key)}</code></button>
        ${x.description ? `<div class="set-desc${long ? ' long' : ''}${open ? ' open' : ''}" id="${id}-desc">${esc(x.description)}</div>${long ? `<button type="button" class="btn-reset set-more muted" data-desc aria-expanded="${open}" aria-controls="${id}-desc">${open ? 'Show less' : 'Show more'}</button>` : ''}` : ''}
        ${x.modified && !x.sensitive && x.default !== undefined ? `<div class="set-def">Default: <code>${esc(fmtVal(x.default).slice(0, 200))}</code></div>` : ''}</div>
      <div class="set-ctl">${settingControl(x)}${x.modified || (x.sensitive && x.isSet) ? `<button class="btn sm ghost" data-setreset="${esc(x.key)}" title="Remove from config.yml and use OMP's default" aria-label="Reset ${esc(human(x.key))}">Reset</button>` : ''}</div></div>`;
  }
  function settingControl(x) {
    const k = esc(x.key), v = x.value, lb = `aria-labelledby="${setId(x.key)}-name"`;
    if (x.choices?.length) {
      const options = x.choices.map(o => `<option value="${esc(o.value)}"${v === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
      if (x.key === 'live.voice') return `<input data-set="${k}" data-kind="string" ${lb} value="${esc(v ?? '')}" placeholder="Account default" list="liveVoices" spellcheck="false"><datalist id="liveVoices">${options}</datalist>`;
      return `<select data-set="${k}" data-kind="string" ${lb}>${v && !x.choices.some(o => o.value === v) ? `<option selected>${esc(v)}</option>` : ''}${options}</select>`;
    }
    if (x.sensitive) return `<input type="password" data-set="${k}" data-kind="string" ${lb} placeholder="${x.isSet ? '•••••• set. Type to replace' : x.type === 'record' || x.type === 'array' ? 'Not set (JSON)' : 'Not set'}" autocomplete="new-password">`;
    if (x.type === 'boolean') return `<label class="switch"><input type="checkbox" data-set="${k}" data-kind="boolean" ${lb} ${v ? 'checked' : ''}><span></span></label>`;
    if (x.type === 'enum' || x.options) {
      const opts = [...(x.options || [])];
      if (v !== undefined && !opts.includes(String(v))) opts.unshift(String(v));
      return `<select data-set="${k}" data-kind="string" ${lb}>${v === undefined ? '<option value="" selected>Not set</option>' : ''}${opts.map(o => `<option ${String(v) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    if (x.type === 'number') return `<input type="number" step="any" data-set="${k}" data-kind="number" ${lb} value="${v ?? ''}" placeholder="Not set">`;
    if (x.type === 'record' && MODEL_MAPS.has(x.key)) {
      const entries = Object.entries(v || {});
      return `<div class="model-map">${entries.map(([name, sel]) => { const s = splitSel(sel), label = modelLabel(s.sel, s.thinking) || sel; return `<div class="mm-row"><span class="mm-name">${esc(name)}</span><button class="model-chip" data-mmkey="${k}" data-mmname="${esc(name)}" title="${esc(sel)}" aria-label="${esc(name)} model: ${esc(label)}"><span aria-hidden="true">◆</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button><button class="btn sm ghost" data-mmdel="${k}" data-mmname="${esc(name)}" title="Remove" aria-label="Remove ${esc(name)}">✕</button></div>`; }).join('')}
        <form class="mm-add" data-mmadd="${k}"><input placeholder="${x.key === 'modelRoles' ? 'Add role (e.g. plan, commit)' : 'Add agent name'}" aria-label="${x.key === 'modelRoles' ? 'New role name' : 'New agent name'}" spellcheck="false"><button class="btn sm">Add…</button></form></div>`;
    }
    // One-per-line only when the value is (or defaults to) a list of strings; empty lists of objects need the JSON editor.
    if (x.type === 'array' && (v === undefined || stringList(v)) && (v?.length || (stringList(x.default) && x.default.length))) return `<textarea data-set="${k}" data-kind="lines" ${lb} rows="${Math.min(8, Math.max(2, (v || []).length + 1))}" placeholder="One per line" spellcheck="false">${esc((v || []).join('\n'))}</textarea>`;
    if (x.type === 'array' || x.type === 'record') return `<textarea data-set="${k}" data-kind="json" ${lb} rows="${Math.min(10, Math.max(2, JSON.stringify(v ?? (x.type === 'array' ? [] : {}), null, 2).split('\n').length))}" spellcheck="false">${esc(JSON.stringify(v ?? (x.type === 'array' ? [] : {}), null, 2))}</textarea>`;
    return `<input data-set="${k}" data-kind="string" ${lb} value="${esc(v ?? '')}" placeholder="Not set" spellcheck="false">`;
  }
  async function saveSetting(key, value, reset) {
    S.set.saving.add(key);
    document.querySelector(`[data-row="${CSS.escape(key)}"]`)?.classList.add('saving');
    try {
      S.set.data = placeSettings(await api(reset ? '/settings/reset' : '/settings', reset ? { key } : { key, value }));
      S.set.saving.delete(key); S.advCfg = null;
      redrawRow(key, true);
      const es = $('#sg-enhance'); if (key === 'modelRoles' && es) es.outerHTML = enhanceSection();
      toast(reset ? `Reset ${key}` : `Saved ${key}`);
      if (/^modelRoles$|^defaultThinkingLevel$|^enabledModels$|Providers$/.test(key)) { S.models = null; modelsReq = null; ensureModels().then(() => { if (current().kind === 'settings') renderSettings(); }, () => {}); }
      if (current().kind === 'settings') renderSettingsChrome();
    } catch (e) {
      S.set.saving.delete(key);
      toast(e.message, 'err');
      redrawRow(key);
    }
  }
  function settingInput(el) {
    const key = el.dataset.set, kind = el.dataset.kind;
    const x = S.set.data?.settings.find(s => s.key === key);
    if (!x) return;
    if (kind === 'boolean') return saveSetting(key, el.checked);
    const raw = el.value;
    if (kind === 'number') { if (el.validity?.badInput) return toast('Enter a number', 'err'); if (raw.trim() === '') return x.value === undefined ? null : saveSetting(key, null, true); const n = Number(raw); if (!isFinite(n)) return toast('Enter a number', 'err'); return n === x.value ? null : saveSetting(key, n); }
    if (kind === 'lines') { const list = raw.split('\n').map(s => s.trim()).filter(Boolean); return JSON.stringify(list) === JSON.stringify(x.value || []) ? null : saveSetting(key, list); }
    if (kind === 'json') { let v; try { v = JSON.parse(raw); } catch { el.classList.add('bad'); return toast('That is not valid JSON', 'err'); } el.classList.remove('bad'); return JSON.stringify(v) === JSON.stringify(x.value) ? null : saveSetting(key, v); }
    if (x.sensitive) {
      if (!raw) return;
      let v = raw;
      if (x.type === 'record' || x.type === 'array') { try { v = JSON.parse(raw); } catch { return toast('That is not valid JSON', 'err'); } }
      el.value = ''; return saveSetting(key, v);
    }
    if (raw === '' && x.value !== undefined) return saveSetting(key, null, true);
    if (raw !== (x.value ?? '')) return saveSetting(key, raw);
  }
  function pickMapModel(key, name) {
    const x = S.set.data?.settings.find(s => s.key === key);
    if (!x) return; // settings are reloading: saving now would replace the whole map
    const cur = splitSel((x.value || {})[name] || '');
    openPicker({ model: cur.sel, thinking: cur.thinking, allowDefault: false, apply: (sel, th) => {
      const y = S.set.data?.settings.find(s => s.key === key);
      if (!y) return toast('Settings are reloading. Try again in a moment.', 'err');
      saveSetting(key, { ...(y.value || {}), [name]: sel + (th ? ':' + th : '') });
    } });
  }
  function pluginBase(id) { return String(id).split('@')[0]; }
  function pluginsSection() {
    const p = S.set.plugins;
    let inner;
    if (!p) inner = S.set.pluginError ? `<div class="msg system err"><div class="bubble">${esc(S.set.pluginError)}</div></div>` : '<div class="working"><span class="spinner"></span> Reading OMP plugins…</div>';
    else {
      const q = settingsQuery();
      const match = x => !q.length || q.every(w => (x.id + ' ' + (x.description || '') + ' ' + (x.version || '')).toLowerCase().includes(w));
      const installed = p.plugins.filter(match);
      const known = new Set(p.plugins.map(x => pluginBase(x.id).toLowerCase()));
      const avail = (p.available || []).filter(a => match(a) && !known.has(pluginBase(a.id).toLowerCase()));
      inner = `<form class="mm-add" data-plugininstall style="max-width:1000px;margin-bottom:10px"><input aria-label="Install a plugin" placeholder="Install a plugin… (e.g. owner/repo or name@version)" spellcheck="false" autocomplete="off"><button class="btn sm">Install</button></form>`
        + (installed.map(pluginRow).join('') || '<div class="history-note">No installed plugins match.</div>')
        + (avail.length ? '<div class="section-label" style="margin-top:10px">Available</div>' + avail.map(a => `<div class="set-row${S.set.pluginSaving.has(a.id) ? ' saving' : ''}" data-plugin="${esc(a.id)}"><div class="set-info"><div class="set-name" id="${setId(a.id)}-plugin">${esc(pluginBase(a.id))}</div><code class="set-key" title="Plugin id">${esc(a.id)}</code>${a.description ? `<div class="set-desc">${esc(a.description)}</div>` : ''}</div><div class="set-ctl"><button class="btn sm" data-pluginaction="install" data-plugin="${esc(a.id)}" aria-label="Install ${esc(pluginBase(a.id))}">Install</button></div></div>`).join('') : '');
    }
    return `<section class="set-group" id="sg-plugins"><h2>Plugins</h2><p class="set-desc">Turning a plugin off doesn't affect copies of its skills installed elsewhere, such as <code>~/.agents/skills</code>. To turn a skill off everywhere, add its name to <code>skills.ignoredSkills</code>. Run <code>/reload-plugins</code> or restart sessions to apply changes.</p>${inner}</section>`;
  }
  function pluginRow(x) {
    return `<div class="set-row${x.enabled ? '' : ' mod'}${S.set.pluginSaving.has(x.id) ? ' saving' : ''}" data-plugin="${esc(x.id)}"><div class="set-info"><div class="set-name" id="${setId(x.id)}-plugin">${esc(pluginBase(x.id))}${x.enabled ? '' : '<span class="tag mod">disabled</span>'}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.id)}" title="Copy plugin id" aria-label="Copy plugin id ${esc(x.id)}"><code class="set-key">${esc(x.id)}${x.version ? ` · ${esc(x.version)}` : ''}</code></button>${x.description ? `<div class="set-desc">${esc(x.description)}</div>` : ''}</div><div class="set-ctl"><label class="switch" title="${x.enabled ? 'Disable' : 'Enable'}"><input type="checkbox" data-plugin-toggle="${esc(x.id)}" aria-labelledby="${setId(x.id)}-plugin" ${x.enabled ? 'checked' : ''}><span></span></label><button class="btn sm ghost" data-pluginaction="uninstall" data-plugin="${esc(x.id)}" title="Uninstall this plugin" aria-label="Remove ${esc(pluginBase(x.id))}">Remove</button></div></div>`;
  }
  async function savePlugin(action, id) {
    if (S.set.pluginSaving.has(id)) return;
    S.set.pluginSaving.add(id);
    document.querySelector(`[data-plugin="${CSS.escape(id)}"]`)?.classList.add('saving');
    try {
      S.set.plugins = await api('/plugins', { action, id });
      S.set.pluginError = '';
      toast(action === 'install' ? `Installed ${id}` : action === 'uninstall' ? `Removed ${id}` : action === 'enable' ? `Enabled ${id}` : `Disabled ${id}`);
    } catch (e) { toast(e.message, 'err'); }
    S.set.pluginSaving.delete(id);
    if (current().kind === 'settings') renderSettings();
  }
  // ---------- settings: MCP servers ----------
  // A server is keyed by project id (empty for user-level configs) and name: a project can define a name the user config has too.
  const mcpKey = x => `${x.project?.id || ''}|${x.name}`;
  function mcpSection() {
    const m = S.set.mcp;
    let inner;
    if (!m) inner = S.set.mcpError ? `<div class="msg system err"><div class="bubble">${esc(S.set.mcpError)}</div></div>` : '<div class="working"><span class="spinner"></span> Reading OMP MCP servers…</div>';
    else if (!m.servers.length) inner = `<div class="history-note"><span>No MCP servers configured. Add one with <code>/mcp add</code> in a session, or in <code>${esc(m.userFile || '~/.omp/agent/mcp.json')}</code> or a project's <code>.mcp.json</code>.</span></div>`;
    else {
      const q = settingsQuery();
      const match = x => !q.length || q.every(w => [x.name, x.command, ...(x.args || []), x.url, x.source.path, x.source.providerName, x.project?.name].filter(Boolean).join(' ').toLowerCase().includes(w));
      const groups = new Map();
      for (const x of m.servers.filter(match)) { const g = x.project ? `Project ${x.project.name}` : 'User'; (groups.get(g) || groups.set(g, []).get(g)).push(x); }
      inner = [...groups].map(([g, list]) => `<div class="section-label" style="margin-top:10px">${esc(g)}</div>${list.map(x => mcpRow(x, m)).join('')}`).join('') || '<div class="history-note">No MCP servers match.</div>';
      if (!m.projectConfig && m.servers.some(x => x.project)) inner = '<p class="set-desc"><code>mcp.enableProjectConfig</code> is off, so OMP does not load the project servers below.</p>' + inner;
    }
    const warn = m?.warnings?.length ? `<div class="set-desc">${m.warnings.map(w => esc(w)).join('<br>')}</div>` : '';
    return `<section class="set-group" id="sg-mcp-servers"><h2>MCP servers</h2><p class="set-desc">Servers OMP finds in its own <code>mcp.json</code> files, a project's <code>.mcp.json</code> and configs of other tools it imports. Each shows the file it comes from. Switching one off or on writes that file when it is OMP's own (<code>mcp.json</code>, <code>.omp/mcp.json</code>, <code>.mcp.json</code>); for another tool's file it goes to the <code>disabledServers</code> / <code>enabledServers</code> lists in the user <code>mcp.json</code>. Changes apply to new or restarted sessions.</p>${warn}${inner}</section>`;
  }
  function mcpRow(x, m) {
    const key = mcpKey(x), id = setId(key) + '-mcp';
    const tag = x.state === 'active' ? '' : `<span class="tag mod" title="${esc(x.reason)}">${x.state === 'shadowed' ? 'overridden' : x.enabled ? 'not loaded' : 'disabled'}</span>`;
    const target = x.writable ? x.source.path : (m.userFile || 'the user mcp.json');
    const conn = x.transport === 'stdio' ? [x.command, ...(x.args || [])].filter(Boolean).join(' ') : x.url || '';
    const facts = [
      x.cwd && `cwd ${x.cwd}`,
      x.env && `env: ${x.env.join(', ')}`,
      x.headers && `headers: ${x.headers.join(', ')}`,
      x.timeout !== undefined && `timeout ${x.timeout} ms`,
      x.auth && `auth: ${x.auth}`,
      x.oauth && 'OAuth client settings',
      x.requestIdFormat && `request ids: ${x.requestIdFormat}`,
      x.instructions === false && 'server instructions off',
    ].filter(Boolean);
    const ctl = x.state === 'shadowed'
      ? '<span class="set-desc">overridden</span>'
      : `<label class="switch" title="${x.enabled ? 'Disable' : 'Enable'} (saved to ${esc(target)})"><input type="checkbox" data-mcp-toggle="${esc(key)}" aria-labelledby="${id}" ${x.enabled ? 'checked' : ''}><span></span></label>`;
    return `<div class="set-row${x.state === 'active' ? '' : ' mod'}${S.set.mcpSaving.has(key) ? ' saving' : ''}" data-mcp="${esc(key)}"><div class="set-info"><div class="set-name" id="${id}">${esc(x.name)}${tag}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.source.path)}" title="Copy config path" aria-label="Copy config path ${esc(x.source.path)}"><code class="set-key">${esc(x.source.providerName)} · ${esc(x.source.path)}</code></button><div class="set-desc"><code>${esc(x.transport)}</code> ${esc(conn)}</div>${facts.length ? `<div class="set-desc">${esc(facts.join(' · '))}</div>` : ''}${x.reason ? `<div class="set-desc">${x.state === 'shadowed' ? 'Overridden: ' : 'Not loaded: '}${esc(x.reason)}</div>` : ''}${x.writable || x.state === 'shadowed' ? '' : `<div class="set-desc">Another tool's file: on/off is saved to <code>${esc(target)}</code></div>`}</div><div class="set-ctl">${ctl}</div></div>`;
  }
  async function saveMcp(key, enabled) {
    const x = S.set.mcp?.servers.find(s => mcpKey(s) === key);
    if (!x || S.set.mcpSaving.has(key)) return;
    S.set.mcpSaving.add(key);
    document.querySelector(`[data-mcp="${CSS.escape(key)}"]`)?.classList.add('saving');
    try {
      S.set.mcp = await api('/mcp', { action: enabled ? 'enable' : 'disable', name: x.name, ...(x.project ? { project: x.project.id } : {}) });
      S.set.mcpError = '';
      toast(`${enabled ? 'Enabled' : 'Disabled'} ${x.name} · applies to new or restarted sessions`);
    } catch (e) { toast(e.message, 'err'); }
    S.set.mcpSaving.delete(key);
    if (current().kind === 'settings') renderSettings();
  }

  // ---------- home / new session ----------
  function buildHome() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">☰</button><div class="title-block"><h1>New session</h1></div></div><div class="home"><div class="home-inner" id="home"></div></div>`;
    renderHome();
    if (!S.home.roots) loadRoots();
  }
  function loadRoots() {
    S.home.browseError = '';
    if (current().kind === 'home') renderHome();
    api('/browse').then(r => { S.home.roots = r.roots; S.home.recent = r.recent; }, e => { S.home.browseError = e.message; }).then(() => { if (current().kind === 'home') renderHome(); });
  }
  const folderListHtml = () => { const f = S.home.filter.toLowerCase(); return S.home.listing.dirs.filter(d => d.name.toLowerCase().includes(f)).map(d => `<button data-go="${esc(d.path)}">${esc(d.name)}</button>`).join('') || `<div class="sub" style="padding:6px 8px;margin:0">${f ? 'No match' : 'No subfolders'}</div>`; };
  // Typing in the filter only redraws the list, so the input (and any IME composition) stays intact.
  function renderFolderList() { const el = $('.folder-list'); if (el && S.home.listing) setIfChanged(el, folderListHtml()); }
  const homeRecentHtml = () => {
    const recent = items().filter(it => !it.archived && !it.hiddenWs).slice(0, 5);
    const need = it => it.needsReview ? '<span class="st ask">Waiting for answer</span> · ' : ['running', 'queued', 'review', 'error'].includes(it.status) ? `<span class="st ${it.status}">${esc(STATUS[it.status] || it.status)}</span> · ` : '';
    return recent.length ? `<div class="section-label">Pick up where you left off</div><div class="home-sessions">${recent.map(it => `
        <button class="item ${it.status === 'history' ? 'history' : ''}" data-key="${esc(it.key)}"><span class="dot ${it.needsReview ? 'ask' : it.status}"></span><span class="t">${esc(it.title)}</span><span class="ago">${esc(ago(it.at))}</span><span class="row2"><span class="m">${need(it)}<span class="pf" style="--pc:${esc(it.color)}">${esc(it.folder)}</span>${it.model ? ` · <span class="mdl">${esc(modelLabel(it.model, it.thinking))}</span>` : ''}</span></span></button>`).join('')}</div>` : '';
  };
  // Registered workspaces as cards (live branch, what works, what waits for you), most recently used first; folders known
  // only from OMP's history stay chips below.
  function homeWsHtml() {
    const h = S.home, l = h.listing, byCwd = new Map(); // items by folder, in items() order: one pass, not one per workspace
    for (const it of items()) { const k = norm(it.cwd); (byCwd.get(k) || byCwd.set(k, []).get(k)).push(it); }
    // items() is newest interaction first, so each workspace's first row is its latest: the sidebar's order, per workspace.
    const ws = (S.store?.projects || []).filter(p => !p.hidden).map(p => { const mine = byCwd.get(norm(p.path)) || []; return { p, mine, at: mine[0]?.at || '' }; }).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, 9);
    const cards = ws.map(({ p, mine, at }) => {
      const w = mine.filter(it => it.working && !it.needsReview).length, r = mine.filter(needsYou).length, branch = p.branch && p.branch !== 'workspace' ? p.branch : '';
      const sel = l && norm(l.path) === norm(p.path);
      return `<button type="button" class="ws-card${sel ? ' sel' : ''}" data-go="${esc(p.path)}" style="--pc:${esc(p.color)}" title="${esc(p.path)}"${sel ? ' aria-current="true"' : ''}><span class="ws-card-head"><span class="swatch" aria-hidden="true"></span><b>${esc(p.name)}</b></span><span class="ws-card-meta">${branch ? '⎇ ' + esc(branch) : 'Folder'}${at ? ' · ' + esc(ago(at)) : ''}</span><span class="ws-card-stats">${w ? `<span class="gs working">${w}</span> working` : ''}${w && r ? ' · ' : ''}${r ? `<span class="gs review">${r}</span> waiting for you` : ''}${!w && !r ? plural(mine.length, '1 session', 'sessions') : ''}</span></button>`;
    });
    const known = new Set((S.store?.projects || []).map(p => norm(p.path)));
    const others = (h.recent || []).filter(r => !r.project && !known.has(norm(r.path)));
    const chips = others.map(r => `<button class="chip ${l && norm(l.path) === norm(r.path) ? 'sel' : ''}" data-go="${esc(r.path)}" title="${esc(r.path)}">${esc(r.name)} <small>${esc(ago(r.lastUsed))}</small></button>`).join('');
    const fallback = h.roots ? '<span class="sub flush">None yet</span>' : h.browseError ? `<span class="sub flush">Could not list folders: ${esc(h.browseError)}</span> <button type="button" class="btn sm" data-act="homeRetry">Retry</button>` : '<span class="spinner"></span>';
    return (cards.length ? `<div class="section-label">Your workspaces</div><div class="ws-cards">${cards.join('')}</div>` : '')
      + (chips || !cards.length ? `<div class="section-label">${cards.length ? 'Other recent folders' : 'Recent folders'}</div><div class="chips">${chips || fallback}</div>` : '');
  }
  // Polls call this on the home view so the recent sessions' and workspaces' status stays current.
  function renderHomeRecent() { const el = $('#homeRecent'); if (el) setIfChanged(el, homeRecentHtml()); const ws = $('#homeWs'); if (ws) setIfChanged(ws, homeWsHtml()); }
  function renderHome() {
    const el = $('#home');
    if (!el) return;
    if (S.role === 'read') {
      el.innerHTML = '<h2>Read-only access</h2><p>Select a conversation in Sessions to read it.</p><div id="homeRecent"></div>';
      renderHomeRecent();
      return;
    }
    const h = S.home, l = h.listing;
    const active = document.activeElement, heCur = $('#homeEnhance');
    if (l && active?.tagName === 'SELECT' && el.contains(active) && heCur?.contains(active)) {
      renderHomeRecent();
      setIfChanged(heCur, enhanceButton(S.view, h.prompt));
      if (!active._homeDeferred) {
        active._homeDeferred = true;
        active.addEventListener('blur', () => {
          active._homeDeferred = false;
          if (current().kind === 'home') setTimeout(() => { if (current().kind === 'home') renderHome(); }, 0);
        }, { once: true });
      }
      return;
    }
    const stripHtml = attachPreviewHtml(attached()), enhanceHtml = enhanceButton(S.view, h.prompt), eng = homeEngine(), cc = eng === 'claude', ag = eng === 'agy', cx = eng === 'codex', cli = cc || ag || cx, engLabel = cc ? 'Claude Code' : ag ? 'Antigravity CLI' : cx ? 'Codex' : 'OMP';
    if (!S.claude) loadClaude();
    if (!S.agy) loadAgy();
    if (!S.codex) loadCodex();
    const html = `
      <div><h2>Where do you want to <em>work</em>?</h2></div>
      <p class="sub">Pick a workspace, say what to do, press Enter.<span class="kbd-hint"> <kbd>Ctrl</kbd> <kbd>K</kbd> jumps to any session or folder.</span></p>
      <div id="homeWs">${homeWsHtml()}</div>
      ${l ? `
      <div>
        <div class="picked" style="margin-bottom:8px"><span>Working in</span><b>${esc(base(l.path))}</b>${l.isGit ? '<span class="tag">git</span>' : ''}<span id="isoTag">${h.isolate ? `<span class="tag" title="${esc(isolateHint(cli, true, isoMode(l)))}">${isoMode(l) === 'copy' ? 'folder copy' : 'worktree'}</span>` : ''}</span></div>
        ${engineHtml()}
        <div class="composer home-composer">
          <div class="slash" id="slash" role="listbox" aria-label="Slash commands" hidden></div>
          <input id="imageInput" type="file" multiple hidden>
          <div class="attach-preview" id="imagePreview"${stripHtml ? '' : ' hidden'}>${stripHtml}</div>
          <textarea id="homePrompt" rows="3" aria-label="Initial prompt" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-autocomplete="list" aria-controls="slash"${spell()} placeholder="What should ${engLabel} do in ${esc(base(l.path))}? Type / for commands${cli ? '' : ' and skills'} (optional).">${esc(h.prompt)}</textarea>
          <div class="composer-bar">
            ${cc ? claudeModelChip(h.claudeModel || S.claude?.prefs?.model || 'sonnet', h.claudeEffort) : ag ? agyModelChip(h.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon', h.agyEffort) : cx ? codexModelChip(h.codexModel || S.codex?.prefs?.model || '', h.codexEffort) : modelChip(h.model, h.thinking, defaultLabel()) + fastChip(h.model, h.fast) + voiceStartButton(S.sending.has(S.view))}
            <button class="btn sm ghost attach-btn" data-act="attach" type="button" aria-label="Attach images, PDFs, videos or other files" title="Attach images, PDFs, videos or other files">＋ Attach</button>
            <button class="btn sm ghost${launchCount(h.launch) ? ' on' : ''}" data-act="homeLaunch" type="button" title="${cx ? 'Codex CLI launch options: mode, time limit, extra folders, system prompt…' : cli ? `${engLabel} launch options: permissions, allowed tools, extra folders, system prompt…` : 'OMP launch options: approvals, tools, extra folders, model roles…'}"><span aria-hidden="true">⚙</span> Options${launchCount(h.launch) ? ` · ${launchCount(h.launch)}` : ''}</button>
            <span class="hint">${cli ? '' : `<label class="check" title="Advisor: a second model that reviews each turn"><input type="checkbox" id="homeAdvisor" ${(h.advisor ?? S.advCfg?.enabled) ? 'checked' : ''}> Advisor</label>`}<label class="check" title="${cli ? `Auto-approve: answer ${engLabel}’s permission asks with Allow once from the first turn.` : 'Auto-approve: answer OMP&#39;s tool-approval and computer-control prompts with Approve from the first turn. Questions and provider safety checks still ask you.'}"><input type="checkbox" id="homeAutoApprove" ${h.autoApprove ? 'checked' : ''}> Auto-approve</label><label class="check" title="${esc(isolateHint(cli, !!h.isolate, isoMode(l)))}"><input type="checkbox" id="isolate" aria-describedby="isoHint" ${h.isolate ? 'checked' : ''}> ${isoMode(l) === 'copy' ? 'Isolated folder copy' : 'Isolated git worktree'}</label></span>
            <span id="homeEnhance">${enhanceHtml}</span>
            <button class="btn primary" data-act="start" ${S.sending.has(S.view) || attachLoading(attached()) ? 'disabled' : ''}${attachLoading(attached()) ? ' title="Wait until the attachments finish loading"' : ''}>${S.sending.has(S.view) ? (h.isolate && isoMode(l) === 'copy' ? 'Copying the folder…' : 'Starting…') : 'Start session ↵'}</button>
          </div>
        </div>
        <div class="iso-hint muted" id="isoHint"${h.isolate ? '' : ' hidden'}>${h.isolate ? isoHintHtml(l, cli) : ''}</div>
      </div>` : ''}
      <div class="folder-box">
        <form class="folder-head" id="pathForm">
          ${l?.parent ? `<button type="button" class="btn sm" data-go="${esc(l.parent)}" title="Parent folder">↑</button>` : ''}
          <input id="pathInput" aria-label="Folder path" placeholder="Paste or type a folder path, e.g. C:\\Users\\you\\code\\app" value="${esc(h.path ?? l?.path ?? '')}" spellcheck="false">
          <button class="btn sm">Open</button>
          ${l ? `<button type="button" class="btn sm mkdir-btn${h.mkdirOpen ? ' on' : ''}" data-act="mkdirOpen" title="New folder inside ${esc(l.path)}" aria-label="New folder" aria-expanded="${h.mkdirOpen ? 'true' : 'false'}"><span aria-hidden="true">＋</span><span class="mkdir-label"> New folder</span></button>` : ''}
        </form>
        ${l && h.mkdirOpen ? `
          <form class="folder-new" id="mkdirForm">
            <input id="mkdirName" aria-label="New folder name" placeholder="New folder in ${esc(base(l.path))}" value="${esc(h.mkdirName || '')}" spellcheck="false" autocomplete="off" maxlength="255">
            <button class="btn sm primary"${h.mkdirBusy ? ' disabled' : ''}>${h.mkdirBusy ? 'Creating…' : 'Create'}</button>
            <button type="button" class="btn sm ghost" data-act="mkdirCancel">Cancel</button>
          </form>` : ''}
        ${l ? `
          <input class="folder-filter" id="folderFilter" aria-label="Filter subfolders" placeholder="Filter ${l.dirs.length} subfolders…" value="${esc(h.filter)}">
          <div class="folder-list">${folderListHtml()}</div>`
        : `<div style="padding:10px 12px" class="chips">${(h.roots || []).map(r => `<button class="chip" data-go="${esc(r.path)}">${esc(r.name)}</button>`).join('')}</div>`}
      </div>
      <div id="homeRecent">${homeRecentHtml()}</div>`;
    // Late /browse or /models results re-render home: keep the typed path, the prompt's focus and its caret.
    // The attachment strip is part of this markup, not filled in afterwards: fitComposer below reads layout, and with the strip
    // empty for that moment .home's content is shorter, so the browser clamps its scrollTop and the page jumps up for good.
    keepFocus(el, () => { el.innerHTML = html; });
    const strip = $('#imagePreview'); if (strip?.firstChild) strip._html = stripHtml;
    if (l && h.isolate) loadEstimate(l); // already in place: renderAttachments must not rebuild its <img>s
    const he = $('#homeEnhance'); if (he) he._html = enhanceHtml;
    const prompt = $('#homePrompt'); if (prompt) fitComposer(prompt);
    renderAttachments();
    renderSlash();
    if (!S.advCfg) api('/advisor').then(cfg => { S.advCfg = cfg; const cb = $('#homeAdvisor'); if (cb && S.home.advisor === undefined) cb.checked = !!cfg.enabled; }, () => { });
  }
  // The strip's markup. An image's box is reserved from its known size, so a rebuilt <img> never collapses the strip while it
  // decodes (a collapsed strip shortens its scroll container and the browser clamps the user's scroll position).
  function attachPreviewHtml(list) {
    return list.map(a => a.image ? `<div class="attach-item"><button type="button" class="btn-reset" data-lightbox aria-label="View ${esc(a.name)} full size"><img${a.pw && a.ph ? ` class="sized" style="--pw:${+a.pw};--ph:${+a.ph}"` : ''} src="${esc(a.preview)}" alt="${esc(a.name)}" title="${esc(a.name)}"></button><button class="btn sm ghost" data-act="removeImage" data-name="${esc(a.name)}" type="button" aria-label="Remove ${esc(a.name)}">✕</button></div>`
      // A PDF: focusable, so Delete or Backspace removes it from the keyboard (see the keydown handler below).
      : `<div class="attach-item attach-pdf${a.loading ? ' loading' : ''}" tabindex="0" role="group" data-pdfchip="${esc(a.name)}" aria-label="${esc(`${a.name}, ${a.video ? "video" : a.file ? "file" : "PDF"}, ${pdfMeta(a)}. Press Delete to remove.`)}" title="${esc(a.title ? `${a.name}\n${a.title}` : a.name)}"${a.loading ? ' aria-busy="true"' : ''}>${a.loading ? '<span class="spinner" aria-hidden="true"></span>' : PDF_ICON}<span class="pdf-chip-text"><span class="pdf-chip-name">${esc(midTrunc(a.name))}</span><span class="pdf-chip-meta">${esc(pdfMeta(a))}</span></span><button class="btn sm ghost" data-act="removeImage" data-name="${esc(a.name)}" type="button" aria-label="Remove ${esc(a.name)}">✕</button></div>`).join('');
  }
  // Drafts pulled from the companion carry no size: learn it when the first <img> loads, so the next rebuild reserves its box.
  document.addEventListener('load', e => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.closest?.('#imagePreview, .composer-wrap .attach-preview')) return;
    const a = S.attachments.find(x => x.view === S.view && x.image && x.name === img.alt);
    if (a && !(a.pw && a.ph) && img.naturalWidth && img.naturalHeight) { a.pw = img.naturalWidth; a.ph = img.naturalHeight; }
  }, true);
  function renderAttachments() {
    // New session has no composer render; its ✨ follows the attachments here (an image alone is enhanceable).
    const he = $('#homeEnhance'); if (he && current().kind === 'home') setIfChanged(he, enhanceButton(S.view, S.home.prompt));
    const preview = $('#imagePreview');
    if (!preview) return;
    const list = attached();
    preview.hidden = !list.length;
    setIfChanged(preview, attachPreviewHtml(list));
    // New session's Start waits for PDFs still being read (its button is not re-rendered by update()).
    const start = current().kind === 'home' && $('[data-act="start"]');
    if (start) { const reading = attachLoading(list); start.disabled = S.sending.has(S.view) || reading; if (reading) start.title = 'Wait until the attachments finish loading'; else start.removeAttribute('title'); }
  }
  async function goFolder(dir) {
    if (!dir) return;
    const seq = S.home.seq = (S.home.seq || 0) + 1;
    try {
      const listing = await api('/browse?path=' + encodeURIComponent(dir));
      if (seq !== S.home.seq) return; // a later click won
      S.home.listing = listing; S.home.path = undefined; applyWsDefaults(listing.path);
      S.home.filter = ''; S.home.mkdirOpen = false; S.home.mkdirName = '';
      renderHome();
      $('#homePrompt')?.focus();
    } catch (e) { if (seq === S.home.seq) toast(e.message, 'err'); }
  }
  // New folder inside the open one (POST /mkdir), then open it so a session can start there. The name and the open state live
  // in S.home: renderHome rebuilds the markup, and a late render must not drop what was typed.
  function setMkdir(open) {
    const h = S.home;
    h.mkdirOpen = open; if (!open) h.mkdirName = '';
    renderHome();
    (open ? $('#mkdirName') : $('[data-act="mkdirOpen"]'))?.focus();
  }
  async function createFolder() {
    const h = S.home, l = h.listing, name = (h.mkdirName || '').trim();
    if (!l || h.mkdirBusy) return;
    if (!name) { toast('Enter a folder name.', 'err'); $('#mkdirName')?.focus(); return; }
    h.mkdirBusy = true; renderHome();
    try {
      const r = await api('/mkdir', { parent: l.path, name });
      h.mkdirBusy = false;
      toast('Created ' + name);
      await goFolder(r.path);
    } catch (e) { toast(e.message, 'err'); }
    h.mkdirBusy = false;
    if (current().kind === 'home') renderHome();
  }
  async function startSession() {
    const l = S.home.listing, view = S.view;
    if (!l || S.sending.has(view)) return;
    if (attachLoading(attached())) return toast('Wait until the attachments finish loading.');
    if (!await confirmBigCopy(l)) return;
    if (S.home.listing !== l || S.sending.has(view)) return;
    S.enhanceUndo.delete(view);
    S.sending.set(view, {}); renderHome();
    const attachment = attached();
    S.attachments = S.attachments.filter(a => a.view !== view);
    try {
      const s = await api('/quick-start', { ...homeStartBody(l), prompt: S.home.prompt, ...imagePayload(attachment) }, { timeout: 90000 });
      S.home.prompt = ''; rememberWsDefaults(l.path);
      await refresh();
      location.hash = '#/s/' + s.id;
    } catch (e) {
      S.attachments.push(...attachment.map(a => ({ ...a, view })));
      toast(e.message, 'err');
    }
    S.sending.delete(view);
    if (current().kind === 'home') renderHome();
  }
  // New-session choices per folder (worktree, launch options, model), so a workspace starts the way it did last time.
  // Kept in this browser. Launch options and model are saved by a start, and a folder with none saved keeps the current
  // ones. The worktree box is saved whenever it is ticked or unticked, and a folder always shows its own: unticked unless
  // it was last ticked there (never carried over from the folder before, and anything but a saved true reads as unticked).
  function rememberWsDefaults(path) {
    const all = loadLS('omp-ws-defaults', {}), k = norm(path);
    delete all[k];
    all[k] = { isolate: S.home.isolate === true, launch: S.home.launch || null, model: S.home.model || '', thinking: S.home.thinking || '' };
    trimObj(all, 100); saveLS('omp-ws-defaults', all);
  }
  function rememberWsIsolate(path, on) {
    const all = loadLS('omp-ws-defaults', {}), k = norm(path), d = all[k];
    delete all[k];
    all[k] = { ...(d && typeof d === 'object' ? d : {}), isolate: on === true };
    trimObj(all, 100); saveLS('omp-ws-defaults', all);
  }
  function applyWsDefaults(path) {
    const d = loadLS('omp-ws-defaults', {})[norm(path)];
    S.home.isolate = d?.isolate === true;
    if (!d || !('model' in d)) return;
    S.home.launch = d.launch || undefined; S.home.model = d.model || ''; S.home.thinking = d.thinking || '';
  }
  function newSession(dir) {
    if (dir) { S.home.listing = null; goFolder(dir); }
    if (location.hash !== '#/new') location.hash = '#/new'; else route();
  }

  // ---------- connect ----------
  function renderConnect() {
    S.view = 'connect';
    setKeyed($('#list'), []); // not innerHTML: setKeyed's record of the rendered rows must stay true for the next renderList
    main().innerHTML = `<div class="center"><form class="card" id="connectForm">
      <div class="connect-head"><div class="logo" aria-hidden="true">π</div><div><h2>Connect to your companion</h2><span>OMP Control Room</span></div></div>
      <p>Enter the password set with <code>OMP_WEB_PASSWORD</code>, a device token from Settings › Devices &amp; access, or the token printed by the companion.</p>
      <input id="tokenInput" type="password" placeholder="Password or connection token" aria-label="Password or connection token" autocomplete="current-password" autofocus>
      <button class="btn primary">Connect</button>
    </form></div>`;
  }

  // ---------- polling ----------
  // /state?session=<id> sends messages only for the viewed session (for a Changes page, its parent); the rest stay summaries.
  const stateSession = () => { const c = current(); return c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : ''; };
  // The session list arrives as changes too (store=<epoch>.<rev>): the summaries changed after that rev, the session order
  // when it changed and the store's other fields (top) when they changed; the rest are the summaries already held. A reply
  // without sx (an older companion) is the whole store. Null when the changes don't fit what is held: the caller polls
  // the whole list instead.
  function mergeStore(st, view) {
    const x = st.sx;
    if (!x) { S.sx = null; return st; }
    const held = S.sx?.epoch === x.epoch ? S.sx : null, byId = new Map(held?.sessions.map(s => [s.id, s]));
    for (const s of x.changed || []) byId.set(s.id, s);
    const top = x.top || held?.top, order = x.order || held?.order, sessions = top && order?.map(id => byId.get(id));
    if (!sessions || sessions.some(s => !s)) { S.sx = null; return null; }
    S.sx = { epoch: x.epoch, rev: x.rev, top, order, sessions };
    // Only the viewed session holds its transcript (mergeTx) and /btw answers; a summary kept from an earlier view lets go of
    // them (the last views' transcripts wait in S.txPrev, apart from the summaries).
    for (const s of sessions) if (s.id !== view && ('messages' in s || '_btw' in s)) { delete s.messages; delete s._btw; }
    const v = view && byId.get(view);
    if (v) { if (st.btw) v._btw = st.btw; else delete v._btw; }
    return { ...top, sessions, tx: st.tx };
  }
  // Once this page holds the viewed transcript, polls ask only for what changed (since=<epoch>.<rev>): the reply's tx lists
  // the messages changed after that rev, and the message order when it changed (od=1: tx.orderEdit, an edit of the order
  // held when the poll was sent, see editOrder; whole from an older companion); the rest are the objects already held.
  // A reply with the full transcript (first poll, a restarted companion, or an older one that ignores since) replaces it:
  // tx.messages from a companion that sends the store as changes (summaries are kept across polls), else the session's own.
  // False when the delta doesn't fit what is held: the caller drops the reply and polls the full transcript instead.
  // The transcripts of the sessions viewed just before (2, 1 in the phone layout) wait in S.txPrev: switching back to one
  // asks for its changes the same way (refresh), instead of the whole transcript again (~0.5-0.9 MB gzipped at 600 messages).
  function mergeTx(st, view, kept, sent) {
    const t = st.tx, s = view ? st.sessions?.find(x => x.id === view) : null;
    S.txPrev.delete(view);
    if (S.tx && S.tx.session !== view) { S.txPrev.set(S.tx.session, S.tx); trim(S.txPrev, innerWidth <= 820 ? 1 : 2); S.tx = null; }
    if (!t || !s || t.session !== view) { S.tx = null; return true; }
    const whole = kept ? t.messages : s.messages;
    if (whole) return holdTranscript(s, t, whole, sent);
    // The changes are of the transcript this poll was sent with (sent, whose rev it sent): merged into that one they give the
    // companion's at t.rev exactly. Not into the one held now: a poll out at the same time may have landed meanwhile, one
    // the companion answered later (held moved on: an edit applied there can fit and be wrong) or earlier (held moved back
    // under a later rev: kept as the base, its order and newer messages would be labelled with this rev, and the next edit,
    // of this rev's order, would fit them and show a message twice).
    const base = sent?.epoch === t.epoch ? sent.messages : null;
    const byId = base && new Map(base.map(m => [m.id, m]));
    if (byId) for (const m of t.changed || []) byId.set(m.id, m);
    const ids = base?.map(m => m.id), order = t.orderEdit ? editOrder(ids, t.orderEdit) : t.order || ids;
    const messages = byId && order?.map(id => byId.get(id));
    if (!messages || messages.some(m => !m)) { S.tx = null; return false; }
    return holdTranscript(s, t, messages, sent);
  }
  // Keep the wire order separate from earlier pages: orderEdit always describes the live window alone.
  function holdTranscript(s, t, messages, sent) {
    const prev = S.tx?.session === s.id ? S.tx : sent;
    let older = [], hasMore = !!t.hasMore;
    if (hasMore && prev && prev.epoch === t.epoch && (prev.older.length || !scrollStuck || pageLoads.has(s.id))) {
      const all = [...prev.older, ...prev.messages], at = all.findIndex(m => m.id === messages[0]?.id);
      if (at >= 0) {
        // An append moves the first message out of the window. Keep it for the reader.
        const live = new Set(messages.map(m => m.id));
        older = all.slice(0, at).filter(m => !live.has(m.id));
        hasMore = prev.hasMore;
      }
    }
    if (t.hasPrompt != null) s.hasPrompt = t.hasPrompt;
    s.messages = older.length ? [...older, ...messages] : messages;
    S.tx = t.epoch ? { session: s.id, epoch: t.epoch, rev: t.rev, messages, older, hasMore, historyIncomplete: !!t.historyIncomplete } : null;
    return true;
  }
  // tx.orderEdit { drop, at, del, add, n }: the held order's IDs with the first `drop` dropped, then the `del` at `at`
  // replaced with `add`, n in all (companion/sync.mjs). Null when it does not fit them: out of bounds, or another length.
  function editOrder(ids, e) {
    const ok = x => Number.isInteger(x) && x >= 0;
    if (!ids || !e || !Array.isArray(e.add) || ![e.drop, e.at, e.del, e.n].every(ok) || e.drop + e.at + e.del > ids.length) return null;
    const out = [...ids.slice(e.drop, e.drop + e.at), ...e.add, ...ids.slice(e.drop + e.at + e.del)];
    return out.length === e.n ? out : null;
  }
  // A reply that changes nothing: no summary, order or other store field, no transcript change and no /btw answers.
  const quiet = st => !!st.sx && !st.sx.changed?.length && !st.sx.top && !st.sx.order && !st.btw && !(st.tx && (st.tx.messages || st.tx.changed?.length || st.tx.order || st.tx.orderEdit));
  let stateSeq = 0, stateShown = 0, renderedAt = 0;
  // The automatic restart happened (a new instance answers): save the drafts, then reload like restartCompanion.
  function followAutoRestart(was, now) {
    if (!(was?.autoRestart?.on || was?.autoRestart?.firing) || !now.instance || now.instance === was.instance) return;
    void flushDrafts().finally(() => Promise.allSettled([...draftSaving.values()])).finally(() => { try { sessionStorage.setItem(RESTARTED, '1'); } catch {} location.reload(); });
  }
  // Live state and HTTP fallback share a reducer. Never apply an HTTP reply
  // over a WebSocket subscription that has already claimed its base revisions.
  const heldTx = view => S.tx?.session === view ? S.tx : S.txPrev.get(view);
  const revision = delta => delta ? delta.epoch + '.' + delta.rev : '';
  function applyState(st, view, held, seq, tag) {
    const merged = mergeStore(st, view);
    if (!merged || !mergeTx(merged, view, !!st.sx, held)) return false;
    followAutoRestart(S.store, merged);
    S.store = merged; S.stateTag = tag; checkOwnDrafts(seq);
    return true;
  }
  let stream = null, connecting = false, retryAt = 0, failures = 0;
  function stopStream() {
    stream?.close(); stream = null; S.protocol = null; retryAt = failures = 0;
  }
  function streamLost() {
    stream = null;
    retryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(failures++, 5));
  }
  function acceptFrame(st, view) {
    if (!st.sx || !applyState(st, view, heldTx(view), ++stateSeq, '')) {
      S.tx = S.sx = null; S.txPrev.delete(view); S.stateTag = '';
      throw new Error('The state stream needs a full snapshot.');
    }
    stateShown = stateSeq;
    failures = 0;
    S.online = true; S.fails = 0; retryDrafts();
    if (document.hidden) { checkAttention(); renderedAt = 0; }
    else if (!quiet(st) || !renderedAt) void renderFrame().catch(() => { renderedAt = 0; });
  }
  async function connectStream() {
    if (stream || connecting || typeof WebSocket !== 'function' || !S.token || Date.now() < retryAt) return;
    const token = S.token;
    connecting = true;
    try {
      const schema = S.protocol || await api('/protocol', undefined, { timeout: 8000 });
      if (token !== S.token) return;
      S.protocol = schema;
      if (String(schema.version) !== clientHeaders['X-OMP-Protocol'] || !schema.capabilities?.includes('stream')) return;
      const [{ stateStream }, { ticket }] = await Promise.all([import('./state-stream.js'), api('/stream-ticket', {}, { timeout: 8000 })]);
      if (token !== S.token || !ticket) return;
      stream = stateStream({
        ticket, accept: acceptFrame, disconnected: streamLost,
        read: () => {
          const session = stateSession();
          return { session, store: revision(S.sx), since: revision(heldTx(session)), od: 1, limit: PAGE_SIZE };
        },
      });
    } catch { streamLost(); } finally { connecting = false; }
  }
  // OMP's own session list (the sidebar's history) loads every 20 s, alongside /state instead of after it, and conditionally:
  // an unchanged list is a 304 that keeps S.native. The list is taken when its reply lands, with the ETag api() just kept:
  // a refresh that drops its /state reply must not drop the list too, or every later load is a 304 for a list never shown.
  // Only the refresh that started the load waits for it (and hands it, nat, to its whole-transcript refetch): any other
  // refresh (a view switch, the one after a send) renders on its own /state reply.
  // poll: a timer tick (loop). A poll that brings nothing new (304, or an empty delta) renders nothing while nothing works:
  // only "ago" labels could change then, and those still render every 10 s. While something works its running timer ticks
  // on every poll, as before. A poll of a hidden page renders nothing at all. Other callers always render: they may have
  // changed the page.
  async function refresh(poll = false, nat = null) {
    const seq = ++stateSeq, etag = { tag: S.stateTag }, view = stateSession(), held = heldTx(view), online = S.online;
    let fresh = !poll;
    if (Date.now() - S.nativeAt > 20000) { S.nativeAt = Date.now(); const tag = S.nativeTag ||= { tag: '' }; nat = api('/omp-sessions', undefined, { etag: tag }).then(d => { if (!d || S.nativeTag !== tag) return false; S.native = d.sessions; S.nativeReady = true; return true; }, () => false); }
    const lp = pollLive();
    if (stream?.active) {
      if (!await stream.refresh(poll)) {
        if (S.token) return refresh(poll, nat);
        return;
      }
    } else try {
      const token = S.token;
      const st = await api('/state?session=' + encodeURIComponent(view) + (view ? '&since=' + (held ? revision(held) + '&od=1' : '') + '&limit=' + PAGE_SIZE : '') + '&store=' + revision(S.sx), undefined, { etag });
      if (token !== S.token || stream?.active) return;
      if (st && !st.sx && !st.sessions) { S.stateTag = ''; throw new Error('The companion sent an incomplete reply.'); }
      S.online = true; S.fails = 0; retryDrafts();
      if (seq > stateShown) {
        stateShown = seq;
        if (st && !applyState(st, view, held, seq, etag.tag)) { S.stateTag = ''; void refresh(false, nat); return; }
        if (st && !quiet(st)) fresh = true;
      }
      void connectStream();
    } catch (e) { if (stream?.active) return; S.online = false; S.fails = (S.fails || 0) + 1; if (e.auth) return; }
    if (nat && await nat) fresh = true;
    if (lp && await lp) fresh = true;
    if (await refreshLivePreview()) fresh = true;
    // Hidden (a background tab, the desktop app in the tray): only the title badge and notifications follow (checkAttention);
    // showing the page refreshes it (visibilitychange), and renderedAt = 0 has the first visible poll render regardless.
    // The viewed session's subagent starts (firstSeen) are still noted, as a render would: what started while hidden
    // keeps its running time.
    if (poll && document.hidden) { if (current().kind === 'session') for (const a of S.store?.sessions.find(x => x.id === view)?.subagentList || []) if (a.id) firstSeen(a.id); checkAttention(); renderedAt = 0; return; }
    if (!fresh && S.online === online && !busyNow() && Date.now() - renderedAt < 10000) {
      // A tab looked at again still takes its sessions off the title badge and out of the sidebar marks.
      const unseen = [...attn.unseen.keys()].join();
      checkAttention();
      if ([...attn.unseen.keys()].join() === unseen) return;
    }
    await renderFrame();
    // An explicit /live start refresh can land while the idle poll is still seconds away.
    if (!poll && !looping && !document.hidden && voiceSession()?._live) {
      clearTimeout(loopTimer);
      loopTimer = setTimeout(loop, VOICE_POLL_MS);
    }
  }
  // One render per frame: refreshes that land together (a poll, a send's own refresh, the page shown again, the network
  // back) render once, at the next frame, from the newest state then, instead of each laying the page out in turn. A
  // hidden page gets no frames: it renders at once.
  let frameRender = null;
  function renderFrame() {
    if (frameRender) return frameRender;
    if (document.hidden || typeof requestAnimationFrame !== 'function') { renderNow(); return Promise.resolve(); }
    let done = false;
    const p = new Promise((ok, fail) => requestAnimationFrame(() => { done = true; frameRender = null; try { renderNow(); ok(); } catch (e) { fail(e); } }));
    if (!done) frameRender = p;
    return p;
  }
  function renderNow() {
    syncUi();
    checkAttention(); // first: the sidebar marks what checkAttention finds new
    const home = current().kind === 'home';
    // On the home page update() renders nothing, so the sidebar's listing is still current for the recent list and cards.
    if (home) heldItems = listItems();
    try {
      renderList(); renderAutoShutdown();
      update();
      void pullDraft();
      if (home) renderHomeRecent();
    } finally { heldItems = null; }
    renderedAt = Date.now(); // only once rendered: a render that throws is retried on the next poll
  }
  const refreshNative = () => { S.nativeAt = 0; return refresh(); };
  // Something works: polls come every 1.2 s and each renders.
  const busyNow = () => panelSessions().some(s => s.status === 'running' || s.status === 'queued' || s._btw?.some(r => btwLatest(r).status === 'running') || s.uiRequests?.some(q => q.method === 'custom'));
  // loopTimer: the next poll's timer, so the network coming back (resync) can bring a long offline backoff forward.
  const VOICE_POLL_MS = 180;
  let loopTimer = 0, looping = false;
  async function loop() {
    looping = true;
    try {
      if (S.token) { await refresh(true); if (current().kind === 'settings' && S.ompUpdate.status === 'running') await refreshUpdater(); if (current().kind === 'tools' && S.tools.jobs.some(j => j.status === 'running')) await refreshJobs(); }
    } catch (e) { console.error('Refresh failed:', e); } finally { // a render that throws must not end polling for good
      looping = false;
      const busy = busyNow();
      // Back off while the companion is unreachable instead of hammering it every second. Hidden: every 8 s for the title
      // badge and notifications; a lean screen (a phone) 30 s, which shows neither while hidden and resyncs when shown.
      loopTimer = setTimeout(loop, S.online === false ? Math.min(30000, 1000 * 2 ** S.fails) : document.hidden ? (lean() ? 30000 : 8000) : voiceSession()?._live ? VOICE_POLL_MS : busy ? 1200 : liveAny() ? 2000 : 3500);
    }
  }
  // The page shown again, the network back (Wi-Fi ↔ cellular, Tailscale reconnecting) or restored from the back/forward
  // cache: one refresh, a delta against what is held (since=, store=, ETags); events that fire together while it runs add
  // nothing. A poll waiting out an offline backoff runs now instead, and its timer then follows the usual cadence.
  let resyncing = null;
  function resync() {
    if (!S.token || document.hidden || resyncing) return;
    if (S.online === false && !looping) { clearTimeout(loopTimer); S.fails = 0; resyncing = loop(); }
    else resyncing = refresh();
    resyncing.catch(() => {}).finally(() => { resyncing = null; });
  }
  // ---------- attention: notifications + title badge ----------
  // A session needs you when it settles for review, fails, or asks a question. It counts in the title badge until you open
  // it in a visible, focused tab. The desktop app shows native notifications itself (meta omp-desktop), so pages there skip these.
  const isDesktop = !!document.querySelector('meta[name="omp-desktop"]');
  // cli: Claude Code sessions (by session id) whose terminal turn ended while you were not looking (onLive).
  const attn = { prev: null, unseen: new Map(), cli: new Map(), asked: false };
  const ATTN_VERB = { review: 'is ready for review', error: 'failed', question: 'is asking a question' };
  // A run that started and ended between two polls never shows as running here; its new workFinishedAt still marks it.
  const attnKind = (s, p) => {
    if ((s.uiRequests?.length || 0) > p.q) return 'question';
    const ended = p.st === 'running' || p.st === 'queued' || (!!s.workFinishedAt && s.workFinishedAt !== p.fin);
    return s.status === 'error' && (p.st !== 'error' || ended) ? 'error' : s.status === 'review' && ended ? 'review' : '';
  };
  function checkAttention() {
    if (!S.store) return;
    const list = S.store.sessions.filter(s => !s.hidden), c = current();
    const looking = !document.hidden && (document.hasFocus?.() ?? true);
    const viewing = looking ? (c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : '') : '';
    if (attn.prev) for (const s of list) {
      const p = attn.prev.get(s.id), kind = p && attnKind(s, p);
      if (kind && s.id !== viewing) { attn.unseen.set(s.id, kind); notifyAttention(s, kind); }
    }
    attn.prev = new Map(list.map(s => [s.id, { st: s.status, q: s.uiRequests?.length || 0, fin: s.workFinishedAt }]));
    // Seen, or no longer waiting: back at work without a question, completed, or gone.
    for (const id of [...attn.unseen.keys()]) { const s = list.find(x => x.id === id); if (!s || id === viewing || s.status === 'done' || (s.status === 'running' && !s.uiRequests?.length)) attn.unseen.delete(id); }
    const viewingCli = looking ? viewedCliId() : '';
    for (const id of [...attn.cli.keys()]) if (sameLiveKey(id, viewingCli) || liveOfKey(id)?.status === 'busy') attn.cli.delete(id);
    const badge = attn.unseen.size + attn.cli.size, title = (badge ? `(${badge}) ` : '') + 'OMP Control Room';
    if (document.title !== title) document.title = title;
  }
  function notifyAttention(s, kind) {
    if (isDesktop || typeof Notification === 'undefined') return;
    if (Notification.permission === 'default' && !attn.asked && !document.hidden) { attn.asked = true; toast(`${s.title} ${ATTN_VERB[kind]}. Get a notification next time?`, '', { label: 'Allow notifications', run: askNotify }); return; }
    if (Notification.permission !== 'granted') return;
    const detail = kind === 'question' ? s.uiRequests?.at(-1)?.title : kind === 'error' ? s.error : '';
    // Mobile Chrome only allows notifications from a service worker and throws here; the title badge still counts it.
    try { const n = new Notification(`${s.title} ${ATTN_VERB[kind]}`, { body: detail || (isClaude(s) ? 'Claude Code · OMP Control Room' : isAgy(s) ? 'Antigravity CLI · OMP Control Room' : isCodex(s) ? 'Codex CLI · OMP Control Room' : 'OMP Control Room'), tag: 'omp-' + s.id, icon: '/favicon.svg?v=2' }); n.onclick = () => { window.focus(); location.hash = '#/s/' + s.id; n.close(); }; } catch {}
  }
  // Must run from a click: browsers ignore permission requests made without a user gesture.
  function askNotify() {
    if (typeof Notification === 'undefined') return;
    Promise.resolve(Notification.requestPermission()).then(p => { toast(p === 'granted' ? 'Notifications on' : 'Notifications are blocked for this page', p === 'granted' ? '' : 'err'); if (current().kind === 'settings') renderSettings(); }).catch(() => {});
  }
  window.addEventListener('focus', checkAttention);
  // Hidden tabs (and the desktop app in the tray) poll every 8 s (a phone 30 s); catch up at once when shown again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { resync(); resumeEnhance(); } usagePoll(); });
  // Wi-Fi ↔ cellular, a Tailscale reconnect, or the page back from the back/forward cache: catch up at once. Gone offline:
  // the dot and the topbar say so now, instead of at the next failed poll; what is on screen stays as it is.
  addEventListener('online', () => { resync(); resumeEnhance(); });
  addEventListener('offline', () => { stopStream(); if (S.token && S.online !== false) { S.online = false; renderList(); update(); } });
  addEventListener('pageshow', e => { if (e.persisted) { resync(); resumeEnhance(); } });
  // A phone switching apps or a closing tab may never run the 700 ms draft debounce (frozen or gone): save pending drafts
  // now. Drafts the companion has not confirmed (offline, a save under way) are also kept in this tab (backupDrafts), and
  // where the thread was read (saveScroll), for a page the phone discards or reloads meanwhile.
  const away = () => { backupDrafts(); saveScroll(); void flushDrafts({ keepalive: true }); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) away(); });
  window.addEventListener('pagehide', away);

  // ---------- events ----------
  const closeMenu = m => {
    if (!m) return; m.classList.remove('open'); m.querySelector('[data-act="menu"]')?.setAttribute('aria-expanded', 'false');
    if (m.id === 'mathSize') document.querySelectorAll('[data-act="mathSize"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
  };
  const closeMenus = () => document.querySelectorAll('.menu.open').forEach(closeMenu);
  const overlayOpen = () => !!(S.picker || $('#modal') || $('#lightbox'));
  const keyIs = (e, k) => keyChar(e) === k;
  // The phone drawer (≤820 px, and landscape phones) covers the page, so the page is inert while it is open.
  function setNav(open, moveFocus) {
    $('#app').classList.toggle('nav-open', open);
    const m = main();
    // Drawer layouts (narrow, or landscape phones) cover the page: keep it out of reach while open.
    if (m) m.inert = open && getComputedStyle($('#sidebar')).position === 'fixed';
    document.querySelectorAll('[data-act="nav"]').forEach(b => b.setAttribute('aria-expanded', String(open)));
    // Into the drawer: its first control (New session is the tab bar's there). Back: the ☰ that is showing (on a landscape
    // phone's Screen page the toolbar's, not the hidden header's) or the Sessions tab.
    if (moveFocus) (open ? (phone() ? $('#filters [aria-pressed="true"]') : $('#newBtn')) : [...(m?.querySelectorAll('[data-act="nav"]') || []), ...document.querySelectorAll('#tabbar [data-act="nav"]')].find(b => b.getClientRects().length))?.focus();
    if (open && listStale) renderList();
  }
  function pickerCtx() {
    const c = current();
    if (c.kind === 'home') return { model: S.home.model, thinking: S.home.thinking, allowDefault: true, apply: (sel, th) => { S.home.model = sel; S.home.thinking = th; thinkSet(sel, th); renderHome(); $('#homePrompt')?.focus(); } };
    if (c.kind === 'session') {
      const s = S.store?.sessions.find(x => x.id === c.id);
      if (!s) return null;
      return { model: sessionModel(s), thinking: s.thinking, session: s, allowDefault: false, apply: async (sel, th) => {
        try { await api(`/sessions/${s.id}/command?lean=1`, { type: 'set_model', model: sel, thinking: th }); await refresh(); thinkSet(sel, th); }
        catch (err) { toast(err.message, 'err'); }
        $('#input')?.focus();
      } };
    }
    if (c.kind === 'native') {
      const n = S.native.find(x => x.file === c.file);
      const ch = S.nativeChoice.get(c.file) || { model: n?.model || '', thinking: n?.thinking || '' };
      return { model: ch.model, thinking: ch.thinking, allowDefault: false, apply: (sel, th) => { S.nativeChoice.set(c.file, { model: sel, thinking: th }); thinkSet(sel, th); update(); $('#input')?.focus(); } };
    }
    return null;
  }
  async function cycleRole(dir) {
    try { await ensureModels(); } catch (e) { toast(e.message, 'err'); return; }
    const ctx = pickerCtx();
    if (!ctx) return;
    const list = ['default', 'smol', 'slow'].map(name => [name, S.models.roles?.[name]])
      .filter(([, value]) => value && modelInfo(splitSel(value).sel));
    if (!list.length) { toast('No available default, smol, or slow models', 'err'); return; }
    const cur = ctx.model || splitSel(S.models.roles.default || '').sel;
    const curTh = ctx.thinking || (!ctx.model ? splitSel(S.models.roles.default || '').thinking : '');
    // A role without a ":level" suffix matches on the model alone: OMP reports the session's live level, which the role never set.
    const match = ok => list.findIndex(([, v]) => { const s = splitSel(v); return s.sel === cur && ok(s.thinking || ''); });
    let i = match(th => th === curTh);
    if (i < 0) i = match(th => !th);
    const [, val] = list[i < 0 ? (dir < 0 ? list.length - 1 : 0) : (i + dir + list.length) % list.length];
    const s = splitSel(val);
    closePicker();
    ctx.apply(s.sel, s.thinking);
  }
  document.addEventListener('click', e => {
    const t = e.target;
    const planToggle = t.closest('[data-plan-toggle]'), planReview = t.closest('[data-plan-review]');
    if (planToggle) { closeMenu(planToggle.closest('.menu')); togglePlan(planToggle.dataset.planToggle); return; }
    const pluginOpen = t.closest('[data-plugin-open]');
    if (pluginOpen) { openPlugins(pluginOpen.dataset.pluginOpen, pluginOpen); return; }
    if (planReview) { closeMenu(planReview.closest('.menu')); openPlanReview(planReview.dataset.planReview); return; }
    // A sent or queued message's PDF chip opens the stored file in a new tab, synchronously in the click (see openPdf).
    const pdfOpen = t.closest('[data-pdf-open]');
    if (pdfOpen) { e.preventDefault(); openPdf(pdfOpen.dataset.pdfOpen, pdfOpen.dataset.name); return; }
    const of = t.closest('[data-open-file]');
    if (of) { e.preventDefault(); e.stopPropagation(); openFile(of.dataset.openFile, +of.dataset.line || 0); return; }
    const sst = t.closest('[data-substop]'), sse = t.closest('[data-substeer]');
    if (sst) { e.preventDefault(); stopSubagent(sst.dataset.substop, !!sst.dataset.subclaude); return; }
    if (sse) { e.preventDefault(); openSubSteer(sse.dataset.substeer); return; }
    const wa = t.closest('[data-wtact]');
    if (wa) { worktreeAct(wa); return; }
    const bt = t.closest('[data-btwtopic]');
    if (bt) { const st = btwState(current().id); st.topic = bt.dataset.btwtopic; st.history = false; update(); return; }
    // Changes view: Edits / Working tree / Commits, and comments on diff lines.
    const chm = t.closest('[data-chmode]');
    if (chm) { S.changesMode = CHANGES_MODES.includes(chm.dataset.chmode) ? chm.dataset.chmode : 'edits'; saveLS('omp-changes', { mode: S.changesMode }); S.noteEdit = null; S.lastSig = ''; update(); return; }
    const cm = t.closest('[data-commit]'), cmc = current();
    if (cm && cmc.kind === 'changes') {
      e.preventDefault();
      const g = S.gl.get(cmc.parent.slice(2));
      if (g) { g.sel = g.sel === cm.dataset.commit ? '' : cm.dataset.commit; S.lastSig = ''; update(); if (g.sel) document.getElementById('commit-detail')?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); }
      return;
    }
    const ne = t.closest('[data-note-edit]'), nd = t.closest('[data-note-del]');
    if (ne || nd) {
      const parent = current().parent, list = notesAll[parent] || [], n = list.find(x => x.id === (ne || nd).dataset[ne ? 'noteEdit' : 'noteDel']);
      if (!n) return;
      if (ne) S.noteEdit = { ...n, parent };
      else { list.splice(list.indexOf(n), 1); if (!list.length) delete notesAll[parent]; saveLS('omp-review-notes', notesAll); }
      S.reviewVer++; S.lastSig = ''; update(); return;
    }
    if (t.closest('[data-note-cancel]')) { S.noteEdit = null; S.lastSig = ''; update(); return; }
    const ln = t.closest('.commentable td[data-ln]'), cf = ln?.closest('[data-cpath]'), fd = ln?.closest('[data-cedit]'), cc = current();
    if (ln && cf && fd && cc.kind === 'changes' && cc.parent.startsWith('s:') && !String(window.getSelection?.() || '')) {
      const [side, line] = ln.dataset.ln.split(':');
      S.noteEdit = { parent: cc.parent, path: cf.dataset.cpath, edit: fd.dataset.cedit, side, line: +line, text: '' };
      S.lastSig = ''; update(); return;
    }
    if (t.closest('#picker')) {
      const P = S.picker;
      if (t.closest('[data-pclose]')) { closePicker(); return; }
      const qk = t.closest('[data-pquick]');
      if (qk) { const it = P.quick[+qk.dataset.pquick]; if (it) { const ctx = P.ctx; closePicker(); ctx.apply(it.sel, it.thinking); } return; }
      if (t.closest('[data-puse]')) { pickModel(P.hi); return; }
      const fav = t.closest('[data-fav]');
      if (fav) {
        // Touch: favoriting adds or drops a Favorites section, so keep the selected row by identity, not position.
        const keep = P.touch && P.flat[P.hi], tap = P.touch && P.flat[P.tapped];
        toggleFav(fav.dataset.fav); const top = $('#pickerList').scrollTop; renderPicker(); $('#pickerList').scrollTop = top;
        const at = r => r ? P.flat.findIndex(x => x.sel === r.sel && x.thinking === r.thinking && !!x.isDefault === !!r.isDefault) : -1;
        if (keep && S.picker === P) { const i = at(keep); if (i >= 0) pickerHi(i); P.tapped = at(tap); }
        return;
      }
      const row = t.closest('[data-pi]'), prov = t.closest('[data-prov]'), th = t.closest('[data-think]');
      // Touch: the first tap on a row with reasoning levels selects it (levels and "Use model" follow); a second tap applies.
      if (row) { const i = +row.dataset.pi; if (P.touch && e.detail && P.tapped !== i && hasLevels(P.flat[i])) { P.tapped = i; pickerHi(i); } else pickModel(i); }
      // Keyboard activation (detail 0) keeps focus on the chip via keepFocus; a pointer click returns to the search box,
      // except on touch, where focusing it would raise the on-screen keyboard.
      else if (prov) { P.provider = prov.dataset.prov; P.hi = 0; P.tapped = -1; renderPicker(); if (e.detail && !P.touch) $('#pickerQ').focus(); }
      else if (th) { P.thinking = th.dataset.think; const k = P.flat[P.hi]?.sel; if (k) P.mem[k] = P.thinking; renderThink(); if (e.detail && !P.touch) $('#pickerQ').focus(); }
      else if (!t.closest('.picker')) closePicker();
      return;
    }
    if (t.closest('#modal')) {
      const qd = t.closest('[data-qvnav],[data-qvraw],[data-qvedit],[data-qvsend],[data-qvremove],[data-qvcopy],[data-qvsave],[data-qvcancel],[data-qvrequeue],[data-qvreload]');
      if (qd) { queueViewClick(qd); return; }
      const mc = t.closest('[data-copy]');
      if (mc) { copyBlock(mc); return; }
      // The backdrop only dismisses a dialog with nothing typed into it.
      const dirty = [...t.closest('#modal').querySelectorAll('textarea,input:not([type=checkbox]):not([type=radio])')].some(f => f.value.trim());
      if ((t.id === 'modal' && !dirty) || t.closest('[data-modal-close]')) closeModal();
      const br = t.closest('[data-branch]'), lg = t.closest('[data-login]'), ac = t.closest('[data-account]');
      if (br) doBranch(br.dataset.branch);
      const tm = t.closest('[data-treemenu]'), go = t.closest('[data-treego]');
      if (tm) treeMenu(tm);
      if (go) treeGo(go.dataset.treego, go.hasAttribute('data-summarize'));
      if (t.closest('[data-copytext]')) { const field = $('#modal textarea'); field.select(); copy(field.value); }
      if (lg) { closeModal(); sessionAction({ type: 'login', provider: lg.dataset.login }); }
      if (ac) chooseAccount(ac.dataset.provider, ac.dataset.account);
      const sw = t.closest('[data-switch]');
      if (sw && !sw.disabled) { $('#modal').querySelectorAll('[data-switch]').forEach(b => { b.disabled = true; }); sessionAction({ type: 'switch_session', file: sw.dataset.switch }, { timeout: 70000 }).then(ok => { if (ok) { closeModal(); S.lastSig = ''; refreshNative(); toast('Switched session'); } else $('#modal')?.querySelectorAll('[data-switch]').forEach(b => { b.disabled = false; }); }); }
      if (t.closest('[data-launch-clear]')) saveLaunch(t.closest('form'), true);
      // The takeover dialog's buttons (and Enter / Shift+Enter, which click them): handled here, since a click in a dialog
      // never reaches the data-act dispatch below.
      const tg = t.closest('[data-act="takeoverGo"]');
      if (tg) { const tk = tg.closest('#modal')._takeover; closeModal(); if (tk) doTakeover(tk, tg.dataset.when === 'idle' ? 'idle' : 'now'); else toast('This session is no longer open in a terminal.', 'err'); }
      return;
    }
    const sl = t.closest('[data-slash]');
    if (sl) { pickSlash(sl.dataset.slash); return; }
    const pf = t.closest('[data-pref]');
    if (pf) { closeMenu(pf.closest('.menu')); sessionAction({ type: 'pref', key: pf.dataset.pref, value: JSON.parse(pf.dataset.value) }); return; }
    const choice = t.closest('[data-uichoice]');
    if (choice) { answerQuestion(choice.dataset.uichoice, { value: choice.dataset.uivalue }, choice); return; }
    const yesNo = t.closest('[data-uiconfirm]');
    if (yesNo) { answerQuestion(yesNo.dataset.uiconfirm, { confirmed: yesNo.dataset.confirmed === 'true' }, yesNo); return; }
    const cancelQuestion = t.closest('[data-uicancel]');
    if (cancelQuestion) { answerQuestion(cancelQuestion.dataset.uicancel, { cancelled: true }, cancelQuestion); return; }
    const panelKey = t.closest('[data-uikeys]');
    if (panelKey) { panelInput(panelKey.dataset.uikeys, PANEL_KEYS[panelKey.dataset.key]); return; }
    const steerAct = t.closest('[data-steeract]');
    if (steerAct) {
      const id = steerAct.dataset.id;
      if (steerAct.dataset.steeract === 'edit_steer') {
        const old = S.store.sessions.find(s => s.id === current().id)?.messages?.find(m => m.id === id)?.text || '';
        S.editSteer = { id, text: old, focus: true }; S.lastSig = ''; update();
      } else if (steerAct.dataset.steeract === 'resend') {
        // A message the turn ended before reading (Not delivered): sent as written, a steer while the session runs.
        const c = current(), m = c.kind === 'session' ? S.store.sessions.find(s => s.id === c.id)?.messages?.find(x => x.id === id) : null;
        if (m) send(undefined, m.pdfs?.length && m.text === 'PDF attached' ? '' : m.text, m.pdfs?.length ? m.pdfs : undefined);
      } else { steerAct.disabled = true; steerCommand('cancel_steer', id); }
      return;
    }
    const msgAct = t.closest('[data-msgact]');
    if (msgAct) {
      if (msgAct.disabled) return;
      msgAct.disabled = true;
      const act = msgAct.dataset.msgact;
      Promise.resolve(act === 'edit' ? editLast() : act === 'regenerate' ? regenerate() : doBranch(msgAct.dataset.entry)).finally(() => { msgAct.disabled = false; });
      return;
    }
    const steerSave = t.closest('[data-steersave]');
    if (steerSave) { saveSteer(steerSave); return; }
    if (t.closest('[data-steerclose]')) { S.editSteer = null; S.lastSig = ''; update(); return; }
    // A queued message's preview opens it in full; its pencil opens it straight in the editor.
    const qview = t.closest('[data-qview]'), qedit = t.closest('[data-qedit]');
    if (qview || qedit) { openQueueView(qview ? qview.dataset.qview : qedit.dataset.qedit, !!qedit); return; }
    if (t.closest('[data-qtoggle]')) { S.queueOpen.has(S.view) ? S.queueOpen.delete(S.view) : S.queueOpen.add(S.view); saveQueueOpen(); renderQueue(S.store.sessions.find(s => s.id === current().id)); return; }
    const qsend = t.closest('[data-qsend]');
    if (qsend) { qsend.disabled = true; queuedAction('send_follow_up', qsend.dataset.qsend); return; }
    const qremove = t.closest('[data-qremove]');
    if (qremove) { if (confirm('Remove this queued message? It has not been sent to OMP.')) queuedAction('cancel_follow_up', qremove.dataset.qremove); return; }
    const ld = t.closest('[data-desc], .set-desc.long');
    if (ld) { const key = ld.closest('[data-row]')?.dataset.row; if (key == null) return; S.set.descOpen.has(key) ? S.set.descOpen.delete(key) : S.set.descOpen.add(key); redrawRow(key); return; }
    const aa = t.closest('[data-advact]');
    if (aa) {
      if (aa.dataset.advact === 'status') advisorAction('status');
      else { closeThinkMenu(); const role = splitSel(S.advCfg?.model || ''); openPicker({ model: role.sel, thinking: role.thinking, allowDefault: false, apply: (sel, th) => { thinkSet(sel, th); advisorAction('model', sel + (th ? ':' + th : '')); } }); }
      return;
    }
    const ts = t.closest('[data-thinkset]');
    if (ts) { const ctx = $('#thinkMenu')._ctx; closeThinkMenu(); ctx.apply(ctx.model, ts.dataset.thinkset); return; }
    if (!t.closest('#thinkMenu, #advMenu, [data-act="thinkMenu"], [data-act="advMenu"]')) closeThinkMenu();
    if (!t.closest('#usagePanel, [data-act="usage"]')) closeUsage();
    const sg = t.closest('[data-setgroup]');
    if (sg) { e.preventDefault(); document.getElementById('sg-' + sg.dataset.setgroup)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); return; }
    const sr = t.closest('[data-setreset]');
    if (sr) { saveSetting(sr.dataset.setreset, null, true); return; }
    const hr = t.closest('[data-hotkeyreset]');
    if (hr) { saveHotkey(hr.dataset.hotkeyreset, HOTKEYS.find(h => h[0] === hr.dataset.hotkeyreset)[3]); return; }
    const pa = t.closest('[data-pluginaction]');
    if (pa) { if (pa.dataset.pluginaction === 'uninstall' && !confirm(`Uninstall ${pa.dataset.plugin}?`)) return; savePlugin(pa.dataset.pluginaction, pa.dataset.plugin); return; }
    const mm = t.closest('[data-mmkey]');
    if (mm) { pickMapModel(mm.dataset.mmkey, mm.dataset.mmname); return; }
    const md = t.closest('[data-mmdel]');
    if (md) { const x = S.set.data?.settings.find(s => s.key === md.dataset.mmdel); if (!x) return; const v = { ...(x.value || {}) }; delete v[md.dataset.mmname]; saveSetting(md.dataset.mmdel, v); return; }
    const dm = t.closest('[data-diffmode]');
    if (dm) { S.diffMode = dm.dataset.diffmode; try { localStorage.setItem('omp-diff-mode', S.diffMode); } catch {} S.lastSig = ''; $('#topbar')._html = ''; update(); return; }
    const prompt = t.closest('[data-prompt]');
    if (prompt) { jumpToPrompt(prompt.dataset.prompt); return; }
    const jump = t.closest('[data-jump]');
    if (jump) { e.preventDefault(); document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); return; }
    const sub = t.closest('[data-sub]');
    if (sub) { openSub(sub.dataset.sub); return; }
    const subName = t.closest('[data-subname]');
    if (subName) {
      const e2 = S.bg.get(bgFile());
      const { subname, subcall } = subName.dataset;
      const j = bgJobs(e2?.data, bgSession()).find(x => x.transcript && ((subname && x.id === subname) || (subcall && (x.id === subcall || x.live?.parentToolCallId === subcall))));
      if (j) openSub(j.transcript); else { toast('That subagent transcript is not available yet.'); loadBg(bgFile(), true); }
      return;
    }
    // Clicking the job card body (not a button/details) opens the subagent transcript.
    const jobCard = !t.closest('button, summary, .job-acts') && t.closest('.job[data-key]');
    if (jobCard) {
      const id = jobCard.dataset.key.replace(/^job:/, '');
      const e2 = S.bg.get(bgFile());
      const j = bgJobs(e2?.data, bgSession()).find(x => x.id === id);
      if (j?.type === 'bash') { /* bash jobs have no transcript to open */ }
      else if (j?.transcript) openSub(j.transcript);
      else { toast('Subagent transcript is not available yet.'); loadBg(bgFile(), true); }
      return;
    }
    if (!t.closest('.menu')) closeMenus();
    const copyBtn = t.closest('[data-copy]');
    if (copyBtn) { copyBlock(copyBtn); return; }
    const ct = t.closest('[data-copy-text]');
    if (ct) { copy(ct.dataset.copyText); closeMenu(ct.closest('.menu')); return; }
    const ns = t.closest('[data-new-session]');
    if (ns) { closeCtx(); newSession(ns.dataset.newSession); return; }
    const fo = t.closest('[data-focus]');
    if (fo) { setFocus(fo.dataset.focus); return; }
    const wm = t.closest('[data-wsmenu]');
    if (wm) { const open = $('#ctxMenu')?._ws === wm.dataset.wsmenu; closeCtx(); if (!open) openWsMenu(wm); return; }
    const wsa = t.closest('[data-wsact]');
    if (wsa) { closeCtx(); wsAction(wsa.dataset.wsact, wsa.dataset.path, wsa.dataset.color); return; }
    const swi = t.closest('[data-swi]');
    if (swi) { pickSwitcher(Number(swi.dataset.swi)); return; }
    const gl = t.closest('[data-group]');
    if (gl) {
      if (Date.now() - S.groupDragEnd < 400) return; // the click that may trail a header drag is not a collapse
      toggleCollapsed(gl.dataset.group); return;
    }
    const rm = t.closest('[data-rowmenu]');
    if (rm) { e.preventDefault(); const open = $('#ctxMenu')?._row === rm.dataset.rowmenu; closeCtx(); if (!open) openRowMenu(rm); return; }
    const ar = t.closest('[data-archive]');
    if (ar) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); setArchived(ar.dataset.archive, !ar.dataset.restore); return; }
    const pn = t.closest('[data-pin]');
    if (pn) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); setPinned(pn.dataset.pin, !pn.dataset.unpin); return; }
    const cx = t.closest('[data-copycancel]');
    if (cx) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); cancelCopy(cx.dataset.copycancel); return; }
    const wd = t.closest('[data-wtdelete]');
    if (wd) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); deleteRowWorktree(wd.dataset.wtdelete); return; }
    const cd = t.closest('[data-convdelete]');
    if (cd) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); deleteConversation(cd.dataset.convdelete); return; }
    const nt = t.closest('[data-newtab]');
    if (nt) { closeCtx(); openItemTab(nt.dataset.newtab); return; }
    closeCtx();
    // Messages and jobs also carry data-key (render keying); only session rows navigate.
    const item = t.closest('.item[data-key]');
    if (item) { if (Date.now() - swipeEnd < 450) return; openItem(item.dataset.key); return; }
    const go = t.closest('[data-go]');
    if (go) { goFolder(go.dataset.go); return; }
    const f = t.closest('[data-filter]');
    if (f) { setFilter(f.dataset.filter); return; }
    const ef = t.closest('[data-engine-filter]');
    if (ef) { setEngineFilter(ef.dataset.engineFilter); return; }
    const dn = t.closest('button[data-density]');
    if (dn) { setDensity(dn.dataset.density); return; }
    const sp = t.closest('button[data-spellcheck]');
    if (sp) { setSpellcheck(sp.dataset.spellcheck === 'true'); return; }
    const ep = t.closest('[data-engine-pick]');
    if (ep) { if (!ep.disabled) pickEngine(ep.dataset.enginePick); return; }
    const tl = t.closest('[data-tool]');
    if (tl) { e.preventDefault(); Object.assign(S.tools, { tool: tl.dataset.tool, action: '', values: {} }); renderTools(); return; }
    const ta = t.closest('[data-toolaction]');
    if (ta) { S.tools.action = ta.dataset.toolaction; S.tools.values = {}; renderTools(); return; }
    const dk = t.closest('[data-disk]');
    if (dk) { diskAct(dk); return; }
    const ds = t.closest('[data-disksel]');
    if (ds) { S.disk.sel[ds.checked ? 'add' : 'delete'](ds.dataset.disksel); renderDisk(); return; }
    const js = t.closest('[data-jobstop]');
    if (js) { js.disabled = true; api('/cli/stop', { id: js.dataset.jobstop }).then(refreshJobs, err => toast(err.message, 'err')); return; }
    const td = t.closest('[data-todo]');
    if (td) { const [p, i] = td.dataset.todo.split(':').map(Number); editTodos(phases => { const task = phases[p]?.tasks?.[i]; if (!task) return; task.status = NEXT_STATUS[task.status] || 'pending'; delete task.blocker; }); return; }
    const a = t.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act, c = current();
    if (act === 'nav') { if (sideCollapsed() && !phone()) setSideCollapsed(false); else setNav(!$('#app').classList.contains('nav-open'), true); }
    else if (act === 'sideCollapse') setSideCollapsed(!sideCollapsed());
    else if (act === 'help') openHelp();
    // Formula size sheet (sidebar Σ, or ⋯ › Formula size… on phones): the drawer closes so the thread's formulas show
    // behind it and grow with the slider.
    else if (act === 'mathSize') {
      const m = $('#mathSize'), open = !m.classList.contains('open'); closeMenus();
      if (open) {
        m.classList.add('open'); document.querySelectorAll('[data-act="mathSize"]').forEach(b => b.setAttribute('aria-expanded', 'true'));
        if ($('#app').classList.contains('nav-open')) setNav(false);
        showMathPreview(); $('#mathScale')?.focus({ preventScroll: true });
      }
    }
    else if (act === 'mathSizeClose') { closeMenus(); }
    else if (act === 'menu') {
      const m = a.closest('.menu'), open = !m.classList.contains('open'); closeMenus();
      if (open) { m.classList.add('open'); a.setAttribute('aria-expanded', 'true'); }
      // The phone composer's ⋯ sits in a scrolling stack that would clip it: it opens fixed, above its button.
      if (open && m.classList.contains('composer-more')) { const r = a.getBoundingClientRect(), w = $('.composer-wrap'); w?.style.setProperty('--more-bottom', Math.round(innerHeight - r.top + 6) + 'px'); w?.style.setProperty('--more-right', Math.round(innerWidth - r.right) + 'px'); }
    }
    // First target with a layout box: the hidden desktop ☰ and unrendered fields don't count.
    else if (act === 'skip') [$('#input'), $('#homePrompt'), $('#pathInput'), ...main().querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex="0"]')].find(n => n?.getClientRects().length)?.focus();
    else if (act === 'advisor') { closeMenu(a.closest('.menu')); advisorCommand(a.dataset.advisor); }
    else if (act === 'attach') $('#imageInput')?.click();
    else if (act === 'enhance') enhanceCurrent();
    else if (act === 'enhanceUndo') enhanceUndoStep();
    else if (act === 'enhanceUndoDismiss') { S.enhanceUndo.delete(S.view); refreshComposer(); ($('#homePrompt') || $('#input'))?.focus(); }
    else if (act === 'removeImage') { S.attachments = S.attachments.filter(x => x.view !== S.view || x.name !== a.dataset.name); saveDraft(S.view); update(); renderAttachments(); $('#input')?.focus(); $('#homePrompt')?.focus(); }
    else if (act === 'send') send();
    else if (act === 'steer' || act === 'follow_up') send(act);
    else if (act === 'abort' || act === 'complete') { closeMenu(a.closest('.menu')); sessionCommand(act); }
    else if (act === 'stopCommands') sessionCommand('stop_commands', { run: a.dataset.run });
    else if (act === 'interrupt') { closeMenu(a.closest('.menu')); send('interrupt'); }
    else if (act === 'composerToggle') toggleComposer();
    else if (act === 'dismissKeyboard') $('#input')?.blur();
    else if (act === 'jumpLatest') jumpLatest();
    else if (act === 'threadEarlier') threadEarlier();
    else if (act === 'loadEarlier') loadEarlier();
    else if (act === 'compactPref') { closeMenu(a.closest('.menu')); S.compactComposer = !S.compactComposer; try { localStorage.setItem('omp-compact-composer', S.compactComposer ? '1' : '0'); } catch {} update(); }
    else if (act === 'disconnect') setToken('');
    else if (act === 'plugins') openPlugins('', a);
    else if (act === 'homeLaunch') openLaunch('home');
    else if (act === 'clearTodos') { if (confirm('Clear the task plan for this session?')) editTodos(phases => { phases.length = 0; }); }
    else if (['compact', 'tree', 'lastReply', 'cycleModel', 'cycleThinking', 'launch', 'newSession', 'switchSession', 'share', 'commit'].includes(act)) {
      closeMenu(a.closest('.menu'));
      const s = S.store?.sessions.find(x => x.id === c.id);
      if (act === 'compact') openCompact();
      else if (act === 'tree') openTree();
      else if (act === 'lastReply') copyLastReply();
      else if (act === 'cycleModel' || act === 'cycleThinking') cycle(act === 'cycleModel' ? 'cycle_model' : 'cycle_thinking');
      else if (act === 'launch') { if (!S.models) ensureModels().then(() => openLaunch('session'), () => openLaunch('session')); else openLaunch('session'); }
      else if (act === 'newSession') { if (confirm(isClaude(s) ? 'Start a fresh Claude Code session in this panel entry (/clear)? The current conversation stays in Claude Code history.' : isAgy(s) ? 'Start a fresh Antigravity CLI session in this panel entry (/clear)? The current conversation stays in Antigravity CLI history.' : isCodex(s) ? 'Start a fresh Codex thread in this panel entry (/clear)? The current conversation stays in Codex CLI history.' : 'Start a fresh OMP session in this panel entry? The current conversation is kept in its own session file and stays in OMP history.')) sessionAction({ type: 'new_session' }, { timeout: 70000 }).then(ok => { if (ok) { S.lastSig = ''; refreshNative(); toast('Started a fresh session'); } }); }
      else if (act === 'switchSession') openSwitch();
      else if (act === 'share' && s?.sessionFile) openTool('share', 'share', { session: s.sessionFile });
      else if (act === 'commit' && s) openTool('commit', 'run', { dryRun: true }, s.cwd);
    }
    else if (act === 'usage') {
      const menu = a.closest('.menu');
      closeMenu(menu);
      $('#usagePanel') ? closeUsage() : openUsage(menu?.querySelector('[data-act="menu"]') || a);
    }
    else if (act === 'permMode') cyclePermission();
    else if (act === 'codexDiag') openCodexDiag(c.id);
    else if (act === 'ompWarnings') openOmpWarnings(c.id);
    // The Codex config details' MCP server: Settings › Codex CLI › MCP servers, or remove it there and then.
    else if (act === 'codexDiagMcp') { closeModal(); location.hash = '#/settings/codex'; setTimeout(() => document.getElementById('cx-mcp-name')?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }), 400); }
    else if (act === 'codexDiagRemove') removeCodexMcpFromDiag(a.dataset.name);
    else if (act === 'permSet') { closeMenu(a.closest('.menu')); sessionAction({ type: 'permission_mode', mode: a.dataset.mode }); }
    else if (act === 'continueOmp' || act === 'continueClaude' || act === 'continueAgy' || act === 'continueCodex') { closeMenu(a.closest('.menu')); const s = S.store?.sessions.find(x => x.id === c.id); if (s) continueEngine(s, act === 'continueOmp' ? 'omp' : act === 'continueAgy' ? 'agy' : act === 'continueCodex' ? 'codex' : 'claude'); }
    else if (act === 'codexReview') { closeMenu(a.closest('.menu')); sessionAction({ type: 'prompt', message: '/review', control: true }).then(ok => { if (ok) toast('Codex is reviewing the uncommitted changes'); }); }
    else if (act === 'claudeRecheck') { toast('Looking for the Claude Code CLI…'); loadClaude(true).then(d => toast(d.found ? `Found Claude Code${d.version ? ' ' + d.version : ''}` : 'Claude Code CLI not found', d.found ? undefined : 'err')); }
    else if (act === 'agyRecheck') { toast('Looking for the Antigravity CLI…'); loadAgy(true).then(d => toast(d.found ? `Found Antigravity CLI${d.version ? ' ' + d.version : ''}` : 'Antigravity CLI not found', d.found ? undefined : 'err')); }
    else if (act === 'claudeMcp') checkClaudeMcp();
    else if (act === 'agyMcp') checkAgyMcp();
    else if (act === 'codexRecheck') { toast('Looking for the Codex CLI…'); loadCodex(true).then(d => toast(d.found ? `Found Codex CLI${d.version ? ' ' + d.version : ''}${d.reason ? ' · ' + d.reason : ''}` : 'Codex CLI not found', d.found && !d.reason ? undefined : 'err')); }
    else if (act === 'codexMcp') checkCodexMcp();
    else if (act === 'codexMcpRemove') { if (confirm(`Remove the MCP server ${a.dataset.name} from Codex CLI? Every Codex session, in the panel or a terminal, stops loading it.`)) codexMcpChange({ action: 'remove', name: a.dataset.name }); }
    else if (act === 'codexCfgReset') saveCodexConfig(a.dataset.key, null);
    else if (act === 'claudeRawSave') { const t = $('#claudeRaw')?.value ?? ''; try { const v = JSON.parse(t); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('settings.json must be a JSON object.'); } catch (err) { toast(err.message.startsWith('settings.json') ? err.message : 'Not valid JSON: ' + err.message, 'err'); return; } saveClaudeSetting({ text: t }); }
    else if (act === 'claudeRawReset') { S.claudeRaw = undefined; renderSettings(); }
    else if (act === 'claudeSetReset') saveClaudeSetting({ set: Object.fromEntries(a.dataset.keys.split(' ').map(k => [k, null])) });
    else if (act === 'claudeSettingsReload') { S.claudeRaw = undefined; loadClaudeSettings(true); }
    else if (act === 'codexImport') { closeMenu(a.closest('.menu')); toast('Importing into OMP…'); api('/codex-sessions/import', { file: c.file }, { timeout: 150000 }).then(async r => { await refreshNative(); toast('Imported into OMP history'); location.hash = itemHash('f:' + r.file); }).catch(err => toast(err.message, 'err')); }
    else if (act === 'claudeImport') { closeMenu(a.closest('.menu')); toast('Importing into OMP…'); api('/claude-sessions/import', { file: c.file }, { timeout: 150000 }).then(async r => { await refreshNative(); toast('Imported into OMP history'); location.hash = itemHash('f:' + r.file); }).catch(err => toast(err.message, 'err')); }
    else if (act === 'usageChat') { closeUsage(); toast('Checking usage…'); sessionAction({ type: 'prompt', message: '/usage', control: true }, { timeout: 70000 }); }
    else if (act === 'notifyEnable') askNotify();
    else if (act === 'pairIos') openPairIos();
    else if (act === 'requestChanges') requestChanges(c.parent);
    else if (act === 'wtReload' && c.kind === 'changes') loadWorktree(c.parent.slice(2), true);
    else if (act === 'glReload' && c.kind === 'changes') loadGitLog(c.parent.slice(2), true);
    else if (act === 'gitHistory') { closeMenu(a.closest('.menu')); S.changesMode = 'commits'; saveLS('omp-changes', { mode: 'commits' }); location.hash = '#/changes/' + encodeURIComponent('s:' + c.id); }
    else if (act === 'worktree') { closeMenu(a.closest('.menu')); openWorktree(); }
    else if (act === 'applyCopy') openWorktree();
    else if (act === 'copyCancel') cancelCopy(c.id);
    else if (act === 'btwOpen') { closeMenu(a.closest('.menu')); Object.assign(btwState(c.id), { open: true, history: false }); update(); $('#btwForm input')?.focus(); }
    else if (act === 'btwClose') { btwState(c.id).open = false; update(); $('#input')?.focus(); }
    else if (act === 'btwNew') { Object.assign(btwState(c.id), { topic: '', history: false }); update(); $('#btwForm input')?.focus(); }
    else if (act === 'btwHistory') btwHistory(c.id);
    else if (act === 'btwCancel') { const st = btwState(c.id); sessionApi({ type: 'btw_cancel', ...(st.topic ? { recordId: st.topic } : {}) }).then(refresh, err => toast(err.message, 'err')); }
    else if (act === 'commitRelated') sendOrQueue(c.id, COMMIT_RELATED);
    else if (act === 'mergeMain') { const s = S.store?.sessions.find(x => x.id === c.id); if (s?.branch) sendOrQueue(c.id, MERGE_INTO_BASE(s.branch, pushBase(s) || 'main')); }
    else if (act === 'abortRetry') sessionAction({ type: 'abort_retry' });
    else if (act === 'abortBash') sessionAction({ type: 'abort_bash' });
    else if (act === 'discardDraft') discardDraft(S.view);
    else if (act === 'dismissUrl') { S.urlDismissed = a.dataset.id; update(); }
    else if (act === 'loginCancel') sessionAction({ type: 'login_cancel' });
    else if (act === 'loginTo') sessionAction({ type: 'login', provider: a.dataset.provider });
    else if (act === 'voice') { closeMenus(); voiceAction(a.dataset.voice); }
    else if (act === 'loopOff') sessionAction({ type: 'prompt', message: '/loop off', control: true });
    else if (act === 'toggleOverlap') { const o = S.overlapOpen ||= new Set(); o.delete(a.dataset.id) || o.add(a.dataset.id); update(); }
    else if (act === 'toggleAlerts') { S.alertsOpen = !S.alertsOpen; update(); }
    else if (act === 'dismissOverlap') {
      const o = S.store?.sessions.find(x => x.id === current().id)?._overlaps?.find(x => x.id === a.dataset.id);
      if (o) { (S.overlapDismissed ||= new Map()).set(o.id, ovSig(o)); update(); if (!phone()) $('#input')?.focus(); } // on a phone the focus would raise the keyboard
    }
    else if (['rename', 'branch', 'editLast', 'regenerate', 'handoff', 'export', 'stats', 'login', 'accounts'].includes(act)) {
      closeMenu(a.closest('.menu'));
      if (act === 'rename') { const s = S.store.sessions.find(x => x.id === c.id); const name = prompt('Session name', s?.title || ''); if (name?.trim() && name.trim() !== s?.title) sessionAction({ type: 'rename', name: name.trim() }); }
      else ({ branch: openBranch, editLast, regenerate, handoff: openHandoff, export: exportHtml, stats: showStats, login: openLogin, accounts: openAccounts })[act]();
    }
    else if (act === 'hide') { if (confirm('Remove this session from the panel? The OMP session file is kept, so you can continue it later from history.')) sessionCommand('hide').then(ok => { if (ok) { refreshNative(); location.hash = '#/new'; } }); }
    else if (['side', 'openPlan', 'sideTab', 'closeSide'].includes(act)) {
      closeMenu(a.closest('.menu'));
      const shown = S.sideCounts?.total && S.sideTab === 'plan' ? 'plan' : 'activity';
      S.sideOpen = act === 'closeSide' ? false : act === 'side' && S.sideOpen && shown === 'activity' ? false : true;
      if (act !== 'closeSide') { S.sideTab = act === 'openPlan' ? 'plan' : act === 'sideTab' ? a.dataset.tab : 'activity'; try { localStorage.setItem('omp-side-tab', S.sideTab); } catch {} }
      try { localStorage.setItem('omp-side', S.sideOpen ? '1' : '0'); } catch {}
      $('#topbar')._html = ''; update();
    }
    else if (act === 'finishedKind') { S.finishedKind = a.dataset.kind; try { localStorage.setItem('omp-finished-kind', S.finishedKind); } catch {} update(); }
    else if (act === 'expandAll') { S.expandAll = !S.expandAll; groupOpen.clear(); try { localStorage.setItem('omp-expand-activity', S.expandAll ? '1' : '0'); } catch {} closeMenu(a.closest('.menu')); S.lastSig = ''; $('#topbar')._html = ''; update(); }
    // Opens on the computer running the companion (cmd on Windows), also when the panel is used from a phone.
    else if (act === 'terminal') { closeMenu(a.closest('.menu')); api('/terminal', { path: a.dataset.path }).then(r => toast(`Opened a terminal in ${r.path}`), e => toast(e.message, 'err')); }
    // Turns off the computer running the companion, not the device showing the panel; sessions are paused and saved first.
    else if (act === 'shutdownPc') { closeMenu(a.closest('.menu')); if (confirm('Shut down the computer running the companion?\n\nRunning sessions are paused and saved first; continue them after the PC is back on. Unsaved work in other programs on that computer may be lost.')) api('/shutdown', {}, { timeout: 60000 }).then(() => toast('Shutting down the PC…'), e => toast(e.message, 'err')); }
    // Armed on the companion, so it holds when this tab closes; the shutdown itself is the Shut down PC flow above.
    else if (act === 'autoShutdown' || act === 'autoShutdownOff') {
      closeMenu(a.closest('.menu'));
      const on = act === 'autoShutdown' && !S.store?.autoShutdown?.on;
      if (!on || confirm('Shut down the computer running the companion when all work is done?\n\nThe companion waits until no session is running or queued and no compaction, handoff or shell command is in progress, then pauses and saves sessions and shuts down. Queued messages of a stopped session stay queued for later. If nothing is working now, it shuts down right away. Unsaved work in other programs on that computer may be lost.'))
        api('/shutdown/auto', { on }).then(r => { if (S.store) { S.store.autoShutdown = r; if (on) S.store.autoRestart = { ...S.store.autoRestart, on: false }; } S.stateTag = ''; renderAutoShutdown(); update(); toast(!on ? 'Automatic shutdown canceled.' : r.firing ? 'Nothing is working: shutting down the PC…' : 'The PC shuts down when all work is done.'); }, e => toast(e.message, 'err'));
    }
    else if (act === 'autoRestart' || act === 'autoRestartOff') {
      closeMenu(a.closest('.menu'));
      const on = act === 'autoRestart' && !S.store?.autoRestart?.on;
      api('/restart/auto', { on }).then(r => { if (S.store) { S.store.autoRestart = r; if (on) S.store.autoShutdown = { ...S.store.autoShutdown, on: false }; } S.stateTag = ''; renderAutoShutdown(); update(); toast(!on ? 'Automatic restart canceled.' : r.firing ? 'Nothing is working: restarting the companion…' : 'The companion restarts when all work is done.'); }, e => toast(e.message, 'err'));
    }
    else if (act === 'appUpdate') { closeMenu(a.closest('.menu')); void appUpdate(); }
    else if (act === 'restartCompanion') { closeMenu(a.closest('.menu')); const h = S.store?.sessionHost; if (confirm(`Restart the companion?\n\n${h?.on && h.active ? 'Running sessions go on working while it restarts.' : 'Running sessions are paused and saved first; continue them once it is back.'} The PC keeps running.`)) restartCompanion(); }
    else if (act === 'sessionHost') {
      closeMenu(a.closest('.menu'));
      api('/session-host', { on: !S.store?.sessionHost?.on }).then(r => { if (S.store) S.store.sessionHost = r; S.stateTag = ''; update(); toast(!r.on ? 'Sessions pause when the companion restarts.' : r.active ? 'Sessions go on working while the companion restarts.' : 'On from the next restart: that one still pauses running sessions, later ones do not.'); }, e => toast(e.message, 'err'));
    }
    else if (act === 'ompUpdate') updateOmp();
    else if (act === 'setReload') { a.disabled = true; loadSettings().finally(() => { a.disabled = false; }); }
    else if (act === 'spendReload') loadSpend();
    else if (act === 'screenStart') { S.screen.retries = 0; screenConnect(); }
    // A moment later, so the companion has seen this viewer go and reports only another device as viewing.
    else if (act === 'screenStop') { screenDisconnect(); renderScreen(); setTimeout(() => { if (current().kind === 'screen' && S.screen.state === 'idle') loadScreenInfo(false); }, 800); }
    else if (act === 'screenCheck') { S.screen.error = ''; loadScreenInfo(); }
    else if (act === 'screenFull') $('#screenView')?.requestFullscreen?.().catch(() => {});
    else if (act === 'advMenu') { $('#advMenu') ? closeThinkMenu() : openAdvMenu(a); }
    else if (act === 'thinkMenu') { $('#thinkMenu') ? closeThinkMenu() : openThinkMenu(a); }
    else if (act === 'nativeAdv') { S.nativeAdv.set(c.file, !(S.nativeAdv.get(c.file) ?? S.advCfg?.enabled)); update(); }
    else if (act === 'fastToggle') {
      if (c.kind === 'home') { S.home.fast = !S.home.fast; renderHome(); }
      else if (c.kind === 'session') { const s = S.store.sessions.find(x => x.id === c.id); if (s) sessionAction({ type: 'pref', key: 'fast', value: !s.fast?.enabled }); }
    }
    else if (act === 'autoApprove') { const s = c.kind === 'session' && S.store.sessions.find(x => x.id === c.id); if (s) sessionAction({ type: 'auto_approve', enabled: !s.autoApprove }); }
    else if (act === 'model') {
      const cur = current(), cs = cur.kind === 'session' ? S.store?.sessions.find(x => x.id === cur.id) : null, cn = cur.kind === 'native' ? S.native.find(n => n.file === cur.file) : null;
      if (isClaude(cs)) openClaudeModel({ s: cs }); else if (isAgy(cs)) openAgyModel({ s: cs }); else if (isCodex(cs)) openCodexModel({ s: cs }); else if (codexRow(cn)) openCodexModel({ file: cn.file, model: cn.model }); else if (claudeRow(cn)) openClaudeModel({ file: cn.file, model: cn.model }); else if (agyRow(cn)) openAgyModel({ file: cn.file, model: cn.model }); else if (cur.kind === 'home' && homeEngine() === 'claude') openClaudeModel({}); else if (cur.kind === 'home' && homeEngine() === 'agy') openAgyModel({}); else if (cur.kind === 'home' && homeEngine() === 'codex') openCodexModel({});
      else { const ctx = pickerCtx(); if (ctx) openPicker(ctx); }
    }
    else if (act === 'retry') {
      const s = S.store.sessions.find(x => x.id === c.id);
      const lastUser = [...(s?.messages || [])].reverse().find(m => m.role === 'user'), input = $('#input');
      if (lastUser?.hasImage) { if (lastUser.text !== 'Image attached' && !input.value.trim()) { input.value = lastUser.text; drafts.set(S.view, input.value); autosize(input); } update(); toast(attached().length ? 'Image is still attached; press Send to retry.' : 'Reattach the image before retrying.', 'err'); }
      else if (lastUser?.pdfs?.length) {
        // Resent with the same reference lines, so OMP reads the stored files again; no draft or staged attachment moves.
        if (lastUser.pdfs.every(p => p.path)) send('prompt', lastUser.text === 'PDF attached' ? '' : lastUser.text, lastUser.pdfs);
        else toast('Reattach the PDF before retrying.', 'err');
      }
      // Resend the old text; the draft and images staged for the next message stay put.
      else if (lastUser) send('prompt', lastUser.text);
    }
    else if (act === 'newHere') {
      const s = c.kind === 'session' ? S.store.sessions.find(x => x.id === c.id) : null;
      newSession(s ? projectOf(s)?.path || s.cwd : (S.native.find(n => n.file === c.file)?.cwd || S.previews.get(c.file)?.cwd));
    }
    else if (act === 'resumeOnly' && claudeRow(S.native.find(n => n.file === c.file))) { const ch = S.nativeChoice.get(c.file); api('/claude-sessions/resume', { file: c.file, ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
    else if (act === 'resumeOnly' && codexRow(S.native.find(n => n.file === c.file))) { const rn = S.native.find(n => n.file === c.file), ch = S.nativeChoice.get(c.file); api('/codex-sessions/resume', { file: c.file, codexThreadId: codexIdOfRow(rn), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }, { timeout: 90000 }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
    else if (act === 'resumeOnly' && agyRow(S.native.find(n => n.file === c.file))) { const rn = S.native.find(n => n.file === c.file), ch = S.nativeChoice.get(c.file); api('/agy-sessions/resume', { id: rn.id || rn.agySessionId || c.file, ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
    else if (act === 'resumeOnly') { const adv = S.nativeAdv.get(c.file); api('/omp-sessions/resume', { file: c.file, ...(adv === undefined ? {} : { advisor: adv }) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
    else if (act === 'takeover') { closeMenu(a.closest('.menu')); openTakeover(); }
    else if (act === 'takeoverIdle') { closeMenu(a.closest('.menu')); const t = takeoverTarget(); if (t) doTakeover(t, 'idle'); }
    else if (act === 'takeoverCancel') { closeMenu(a.closest('.menu')); const t = takeoverTarget(); if (t) cancelTakeover(t); }
    else if (act === 'handBack') { closeMenu(a.closest('.menu')); const s = S.store?.sessions.find(x => x.id === c.id); if (s) handBack(s); }
    else if (act === 'start') startSession();
    else if (act === 'homeRetry') loadRoots();
    else if (act === 'mkdirOpen') setMkdir(!S.home.mkdirOpen);
    else if (act === 'mkdirCancel') setMkdir(false);
  });
  // The read-only bar: Enter on it opens Take over, as its button does.
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.target?.closest?.('[data-clibar]')) { e.preventDefault(); openTakeover(); } });
  // The takeover dialog: Enter takes over when done (the only choice, if there is one), Shift+Enter now; Esc closes it as
  // any dialog. A focused button keeps its own Enter.
  document.addEventListener('keydown', e => {
    const m = $('#modal'); if (e.key !== 'Enter' || e.isComposing || !m?._takeover) return;
    if (e.target?.closest?.('button,textarea,input,select') && !(e.shiftKey && e.target.closest('[data-takeover-keys]'))) return;
    const keys = m.querySelector('[data-takeover-keys]'); if (!keys) return;
    const go = keys.querySelector(e.shiftKey ? '[data-act="takeoverGo"][data-when="now"]' : '[data-act="takeoverGo"]');
    if (go) { e.preventDefault(); go.click(); }
  });
  document.addEventListener('auxclick', e => {
    const item = e.button === 1 && e.target.closest('.item[data-key]');
    if (item && !e.target.closest('[data-archive],[data-pin],[data-wtdelete],[data-convdelete],[data-copycancel]')) { e.preventDefault(); openItemTab(item.dataset.key); }
  });
  document.addEventListener('contextmenu', e => {
    closeCtx();
    const item = e.target.closest('.item[data-key]');
    if (!item) return;
    e.preventDefault();
    const m = document.createElement('div');
    m.id = 'ctxMenu'; m.className = 'menu-pop ctx-menu'; m._item = item;
    const cd = item.closest('.item-row')?.querySelector('[data-convdelete]');
    m.innerHTML = `<button data-newtab="${esc(item.dataset.key)}">Open in new tab</button>` + (cd ? `<button class="danger" data-convdelete="${esc(cd.dataset.convdelete)}">Delete conversation…</button>` : '');
    document.body.appendChild(m);
    // The keyboard context-menu key reports no pointer position: anchor to the row instead.
    const at = e.clientX || e.clientY ? { left: e.clientX, top: e.clientY } : item.getBoundingClientRect();
    m.style.left = Math.min(at.left, innerWidth - m.offsetWidth - 4) + 'px';
    m.style.top = Math.min(at.top, innerHeight - m.offsetHeight - 4) + 'px';
    m.querySelector('button').focus({ preventScroll: true });
  });
  addEventListener('blur', closeCtx);
  addEventListener('resize', closeCtx);
  document.addEventListener('scroll', closeCtx, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#ctxMenu')) { const item = $('#ctxMenu')._item; closeCtx(); if (item?.isConnected) item.focus(); } });
  // Touch screens cannot hover a row to reveal its pin, archive and delete buttons: the row's ⋯ (a pin when pinned) lists
  // them. Delete worktree and branch (Delete folder copy) stays its own action: it keeps the transcript in history, while
  // Delete conversation also erases the conversation and its engine's transcript.
  function openRowMenu(btn) {
    const key = btn.dataset.rowmenu, row = btn.closest('.item-row'), pin = row?.querySelector('[data-pin]'), arch = row?.querySelector('[data-archive]'), del = row?.querySelector('[data-convdelete]');
    const wt = arch && del?.dataset.wt;
    const m = document.createElement('div');
    m.id = 'ctxMenu'; m.className = 'menu-pop ctx-menu row-menu'; m._item = btn; m._row = key; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', btn.getAttribute('aria-label'));
    m.innerHTML = (pin ? `<button role="menuitem" data-pin="${esc(key)}" data-unpin="${esc(pin.dataset.unpin)}">${esc(pin.title)}</button>` : '')
      + (arch ? `<button role="menuitem" data-archive="${esc(key)}" data-restore="${esc(arch.dataset.restore)}">${esc(arch.title)}</button>` : '')
      + `<button role="menuitem" data-newtab="${esc(key)}">Open in new tab</button>`
      + (wt ? `<button role="menuitem" class="danger" data-wtdelete="${esc(del.dataset.convdelete)}" title="Frees its disk space; the transcript stays in history">${wt === 'copy' ? 'Delete folder copy…' : 'Delete worktree and branch…'}</button>` : '')
      + (del ? `<button role="menuitem" class="danger" data-convdelete="${esc(del.dataset.convdelete)}">Delete conversation…</button>` : '')
      + (row?.querySelector('[data-copycancel]') ? `<button role="menuitem" class="danger" data-copycancel="${esc(row.querySelector('[data-copycancel]').dataset.copycancel)}">Cancel folder copy…</button>` : '');
    document.body.appendChild(m);
    const r = btn.getBoundingClientRect(), h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 4)) + 'px';
    m.style.top = (r.bottom + 4 + h <= innerHeight - 4 ? r.bottom + 4 : Math.max(4, r.top - 4 - h)) + 'px';
    m.querySelector('button').focus({ preventScroll: true });
  }
  // ---------- workspaces: header menu, quick switcher, attention stepping ----------
  // The ⋯ on a project header: focus, start, rename, colour, branch, terminal, hide. A folder known only from OMP's
  // history becomes a registered workspace on its first change (the server's /projects/update takes its path).
  function openWsMenu(btn) {
    const cwd = btn.dataset.wsmenu, p = projectAt(cwd), name = p?.name || base(cwd), color = p?.color || pathColor(cwd);
    const branch = p?.branch && p.branch !== 'workspace' ? p.branch : '', focused = S.focus === norm(cwd), a = `data-path="${esc(cwd)}"`;
    const m = document.createElement('div');
    m.id = 'ctxMenu'; m.className = 'menu-pop ctx-menu ws-menu'; m._item = btn; m._ws = cwd; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'Workspace ' + name);
    m.innerHTML = `<div class="ws-menu-head" style="--pc:${esc(color)}"><span class="swatch" aria-hidden="true"></span><b>${esc(name)}</b><small title="${esc(cwd)}">${esc(midPath(cwd))}${branch ? ' · ⎇ ' + esc(branch) : ''}</small></div>
      <button role="menuitem" data-wsact="focus" ${a}>${focused ? 'Show all workspaces' : 'Show only this workspace'}</button>
      <button role="menuitem" data-wsact="new" ${a}>New session here</button>
      <button role="menuitem" data-wsact="rename" ${a}>Rename…</button>
      <div class="ws-colors" role="group" aria-label="Colour">${WS_COLORS.map((c, i) => `<button type="button" role="menuitemradio" data-wsact="color" data-color="${c}" ${a} style="--pc:${c}" aria-checked="${c === color}" aria-label="Colour ${i + 1}" title="Colour ${i + 1}"></button>`).join('')}</div>
      <button role="menuitem" data-wsact="branch" ${a}>Refresh branch</button>
      <button role="menuitem" data-wsact="terminal" ${a}>Open terminal here</button>
      <button role="menuitem" data-wsact="copy" ${a}>Copy path</button>
      <div class="menu-sep"></div>
      <button role="menuitem" data-wsact="hide" ${a}>${p?.hidden ? 'Show workspace' : 'Hide workspace'}</button>`;
    document.body.appendChild(m);
    const r = btn.getBoundingClientRect();
    m.style.left = Math.max(4, Math.min(r.left, innerWidth - m.offsetWidth - 4)) + 'px';
    m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 4) + 'px';
    m.querySelector('[data-wsact]').focus({ preventScroll: true });
  }
  async function wsAction(act, cwd, color) {
    const p = projectAt(cwd), name = p?.name || base(cwd);
    const upd = async body => { try { await api('/projects/update', { ...(p ? { id: p.id } : { path: cwd }), ...body }); await refresh(); return true; } catch (e) { toast(e.message, 'err'); return false; } };
    if (act === 'focus') setFocus(S.focus === norm(cwd) ? '' : cwd);
    else if (act === 'new') newSession(cwd);
    else if (act === 'rename') { const v = prompt('Workspace name', name)?.trim(); if (v && v !== name && await upd({ name: v })) toast('Workspace renamed'); }
    else if (act === 'color') await upd({ color });
    else if (act === 'branch') { if (await upd({ refreshBranch: true })) { const b = projectAt(cwd)?.branch; toast(b && b !== 'workspace' ? `On branch ${b}` : 'Not a Git repository'); } }
    else if (act === 'terminal') api('/terminal', { path: cwd }).then(r => toast(`Opened a terminal in ${r.path}`), e => toast(e.message, 'err'));
    else if (act === 'copy') copy(cwd);
    else if (act === 'hide') {
      const on = !p?.hidden;
      if (await upd({ hidden: on })) { if (on && S.focus === norm(cwd)) setFocus(''); toast(on ? `${name} hidden. Its sessions are under Archived; open its ⋯ there to show it again.` : `${name} shown`); }
    }
  }
  // Alt+J / Alt+K: the next / previous session that needs you, across every workspace, in sidebar priority order.
  function stepAttention(dir) {
    const list = items().filter(needsYou), sel = selKey();
    if (!list.length) { toast('Nothing needs you right now'); return; }
    const i = list.findIndex(it => it.key === sel);
    openItem(list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length].key);
  }
  // Ctrl/⌘+K: the command palette. Jump to a session, start one in a workspace, or run a command (filters, pages, theme,
  // density, sidebar) by typing part of its name; a leading > lists commands only.
  const ICON_CMD = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l4 4-4 4M12 16h7"/></svg>';
  const MOD = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⌘' : 'Ctrl';
  function paletteActions() {
    const go = h => () => { location.hash = h; };
    const on = (cur, v) => cur === v ? 'current' : '';
    const voice = voiceSession();
    return [
      { label: 'New session', keywords: 'start create launch', kbd: 'Alt+N', run: () => newSession() },
      ...(voice ? [{ label: voice._live ? 'End live voice call' : 'Start live voice on the companion computer', keywords: '/live call microphone speaker', kbd: 'Alt+Shift+L', run: () => voiceAction(voice._live ? 'stop' : 'start') }] : []),
      ...(homeVoice() ? [{ label: 'Start live voice on the companion computer', keywords: '/live call microphone speaker', kbd: 'Alt+Shift+L', run: () => voiceAction('start') }] : []),
      ...(voice?._live ? [{ label: voice._live.muted ? 'Unmute live microphone' : 'Mute live microphone', keywords: '/live call audio', run: () => voiceAction(voice._live.muted ? 'unmute' : 'mute') }] : []),
      { label: 'Next session that needs you', keywords: 'attention waiting review jump', kbd: 'Alt+J', run: () => stepAttention(1) },
      { label: 'Show all sessions', keywords: 'filter all', hint: on(S.filter, 'all'), run: () => setFilter('all') },
      { label: 'Show active sessions', keywords: 'filter active working review', hint: on(S.filter, 'active'), run: () => setFilter('active') },
      { label: 'Show sessions in the panel', keywords: 'filter panel', hint: on(S.filter, 'panel'), run: () => setFilter('panel') },
      { label: 'Show archived sessions', keywords: 'filter archived archive', hint: on(S.filter, 'archived'), run: () => setFilter('archived') },
      { label: 'Engine: all', keywords: 'filter engine omp claude code both', hint: on(S.engineFilter || 'all', 'all'), run: () => setEngineFilter('all') },
      { label: 'Engine: OMP only', keywords: 'filter engine omp', hint: on(S.engineFilter, 'omp'), run: () => setEngineFilter('omp') },
      { label: 'Engine: Claude Code only', keywords: 'filter engine claude code', hint: on(S.engineFilter, 'claude'), run: () => setEngineFilter('claude') },
      { label: 'Engine: Antigravity CLI only', keywords: 'filter engine agy antigravity', hint: on(S.engineFilter, 'agy'), run: () => setEngineFilter('agy') },
      { label: 'Engine: Codex CLI only', keywords: 'filter engine codex openai gpt', hint: on(S.engineFilter, 'codex'), run: () => setEngineFilter('codex') },
      { label: 'Group sessions by status', keywords: 'group by time status', hint: on(S.groupBy, 'time'), run: () => setGroupBy('time') },
      { label: 'Group sessions by project', keywords: 'group by project workspace folder', hint: on(S.groupBy, 'project'), run: () => setGroupBy('project') },
      { label: 'Open Settings', keywords: 'preferences config page', run: go('#/settings') },
      { label: 'Open Tools', keywords: 'commit worktree stats share skills plugins page', run: go('#/tools') },
      { label: 'Open Spend', keywords: 'cost money usage dollars page', run: go('#/spend') },
      { label: 'Open Screen', keywords: 'remote desktop control page', run: go('#/screen') },
      { label: `Theme: ${THEMES[THEMES[theme] ? theme : 'system'][0].slice(7)}, switch`, keywords: 'theme dark light system appearance toggle', run: cycleTheme },
      { label: `Density: ${density()}, switch to ${density() === 'compact' ? 'comfortable' : 'compact'}`, keywords: 'density compact comfortable spacing rows', run: () => setDensity(density() === 'compact' ? 'comfortable' : 'compact') },
      ...(phone() ? [] : [{ label: sideCollapsed() ? 'Show sidebar' : 'Hide sidebar', keywords: 'sidebar collapse expand toggle fold', run: () => setSideCollapsed(!sideCollapsed()) }]),
      { label: 'Keyboard shortcuts', keywords: 'help keys hotkeys', kbd: '?', run: openHelp },
    ];
  }
  function switcherRows(query) {
    const cmdOnly = query.trimStart().startsWith('>'), words = query.replace(/^\s*>/, '').toLowerCase().split(/\s+/).filter(Boolean), hit = s => words.every(w => s.includes(w));
    const acts = paletteActions().filter(a => hit((a.label + ' ' + a.keywords).toLowerCase())).slice(0, words.length || cmdOnly ? 20 : 6).map(a => ({ a }));
    if (cmdOnly) return acts;
    const all = items(), ws = new Map();
    for (const p of S.store?.projects || []) if (!p.hidden) ws.set(norm(p.path), { cwd: p.path, folder: p.name, color: p.color });
    for (const it of all) if (!ws.has(norm(it.cwd)) && !it.hiddenWs) ws.set(norm(it.cwd), { cwd: it.cwd, folder: it.folder, color: it.color });
    const sessions = all.filter(it => (!(it.archived || it.hiddenWs) || it.needsReview || it.working) && hit(it.text + ' ' + it.folder.toLowerCase())).slice(0, words.length ? 12 : 8).map(it => ({ it }));
    const folders = [...ws.values()].filter(w => hit((w.folder + ' ' + w.cwd).toLowerCase())).slice(0, words.length ? 6 : 4).map(w => ({ w }));
    return words.length ? [...sessions, ...acts, ...folders] : [...sessions, ...folders, ...acts];
  }
  function openSwitcher(prefix = '') {
    modal('Go to', `<input id="swInput" class="sw-input" placeholder="Search sessions, workspaces and commands…" aria-label="Search sessions, workspaces and commands" role="combobox" aria-controls="swList" aria-expanded="true" aria-autocomplete="list" autocomplete="off" spellcheck="false"><div id="swList" class="sw-list" role="listbox" aria-label="Results"></div><div class="sw-foot"><kbd>↑</kbd><kbd>↓</kbd> select, <kbd>Enter</kbd> open, <kbd>&gt;</kbd> commands only, <kbd>Esc</kbd> close</div>`);
    const m = $('#modal');
    if (!m) return;
    m.classList.add('switcher'); m._switcher = { hi: 0, rows: [] };
    const input = $('#swInput'); if (prefix) input.value = prefix;
    renderSwitcher();
    input.focus();
  }
  const kbdHtml = combo => combo.split(/\s*,\s*/).map(c => c.split('+').map(k => `<kbd>${esc(k === 'Ctrl' ? MOD : k)}</kbd>`).join('')).join(' ');
  function renderSwitcher() {
    const m = $('#modal'), sw = m?._switcher, input = $('#swInput');
    if (!sw || !input) return;
    sw.rows = switcherRows(input.value); sw.hi = Math.max(0, Math.min(sw.hi, sw.rows.length - 1));
    let last = '';
    $('#swList').innerHTML = sw.rows.map((r, i) => {
      const kind = r.a ? 'Commands' : r.it ? 'Sessions' : 'New session in a workspace', head = kind !== last ? `<div class="sw-label" role="presentation">${kind}</div>` : '';
      last = kind;
      return head + `<button type="button" class="sw-row${i === sw.hi ? ' hi' : ''}" role="option" id="sw-${i}" aria-selected="${i === sw.hi}" data-swi="${i}" tabindex="-1">${r.a
        ? `<span class="sw-act" aria-hidden="true">${ICON_CMD}</span><span class="sw-t">${esc(r.a.label)}</span><span class="sw-hint">${r.a.hint ? esc(r.a.hint) : ''}</span><span>${r.a.kbd ? kbdHtml(r.a.kbd) : ''}</span>`
        : r.it
        ? `<span class="dot ${r.it.needsReview ? 'review' : r.it.status}"></span><span class="sw-t">${esc(r.it.title)}</span><span class="sw-ws" style="--pc:${esc(r.it.color)}">${esc(r.it.folder)}</span><span class="sw-ago">${esc(ago(r.it.at))}</span>`
        : `<span class="sw-plus" aria-hidden="true">${ICON_PLUS}</span><span class="sw-t">New session in <b>${esc(r.w.folder)}</b></span><span class="sw-ws sw-path" style="--pc:${esc(r.w.color)}" title="${esc(r.w.cwd)}">${esc(midPath(r.w.cwd))}</span><span></span>`}</button>`;
    }).join('') || '<div class="sw-empty">No session, workspace or command matches.</div>';
    input.setAttribute('aria-activedescendant', sw.rows.length ? 'sw-' + sw.hi : '');
    $('#sw-' + sw.hi)?.scrollIntoView({ block: 'nearest' });
  }
  function pickSwitcher(i) {
    const r = $('#modal')?._switcher?.rows[i];
    if (!r) return;
    closeModal();
    if (r.a) r.a.run(); else if (r.it) openItem(r.it.key); else newSession(r.w.cwd);
  }
  // ?: every keyboard shortcut on one sheet, the composer's own (Settings › Hotkeys) included as they are set.
  function openHelp() {
    const h = hotkeys();
    const sec = (title, rows) => `<section class="keys-sec"><h4>${title}</h4><dl class="keys">${rows.filter(r => r[1]).map(([what, keys]) => `<dt>${esc(what)}</dt><dd>${kbdHtml(keys)}</dd>`).join('')}</dl></section>`;
    modal('Keyboard shortcuts', sec('Anywhere', [
      ['Command palette: sessions, workspaces, commands', 'Ctrl+K'],
      ['Search sessions', '/'],
      ['New session', 'Alt+N'],
      ['Next / previous session that needs you', 'Alt+J, Alt+K'],
      ['Close a menu or dialog, clear the search', 'Esc'],
      ['This sheet', '?'],
    ]) + sec('In a session', [
      ['Previous / next prompt in the thread', 'Alt+↑, Alt+↓'],
      ['Plan mode on or off', 'Alt+Shift+P'],
      ['Start or end live voice on the companion computer', 'Alt+Shift+L'],
      ['Live controls focused: mute, microphone, speaker, end call', 'Space, I, O, Esc'],
    ]) + sec('Message box', [
      ['Send (steers a running turn)', 'Enter'],
      ['New line', 'Shift+Enter'],
      ...HOTKEYS.map(([a, label]) => [label, h[a]]),
      ['Next / previous model role', 'Ctrl+P, Ctrl+Shift+P'],
      ['Enhance the draft', 'Ctrl+Shift+E'],
      ['Take the suggested completion', 'Tab'],
      ['Claude Code permission mode', 'Shift+Tab'],
    ]) + `<p class="muted" style="margin:14px 0 0;font-size:12px">Change the message box keys in <a href="#/settings" data-modal-close>Settings › Hotkeys</a>.</p>`);
    $('#modal')?.classList.add('help-sheet');
  }
  // Theme: follow the system, or always light / dark. Saved in this browser; boot.js applies it before the first paint.
  const THEMES = { system: ['Theme: system', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>'], light: ['Theme: light', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'], dark: ['Theme: dark', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>'] };
  function applyTheme(t) {
    if (!THEMES[t]) t = 'system';
    const root = document.documentElement;
    if (root?.dataset) { if (t === 'system') delete root.dataset.theme; else root.dataset.theme = t; }
    const b = $('#themeBtn');
    if (b) { b.innerHTML = THEMES[t][1]; b.title = THEMES[t][0] + ' (click to change)'; b.setAttribute('aria-label', THEMES[t][0]); }
    return t;
  }
  let theme = 'system'; try { theme = localStorage.getItem('omp-theme') || 'system'; } catch {}
  theme = applyTheme(theme);
  function cycleTheme() { const order = Object.keys(THEMES); theme = applyTheme(order[(order.indexOf(theme) + 1) % order.length]); try { localStorage.setItem('omp-theme', theme); } catch {} toast(THEMES[theme][0]); }
  $('#themeBtn')?.addEventListener('click', cycleTheme);
  // Formula size: a slider in the sidebar footer (beside the theme toggle on phones) scales every rendered formula through
  // --math-scale, so nothing re-renders. Saved in this browser; the popover previews a formula at the chosen size.
  const MATH_PREVIEW = String.raw`f(t)=\dfrac{e^{t}-e^{-2t}}{t}`;
  function showMathPreview() { const p = $('#mathPreview'); if (p && $('#mathSize')?.classList.contains('open')) p.innerHTML = mathInline(MATH_PREVIEW, '$' + MATH_PREVIEW + '$'); }
  function setMathScale(pct, save) {
    pct = Math.round(Math.max(80, Math.min(200, Number(pct) || 100)) / 5) * 5;
    document.documentElement?.style?.setProperty('--math-scale', String(pct / 100));
    const r = $('#mathScale'), o = $('#mathScaleOut');
    if (r) { r.value = String(pct); r.setAttribute('aria-valuetext', pct + '%'); }
    if (o) o.textContent = pct + '%';
    if (save) try { localStorage.setItem('omp-math-scale', String(pct)); } catch {}
  }
  let mathScale = 100; try { mathScale = localStorage.getItem('omp-math-scale') || 100; } catch {}
  setMathScale(mathScale);
  $('#mathScale')?.addEventListener('input', e => setMathScale(e.target.value, true));
  $('#mathScaleReset')?.addEventListener('click', () => setMathScale(100, true));
  // Sidebar width: drag the right edge (or focus it and press ←/→); double-click resets. Saved in this browser.
  const SIDE_MIN = 220, SIDE_MAX = 520, SIDE_DEFAULT = 300;
  function setSideWidth(w, save) {
    w = Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, w)));
    document.documentElement?.style?.setProperty('--side-w', w + 'px');
    $('#sideResize')?.setAttribute('aria-valuenow', String(w));
    if (save) try { localStorage.setItem('omp-side-w', String(w)); } catch {}
    return w;
  }
  const sideWidth = () => $('#sidebar')?.getBoundingClientRect?.().width || SIDE_DEFAULT;
  {
    const h = $('#sideResize');
    h?.setAttribute?.('aria-valuenow', String(Math.round(sideWidth())));
    h?.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('dragging');
      const left = $('#sidebar').getBoundingClientRect().left;
      const move = ev => setSideWidth(ev.clientX - left);
      const up = ev => { h.releasePointerCapture(ev.pointerId); h.classList.remove('dragging'); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); setSideWidth(ev.clientX - left, true); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
    h?.addEventListener('dblclick', () => setSideWidth(SIDE_DEFAULT, true));
    h?.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setSideWidth(sideWidth() + (e.key === 'ArrowRight' ? 16 : -16), true); } });
  }
  // On-screen keyboards shrink only the visual viewport: iOS keeps 100dvh at full height and scrolls the whole page up to
  // reveal the focused field, then often leaves that offset behind when the keyboard closes, stranding the composer
  // mid-screen under a black gap. The app scrolls inside its own panes, so once the visible area is full height again the
  // page belongs at 0. Keyboard up (short) or pinch-zoomed (scale > 1): the page offset is intentional, leave it alone.
  const vv = window.visualViewport;
  if (vv) {
    const unscrollPage = () => {
      if (vv.scale > 1.01 || document.documentElement.clientHeight - vv.height > 1) return;
      if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    };
    vv.addEventListener('resize', unscrollPage);
    addEventListener('scroll', unscrollPage); // only the page's own scroll reaches window: pane scrolls don't bubble
  }
  // ---------- image lightbox ----------
  // Any chat, tool, queued or not-yet-sent image opens over the whole window, as large as fits and never enlarged past its
  // own pixels. What the thread shows (a message's small preview) appears at once; the image itself replaces it once decoded:
  // the stored copy the model got (a message's or queued message's ref, a tool image: /api/tool-image) or the composer's
  // attachment. The <img> is laid out at its displayed size and only translated, never a scaled bitmap, so text stays sharp
  // at every zoom; zoomed in to 4 screen pixels per image pixel and more it is drawn pixelated, each pixel crisp.
  // Zoom: wheel or trackpad pinch toward the pointer, two-finger pinch and double tap/click toward the point, − % + (the %
  // switches between fit and 1:1), keys + − 0 1 (with or without Ctrl/⌘). Zoomed, it pans by drag, one finger (with momentum),
  // a trackpad's two-finger scroll or Shift+wheel, and the arrow keys; its edges stay inside the view. The images of one
  // message, tool card, queued message or the composer strip page with ‹ ›, ←/→ (unzoomed), Home/End or a sideways swipe.
  // Esc, a click or tap beside the image and (unzoomed) a downward swipe close it; a tap on the image hides the bars.
  let lb = null;
  const LB_MAX = 8, LB_STEP = 1.5;
  const lbSvg = d => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const LB_ICON = {
    close: lbSvg('<path d="M6 6l12 12M18 6L6 18"/>'), prev: lbSvg('<path d="M15 5l-7 7 7 7"/>'), next: lbSvg('<path d="M9 5l7 7-7 7"/>'),
    out: lbSvg('<path d="M5 12h14"/>'), in: lbSvg('<path d="M5 12h14M12 5v14"/>'),
    copy: lbSvg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
    download: lbSvg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'), open: lbSvg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  };
  const lbReduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const lbCanCopy = () => !!(navigator.clipboard?.write && window.ClipboardItem);
  // The images opened together: those of the clicked one's message, tool card, queued message or composer strip that show.
  function lbGallery(img) {
    const root = img.closest('.bubble, .tool-images, .queued-image, #imagePreview, .attach-preview');
    let list = root ? [...root.querySelectorAll('.msg-image-btn img, [data-lightbox] img')].filter(i => i.getAttribute('src')) : [];
    if (!list.includes(img)) list = [img];
    return { items: list.map(lbItem), index: list.indexOf(img) };
  }
  // One image: thumb (the element it opened from), src (shown first), and where its full-size copy comes from: fullId (a
  // stored image), attach (a composer attachment's data) or src itself (a tool image's object URL); with the pixel size,
  // byte size and name when known, and file (a tool image's source file, for Open file).
  function lbItem(img) {
    const btn = img.closest('.msg-image-btn, [data-lightbox]'), d = btn?.dataset || {}, tool = img.dataset.toolImage;
    const attach = img.closest('#imagePreview, .attach-preview') ? S.attachments.find(a => a.view === S.view && a.image && a.name === img.alt) : null;
    return {
      thumb: img, src: img.currentSrc || img.src, fullId: d.full || '', attach: attach?.image || null,
      w: +d.w || (tool && +img.getAttribute('width')) || 0, h: +d.h || (tool && +img.getAttribute('height')) || 0,
      size: +d.size || (tool && toolImageBytes.get(tool)) || (attach ? Math.floor(attach.image.data.length * 3 / 4) : 0),
      name: tool || attach ? img.alt : '', mime: attach?.image.mimeType || '',
      file: img.closest('.tool-images')?.querySelector('[data-open-file]')?.dataset.openFile || '',
    };
  }
  function openLightbox(img) {
    if (!img || !safeImg(img.currentSrc || img.src)) return;
    const { items, index } = lbGallery(img), many = items.length > 1;
    const returnFocus = lb ? lb.returnFocus : document.activeElement;
    closeLightbox(true);
    const el = document.createElement('div');
    el.id = 'lightbox'; el.className = 'lightbox'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Image viewer');
    const lbBtn = (act, label, icon, text = '') => `<button type="button" class="lb-btn${text ? ' lb-has-label' : ''}" data-lb="${act}" aria-label="${label}" title="${label}">${icon}${text ? `<span class="lb-label">${text}</span>` : ''}</button>`;
    el.innerHTML = `<div class="lb-stage"><img class="lb-img" alt="" draggable="false"></div>`
      + `<div class="lb-top">${many ? '<span class="lb-count"></span>' : ''}<div class="lb-title"><span class="lb-name"></span><span class="lb-meta"></span></div>${lbBtn('close', 'Close (Esc)', LB_ICON.close)}</div>`
      + (many ? lbBtn('prev', 'Previous image (←)', LB_ICON.prev).replace('lb-btn', 'lb-btn lb-nav lb-prev') + lbBtn('next', 'Next image (→)', LB_ICON.next).replace('lb-btn', 'lb-btn lb-nav lb-next') : '')
      + `<div class="lb-bar"><div class="lb-group" role="group" aria-label="Zoom">${lbBtn('out', 'Zoom out (−)', LB_ICON.out)}<button type="button" class="lb-btn lb-pct" data-lb="toggle"></button>${lbBtn('in', 'Zoom in (+)', LB_ICON.in)}</div>`
      + `<div class="lb-group">${lbCanCopy() ? lbBtn('copy', 'Copy image', LB_ICON.copy, 'Copy') : ''}<a class="lb-btn lb-has-label" data-lb="download" aria-label="Download" title="Download">${LB_ICON.download}<span class="lb-label">Download</span></a>${lbBtn('open', 'Open file in editor', LB_ICON.open, 'Open file')}</div></div>`
      + '<p class="sr-only" aria-live="polite" data-lb-live></p>';
    document.body.appendChild(el);
    document.documentElement.classList.add('lb-open');
    const L = lb = { el, stage: el.querySelector('.lb-stage'), img: el.querySelector('.lb-img'), items, i: index, returnFocus, owned: [], ptrs: new Map(), s: 1, x: 0, y: 0, dx: 0, dy: 0, natW: 1, natH: 1, fit: 1, fill: 1, max: LB_MAX, v: null, anim: 0 };
    L.stage.addEventListener('pointerdown', lbDown);
    L.stage.addEventListener('pointermove', lbPtrMove);
    L.stage.addEventListener('pointerup', lbUp);
    L.stage.addEventListener('pointercancel', lbUp);
    L.stage.addEventListener('wheel', lbWheel, { passive: false });
    el.addEventListener('click', lbClick);
    el.addEventListener('gesturestart', e => e.preventDefault()); // iOS Safari: no page zoom under the viewer
    el.addEventListener('contextmenu', e => { if (e.target !== L.img) e.preventDefault(); });
    lbShow(index, 0, true);
    el.querySelector('[data-lb="close"]').focus({ preventScroll: true });
  }
  // The area the image fits in and stays within: the window less the bars (unless hidden) and, beside several images, the ‹ ›.
  function lbView(L) {
    const r = L.stage.getBoundingClientRect(), bare = L.el.classList.contains('lb-bare');
    const pad = r.width < 600 ? 4 : 16, side = !bare && L.items.length > 1 && r.width >= 600 ? 72 : pad;
    const top = bare ? 0 : Math.max(0, L.el.querySelector('.lb-top').getBoundingClientRect().bottom - r.top);
    const bottom = bare ? 0 : Math.max(0, r.bottom - L.el.querySelector('.lb-bar').getBoundingClientRect().top);
    return { l: side, t: top + pad, w: Math.max(1, r.width - side * 2), h: Math.max(1, r.height - top - bottom - pad * 2), left: r.left, top: r.top, W: r.width, H: r.height };
  }
  function lbFit(L) {
    const v = L.v = lbView(L);
    L.fit = Math.min(v.w / L.natW, v.h / L.natH, 1);
    // Double tap/click target: fill the view's other side (a tall screenshot fills the width), at least twice the fit.
    L.max = Math.max(LB_MAX, L.fit);
    L.fill = Math.min(L.max, Math.max(L.fit * 2, Math.max(v.w / L.natW, v.h / L.natH)));
  }
  // Where the image's edge goes on one axis: centred while it fits, else kept covering the view (soft: overscroll at a third).
  const lbAxis = (p, size, lo, len, soft) => {
    if (size <= len) return lo + (len - size) / 2;
    const min = lo + len - size;
    return p > lo ? (soft ? lo + (p - lo) / 3 : lo) : p < min ? (soft ? min - (min - p) / 3 : min) : p;
  };
  const lbCentered = (L, s) => ({ s, x: lbAxis(0, L.natW * s, L.v.l, L.v.w), y: lbAxis(0, L.natH * s, L.v.t, L.v.h) });
  const lbZoomed = L => L.s > L.fit * 1.01;
  function lbRender(L) {
    const dpr = window.devicePixelRatio || 1, px = n => Math.round(n * dpr) / dpr, st = L.img.style;
    st.width = L.natW * L.s + 'px'; st.height = L.natH * L.s + 'px';
    st.transform = `translate3d(${px(L.x + L.dx)}px,${px(L.y + L.dy)}px,0)`;
    L.el.classList.toggle('lb-zoomed', lbZoomed(L));
    L.el.classList.toggle('lb-pixels', L.s * dpr >= 4 && lbZoomed(L));
    const pct = Math.round(L.s * 100) + '%', b = L.el.querySelector('.lb-pct');
    if (b.textContent !== pct) b.textContent = pct;
    // The % button: from 1:1 back to fit (or, when 1:1 is the fit, to 200%); from anywhere else to 1:1.
    const label = `Zoom ${pct}: ${Math.abs(L.s - 1) >= .01 ? 'show actual size, 1:1 (1)' : L.fit >= .99 ? 'zoom to 200%' : 'fit to screen (0)'}`;
    if (b.getAttribute('aria-label') !== label) { b.setAttribute('aria-label', label); b.title = label; }
  }
  // Move (and zoom) to `to`, animated unless reduced motion is asked for; a full-size image that loaded meanwhile swaps in after.
  function lbMoveTo(L, to, animate, done) {
    cancelAnimationFrame(L.anim);
    const target = { dx: 0, dy: 0, ...to };
    const finish = () => { L.anim = 0; done?.(); const p = L.pending; if (p && !L.ptrs.size) { L.pending = null; p(); } };
    if (!animate || lbReduced()) { Object.assign(L, target); lbRender(L); finish(); return; }
    const from = {}, t0 = performance.now(), ms = 220;
    for (const k in target) from[k] = L[k];
    const step = now => {
      if (lb !== L) return;
      const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 3);
      for (const k in target) L[k] = from[k] + (target[k] - from[k]) * e;
      lbRender(L);
      if (p < 1) L.anim = requestAnimationFrame(step); else finish();
    };
    L.anim = requestAnimationFrame(step);
  }
  // Zoom to scale s keeping the point (cx, cy) of the view (default its centre) where it is, edges kept in view.
  function lbZoom(L, s, cx, cy, animate) {
    s = Math.min(L.max, Math.max(L.fit, s));
    cx ??= L.v.l + L.v.w / 2; cy ??= L.v.t + L.v.h / 2;
    const k = s / L.s;
    lbMoveTo(L, { s, x: lbAxis(cx - (cx - L.x) * k, L.natW * s, L.v.l, L.v.w), y: lbAxis(cy - (cy - L.y) * k, L.natH * s, L.v.t, L.v.h) }, animate);
  }
  const lbToggleZoom = (L, cx, cy) => lbZoomed(L) ? lbZoom(L, L.fit, cx, cy, true) : lbZoom(L, L.fill, cx, cy, true);
  function lbPan(L, dx, dy, animate) { lbMoveTo(L, { x: lbAxis(L.x + dx, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y + dy, L.natH * L.s, L.v.t, L.v.h) }, animate); }
  const lbName = (L, it) => it.name || (L.items.length > 1 ? `Image ${L.items.indexOf(it) + 1}` : 'Image');
  function lbFileName(L, it) {
    if (it.name && /\.\w{2,5}$/.test(it.name)) return it.name;
    const mime = it.mime || /^data:(image\/[\w+.-]+)/.exec(it.best || it.src)?.[1] || '', ext = it.fullId.split('.').pop() || IMAGE_EXT_OF[mime] || 'png';
    return `${(it.name || 'image').replace(/[\\/:*?"<>|]+/g, '-')}${L.items.length > 1 ? '-' + (L.items.indexOf(it) + 1) : ''}.${ext}`;
  }
  const IMAGE_EXT_OF = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  function lbMeta(L) {
    const it = L.items[L.i], w = it.pw || it.w || it.thumb.naturalWidth, h = it.ph || it.h || it.thumb.naturalHeight;
    const state = it.state === 'loading' ? 'Loading full size…' : it.state === 'gone' ? 'Preview only: the full image is no longer stored' : it.state === 'failed' ? 'Preview only: the full image could not load' : '';
    L.el.querySelector('.lb-name').textContent = lbName(L, it);
    L.el.querySelector('.lb-meta').textContent = [imageMeta(w, h, it.size), state].filter(Boolean).join(' · ');
    const count = L.el.querySelector('.lb-count'); if (count) count.textContent = `${L.i + 1} / ${L.items.length}`;
    const a = L.el.querySelector('[data-lb="download"]'); a.href = it.best || it.src; a.download = lbFileName(L, it);
    const open = L.el.querySelector('[data-lb="open"]'); open.hidden = !it.file; if (it.file) open.title = `Open ${it.file} in editor`;
  }
  // Show image i: fit, from the thumbnail it opened from (opening), else sliding in from dir; then its full size loads.
  function lbShow(i, dir, opening) {
    const L = lb; if (!L) return;
    L.i = (i + L.items.length) % L.items.length;
    const it = L.items[L.i];
    cancelAnimationFrame(L.anim);
    L.img.src = it.best || it.src; L.img.alt = lbName(L, it);
    L.natW = it.pw || it.w || it.thumb.naturalWidth || 1; L.natH = it.ph || it.h || it.thumb.naturalHeight || 1;
    L.dx = L.dy = 0; L.el.style.removeProperty('--lb-fade');
    lbFit(L);
    const end = lbCentered(L, L.fit), r = opening && it.thumb.isConnected ? it.thumb.getBoundingClientRect() : null;
    if (r?.width && !lbReduced()) {
      const s0 = Math.min(r.width / L.natW, r.height / L.natH);
      Object.assign(L, { s: s0, x: r.left - L.v.left + (r.width - L.natW * s0) / 2, y: r.top - L.v.top + (r.height - L.natH * s0) / 2 });
      lbRender(L); lbMoveTo(L, end, true);
    } else if (dir && !lbReduced()) {
      Object.assign(L, end, { x: end.x + dir * 48 });
      L.img.classList.remove('lb-in'); void L.img.offsetWidth; L.img.classList.add('lb-in');
      lbRender(L); lbMoveTo(L, end, true);
    } else { Object.assign(L, end); lbRender(L); }
    lbMeta(L);
    if (!opening) { const live = L.el.querySelector('[data-lb-live]'); if (live) live.textContent = `${lbName(L, it)}, ${L.i + 1} of ${L.items.length}`; }
    lbLoadFull(L, it);
  }
  const lbNav = d => { const L = lb; if (L && !L.closing && L.items.length > 1) lbShow(L.i + d, d); };
  // A copy of an object URL the lightbox owns (revoked on close): the thread's cache may revoke its own meanwhile.
  async function lbOwn(L, blob) { const u = URL.createObjectURL(blob); L.owned.push(u); return u; }
  async function lbLoadFull(L, it) {
    if (it.best || it.state === 'loading' || it.state === 'gone') return;
    let blob = null;
    if (it.fullId || it.attach || /^blob:/.test(it.src)) {
      it.state = 'loading'; lbMeta(L);
      try {
        if (it.attach) blob = await (await fetch(`data:${it.attach.mimeType};base64,${it.attach.data}`)).blob();
        else {
          const u = it.fullId ? await toolImageUrl(it.fullId) : it.src;
          if (u === 'gone') it.state = 'gone';
          else if (u) blob = await (await fetch(u)).blob();
        }
      } catch { blob = null; }
    }
    if (lb !== L) return;
    if (!blob) { if (it.state === 'loading') it.state = it.fullId ? 'failed' : ''; if (L.items[L.i] === it) lbMeta(L); return; }
    const url = await lbOwn(L, blob), probe = new Image();
    probe.src = url;
    try { await probe.decode(); } catch { }
    if (lb !== L) return;
    if (!probe.naturalWidth) { it.state = it.fullId ? 'failed' : ''; if (L.items[L.i] === it) lbMeta(L); return; }
    Object.assign(it, { best: url, state: '', pw: probe.naturalWidth, ph: probe.naturalHeight, size: blob.size, mime: blob.type || it.mime });
    if (L.items[L.i] !== it) return;
    const swap = () => {
      if (lb !== L || L.closing || L.items[L.i] !== it) return;
      // Same place and displayed size, now at the image's own resolution; at fit it fits again (the fit may grow).
      const wasFit = !lbZoomed(L), k = L.natW / it.pw;
      L.natW = it.pw; L.natH = it.ph; L.img.src = url; L.s *= k;
      lbFit(L);
      if (wasFit) Object.assign(L, lbCentered(L, L.fit));
      else Object.assign(L, { x: lbAxis(L.x, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y, L.natH * L.s, L.v.t, L.v.h) });
      lbRender(L); lbMeta(L);
    };
    if (L.ptrs.size || L.anim) L.pending = swap; else swap();
  }
  function closeLightbox(instant) {
    const L = lb; if (!L || L.closing) { if (instant && L) lbRemove(L); return; }
    L.closing = true;
    cancelAnimationFrame(L.anim); clearTimeout(L.tapTimer);
    if (L.returnFocus?.isConnected) L.returnFocus.focus({ preventScroll: true });
    const it = L.items[L.i], r = it.thumb.isConnected ? it.thumb.getBoundingClientRect() : null;
    if (instant || lbReduced()) { lbRemove(L); return; }
    L.el.classList.add('lb-closing');
    const seen = r && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && !imageHidden(it.thumb);
    if (seen) {
      const s = Math.min(r.width / L.natW, r.height / L.natH);
      lbMoveTo(L, { s, x: r.left - L.v.left + (r.width - L.natW * s) / 2, y: r.top - L.v.top + (r.height - L.natH * s) / 2 }, true, () => lbRemove(L));
    } else L.el.classList.add('lb-fadeout');
    setTimeout(() => lbRemove(L), 260);
  }
  function lbRemove(L) {
    if (L.removed) return;
    L.removed = true; cancelAnimationFrame(L.anim); clearTimeout(L.tapTimer);
    L.el.remove();
    for (const u of L.owned) URL.revokeObjectURL(u);
    if (lb === L) { lb = null; document.documentElement.classList.remove('lb-open'); }
  }
  function lbCopy(L) {
    const img = L.img, png = new Promise((resolve, reject) => {
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      c.toBlob(b => b ? resolve(b) : reject(new Error('the image could not be encoded')), 'image/png');
    });
    // The item holds a promise, so the write starts inside the click as Safari requires.
    navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => toast('Image copied'), e => toast(`Could not copy the image${e?.message ? ': ' + e.message : ''}.`, 'err'));
  }
  function lbClick(e) {
    const L = lb, act = e.target.closest?.('[data-lb]')?.dataset.lb;
    if (!L || L.closing || !act) return;
    if (act === 'download') return; // the link downloads; its href is the full image once loaded
    e.preventDefault();
    const it = L.items[L.i];
    if (act === 'close') closeLightbox();
    else if (act === 'prev') lbNav(-1);
    else if (act === 'next') lbNav(1);
    else if (act === 'in') lbZoom(L, L.s * LB_STEP, undefined, undefined, true);
    else if (act === 'out') lbZoom(L, L.s / LB_STEP, undefined, undefined, true);
    else if (act === 'toggle') lbZoom(L, Math.abs(L.s - 1) < .01 ? (L.fit >= .99 ? 2 : L.fit) : 1, undefined, undefined, true);
    else if (act === 'copy') lbCopy(L);
    else if (act === 'open' && it.file) { closeLightbox(); openFile(it.file, 0); }
  }
  function lbWheel(e) {
    const L = lb; if (!L || L.closing) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? L.v.h : 1, dx = e.deltaX * unit, dy = e.deltaY * unit;
    // A trackpad's two-finger scroll (sideways movement or fractional steps) or Shift+wheel pans; a mouse wheel, Ctrl/⌘+wheel
    // and a trackpad pinch (which browsers send as Ctrl+wheel) zoom toward the pointer.
    const scroll = !e.ctrlKey && !e.metaKey && (e.shiftKey || dx !== 0 || (e.deltaMode === 0 && dy % 1 !== 0));
    if (scroll) { if (lbZoomed(L)) lbPan(L, -(e.shiftKey && !dx ? dy : dx), e.shiftKey && !dx ? 0 : -dy); return; }
    const k = e.ctrlKey && Math.abs(dy) < 50 ? .01 : .002;
    lbZoom(L, L.s * Math.exp(-Math.max(-60, Math.min(60, dy)) * k), e.clientX - L.v.left, e.clientY - L.v.top);
  }
  function lbGesture(L, e) {
    const p = [...L.ptrs.values()];
    if (p.length >= 2) {
      const [a, b] = p;
      L.g = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - L.v.left, my: (a.y + b.y) / 2 - L.v.top, s0: L.s, x0: L.x, y0: L.y };
      L.g.cx = L.g.mx; L.g.cy = L.g.my;
    } else if (p.length) {
      L.g = { mode: '', x0: p[0].x, y0: p[0].y, ix: L.x, iy: L.y, t: performance.now(), type: e.pointerType, onImg: e.target === L.img, vx: 0, vy: 0, lt: performance.now(), lx: p[0].x, ly: p[0].y };
    }
  }
  function lbDown(e) {
    const L = lb; if (!L || L.closing || (e.pointerType === 'mouse' && e.button !== 0)) return;
    try { L.stage.setPointerCapture(e.pointerId); } catch { }
    L.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (L.anim) { cancelAnimationFrame(L.anim); L.anim = 0; }
    if (L.ptrs.size > 2) return;
    lbGesture(L, e);
  }
  function lbPtrMove(e) {
    const L = lb; if (!L?.g || L.closing || !L.ptrs.has(e.pointerId)) return;
    L.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = L.g, p = [...L.ptrs.values()];
    if (g.mode === 'pinch') {
      if (p.length < 2) return;
      const [a, b] = p, mx = (a.x + b.x) / 2 - L.v.left, my = (a.y + b.y) / 2 - L.v.top;
      let s = g.s0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0;
      if (s < L.fit) s = L.fit * Math.pow(s / L.fit, .4); else if (s > L.max) s = L.max * Math.pow(s / L.max, .4);
      Object.assign(L, { s, x: mx - (g.mx - g.x0) * s / g.s0, y: my - (g.my - g.y0) * s / g.s0 });
      g.cx = mx; g.cy = my;
      lbRender(L); return;
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0, now = performance.now();
    if (!g.mode) {
      if (Math.hypot(dx, dy) < 8) return;
      clearTimeout(L.tapTimer);
      g.mode = lbZoomed(L) ? 'pan' : g.type === 'mouse' ? 'none' : Math.abs(dx) > Math.abs(dy) ? (L.items.length > 1 ? 'swipe' : 'none') : dy > 0 ? 'dismiss' : 'none';
    }
    if (now > g.lt) { const k = 1 / Math.max(16, now - g.lt); g.vx = .7 * (e.clientX - g.lx) * k + .3 * g.vx; g.vy = .7 * (e.clientY - g.ly) * k + .3 * g.vy; }
    g.lt = now; g.lx = e.clientX; g.ly = e.clientY;
    if (g.mode === 'pan') { L.x = lbAxis(g.ix + dx, L.natW * L.s, L.v.l, L.v.w, true); L.y = lbAxis(g.iy + dy, L.natH * L.s, L.v.t, L.v.h, true); lbRender(L); }
    else if (g.mode === 'swipe') { L.dx = dx; lbRender(L); }
    else if (g.mode === 'dismiss') { L.dy = Math.max(0, dy); L.el.style.setProperty('--lb-fade', String(Math.max(.2, 1 - L.dy / 400))); lbRender(L); }
  }
  function lbUp(e) {
    const L = lb; if (!L || !L.ptrs.has(e.pointerId)) return;
    L.ptrs.delete(e.pointerId);
    const g = L.g;
    // One finger lifted from a pinch: the other pans on from where it is.
    if (L.ptrs.size) { if (g?.mode === 'pinch') { lbGesture(L, e); if (L.g) L.g.mode = 'pan'; } return; }
    L.g = null;
    if (!g || L.closing) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0, dt = performance.now() - g.t;
    if (e.type === 'pointercancel' || g.mode === 'pinch' || g.mode === 'none') lbZoom(L, L.s, g.cx, g.cy, true);
    else if (!g.mode) lbTap(L, e, g, dt);
    else if (g.mode === 'swipe') {
      if (Math.abs(dx) > Math.min(120, L.v.W / 4) || (Math.abs(g.vx) > .5 && Math.abs(dx) > 30)) lbNav(dx < 0 ? 1 : -1);
      else lbMoveTo(L, {}, true);
    } else if (g.mode === 'dismiss') {
      if (dy > 110 || (g.vy > .6 && dy > 40)) closeLightbox();
      else { L.el.style.removeProperty('--lb-fade'); lbMoveTo(L, {}, true); }
    } else if (g.mode === 'pan') {
      // A flick carries on for a moment, then stops at the edge.
      const fling = Math.hypot(g.vx, g.vy) > .3 && performance.now() - g.lt < 80 && !lbReduced() ? 220 : 0;
      lbMoveTo(L, { x: lbAxis(L.x + g.vx * fling, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y + g.vy * fling, L.natH * L.s, L.v.t, L.v.h) }, true);
    }
    // A full-size image that loaded during the gesture swaps in once nothing moves (lbMoveTo runs it when its animation ends).
    if (lb === L && !L.anim && !L.closing && L.pending) { const p = L.pending; L.pending = null; p(); }
  }
  // Double tap or double click: zoom in toward the point (or back to fit). A single tap or click beside the image closes;
  // a single tap on it (touch) shows or hides the bars.
  function lbTap(L, e, g, dt) {
    if (dt > 500) return;
    const now = performance.now(), last = L.lastTap, x = e.clientX - L.v.left, y = e.clientY - L.v.top;
    if (last && now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
      L.lastTap = null; clearTimeout(L.tapTimer); lbToggleZoom(L, x, y); return;
    }
    L.lastTap = { t: now, x: e.clientX, y: e.clientY };
    // Closed after this tap's click event, so that click can't land on what lies under the viewer.
    if (!g.onImg) { setTimeout(() => { if (lb === L) closeLightbox(); }); return; }
    if (g.type !== 'mouse') L.tapTimer = setTimeout(() => { if (lb === L && !L.closing) { L.el.classList.toggle('lb-bare'); lbRelayout(L); } }, 320);
  }
  // After a resize or the bars showing/hiding: refit, keeping a zoomed image where it is.
  function lbRelayout(L) {
    const fit = !lbZoomed(L);
    lbFit(L);
    if (fit) Object.assign(L, lbCentered(L, L.fit));
    else Object.assign(L, { s: Math.max(L.s, L.fit), x: lbAxis(L.x, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y, L.natH * L.s, L.v.t, L.v.h) });
    lbRender(L);
  }
  addEventListener('resize', () => { if (lb && !lb.closing) lbRelayout(lb); });
  // Keys while it is open: true when one was handled.
  function lbKey(e) {
    const L = lb; if (!L || L.closing || e.isComposing) return false;
    const mod = e.ctrlKey || e.metaKey, k = e.key, step = e.shiftKey ? 240 : 80;
    if (k === 'Escape') { closeLightbox(); return true; }
    if (mod && keyIs(e, 'c') && !String(getSelection?.() || '') && lbCanCopy()) { lbCopy(L); return true; }
    if (e.altKey || (mod && !['+', '=', '-', '_', '0'].includes(k))) return false;
    if (k === '+' || k === '=') lbZoom(L, L.s * LB_STEP, undefined, undefined, true);
    else if (k === '-' || k === '_') lbZoom(L, L.s / LB_STEP, undefined, undefined, true);
    else if (k === '0') lbZoom(L, L.fit, undefined, undefined, true);
    else if (k === '1') lbZoom(L, 1, undefined, undefined, true);
    else if (k === 'ArrowLeft' || k === 'ArrowRight') { if (lbZoomed(L)) lbPan(L, k === 'ArrowLeft' ? step : -step, 0, true); else lbNav(k === 'ArrowLeft' ? -1 : 1); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { if (!lbZoomed(L)) return false; lbPan(L, 0, k === 'ArrowUp' ? step : -step, true); }
    else if (k === 'PageUp' || k === 'PageDown') { if (lbZoomed(L)) lbPan(L, 0, (k === 'PageUp' ? 1 : -1) * L.v.h * .9, true); else lbNav(k === 'PageUp' ? -1 : 1); }
    else if ((k === 'Home' || k === 'End') && L.items.length > 1) lbShow(k === 'Home' ? 0 : L.items.length - 1, k === 'Home' ? -1 : 1);
    else return false;
    return true;
  }
  document.addEventListener('click', e => {
    if (e.target.closest?.('#lightbox')) return; // its own controls (lbClick)
    const img = e.target.closest?.('.msg-image-btn, [data-lightbox]')?.querySelector('img') || e.target.closest?.('img.msg-image');
    if (!img) return;
    e.preventDefault(); e.stopPropagation();
    // A tool image still loading does nothing yet; one that failed to load is fetched again.
    if (img.dataset.toolImage && !img.getAttribute('src')) { if (img.dataset.state === 'failed') showToolImage(img, true); return; }
    openLightbox(img);
  }, true);
  // While it is open the app's own shortcuts stay off: keys it doesn't use go no further, except Tab (kept inside it below).
  document.addEventListener('keydown', e => {
    if (!lb) return;
    if (lbKey(e)) { e.preventDefault(); e.stopPropagation(); } else if (e.key !== 'Tab') e.stopPropagation();
  }, true);
  // A focused custom panel takes every key a terminal would get (no app shortcuts meanwhile); pastes go bracketed.
  document.addEventListener('keydown', e => {
    const panel = e.target.closest?.('[data-uicustom]');
    if (!panel || e.isComposing || e.metaKey) return;
    const key = termKey(e);
    if (key === null) return;
    e.preventDefault(); e.stopPropagation();
    panelInput(panel.dataset.uicustom, key);
  }, true);
  document.addEventListener('paste', e => {
    const panel = e.target.closest?.('[data-uicustom]'), text = e.clipboardData?.getData('text/plain');
    if (!panel || !text) return;
    e.preventDefault();
    panelInput(panel.dataset.uicustom, `\x1b[200~${text.slice(0, 19000)}\x1b[201~`);
  }, true);
  // Review comment box: Ctrl/⌘+Enter saves, Escape discards.
  document.addEventListener('keydown', e => {
    const f = e.target.closest?.('[data-noteform]');
    if (!f) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveNote(f); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.noteEdit = null; S.lastSig = ''; update(); }
  }, true);
  document.addEventListener('toggle', e => {
    const d = e.target;
    const remember = (map, key) => { if (!key) return; if (d.open === (d.dataset.def === '1')) map.delete(key); else map.set(key, d.open); };
    if (d.classList?.contains('activity')) remember(groupOpen, d.dataset.gid);
    else if (d.classList?.contains('row')) remember(rowOpen, d.dataset.rid);
    else if (d.classList?.contains('disk-group')) remember(S.disk.open, d.dataset.key);
    else if (d.hasAttribute?.('data-finished')) S.finishedOpen = d.open;
    else if (d.dataset?.remember) remember(rowOpen, d.dataset.remember);
    else if (d.tagName === 'DETAILS') { touched.add(d); const p = d.open && d.matches('.job-thought') && d.querySelector('pre'); if (p && !touched.has(p)) p.scrollTop = p.scrollHeight; }
    // After the open state is remembered: a lazy body whose builder is gone renders the view again, which must keep it open.
    if (d.open) { fillLazy(d); showToolImages(d); }
  }, true);
  document.addEventListener('scroll', e => {
    if (e.target instanceof Element) touched.add(e.target);
    if (e.target.id === 'scroller') {
      const sc = e.target;
      // Moved up by a finger, its momentum or a wheel (not by a render trimming or growing the thread): the user's.
      if (sc.scrollTop < lastTop - 1 && (thumbDown || Date.now() - gestureAt < 1000)) userUpAt = Date.now();
      lastTop = sc.scrollTop;
      scrollStuck = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48; markPromptRail(); syncReading();
    }
    else if (e.target.classList?.contains('composer-wrap')) { const w = e.target; w._scrolled = w.scrollHeight - w.scrollTop - w.clientHeight > 4; }
    else if (e.target.id === 'input' && ghost) renderGhost();
  }, true);
  // userScrolling's inputs: a finger on the chat, and when a finger, a flick or a wheel last moved it.
  const onScroller = e => !!e.target?.closest?.('#scroller');
  document.addEventListener('touchstart', e => { if (onScroller(e)) { thumbDown = true; gestureAt = Date.now(); } }, { passive: true, capture: true });
  const lift = () => { if (thumbDown) { thumbDown = false; gestureAt = Date.now(); } };
  document.addEventListener('touchend', lift, { passive: true, capture: true });
  document.addEventListener('touchcancel', lift, { passive: true, capture: true });
  document.addEventListener('wheel', e => { if (onScroller(e)) { gestureAt = Date.now(); if (e.deltaY < 0) userUpAt = gestureAt; } }, { passive: true, capture: true });
  // Moving the caret off the end hides the suggestion; returning brings it back.
  document.addEventListener('selectionchange', () => { if (ghost) renderGhost(); });
  document.addEventListener('input', e => {
    if (e.target.id === 'claudeRaw') { S.claudeRaw = e.target.value; return; }
    const t = e.target;
    if (t.id === 'input') {
      // A hand edit makes a restored draft's Redo, and an unapplied offer, stale; Undo of the result itself still applies.
      const u = S.enhanceUndo.get(S.view);
      if (u && u.mode !== 'undo') S.enhanceUndo.delete(S.view);
      drafts.set(S.view, t.value); S.slash = null; renderSlash(); composerSoon(t); predictWord(t);
    }
    else if (t.id === 'search') { S.search = t.value; renderList(); }
    else if (t.id === 'toolQ') { S.tools.q = t.value; if (S.tools.catalog) renderToolNav(); }
    else if (t.id === 'setSearch') { S.set.q = t.value; renderSettings(); }
    else if (t.id === 'setChanged') { S.set.changed = t.checked; renderSettings(); }
    else if (t.id === 'spendQ') { S.spend.q = t.value; const tb = $('#spendModels'); if (tb) tb.innerHTML = spendModelRows(); }
    else if (t.id === 'pickerQ') { S.picker.q = t.value; S.picker.hi = 0; S.picker.tapped = -1; renderPicker(); }
    else if (t.id === 'homePrompt') {
      const u = S.enhanceUndo.get(S.view);
      if (u && u.mode !== 'undo') S.enhanceUndo.delete(S.view);
      S.home.prompt = t.value; autosize(t); S.slash = null; renderSlash(); const he = $('#homeEnhance'); if (he) setIfChanged(he, enhanceButton(S.view, t.value));
    }
    else if (t.id === 'swInput') { $('#modal')._switcher.hi = 0; renderSwitcher(); }
    else if (t.id === 'isolate') {
      S.home.isolate = t.checked === true;
      const l = S.home.listing, cc = homeEngine() === 'claude', mode = isoMode(l), lb = t.closest('label'), hint = $('#isoHint'), tag = $('#isoTag');
      if (l) rememberWsIsolate(l.path, S.home.isolate);
      if (lb) lb.title = isolateHint(cc, t.checked, mode);
      if (tag) tag.innerHTML = t.checked ? `<span class="tag" title="${esc(isolateHint(cc, true, mode))}">${mode === 'copy' ? 'folder copy' : 'worktree'}</span>` : '';
      if (t.checked) loadEstimate(l);
      if (hint && l) { hint.hidden = !t.checked; hint.innerHTML = t.checked ? isoHintHtml(l, cc) : ''; }
    }
    else if (t.id === 'homeAdvisor') S.home.advisor = t.checked;
    else if (t.id === 'homeAutoApprove') S.home.autoApprove = t.checked;
    else if (t.id === 'pathInput') S.home.path = t.value;
    else if (t.id === 'mkdirName') S.home.mkdirName = t.value;
    else if (t.id === 'folderFilter') { S.home.filter = t.value; renderFolderList(); }
    // A single-choice question takes one answer: typing Other clears the picked option.
    else if (t.matches('.ask-other[data-single]') && t.value) t.closest('fieldset').querySelectorAll('input[type=radio]').forEach(x => { x.checked = false; });
  });
  document.addEventListener('change', e => {
    if (e.target.dataset?.claudepref) { saveClaudePref(e.target.dataset.claudepref, e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim()); return; }
    if (e.target.dataset?.agypref) { saveAgyPref(e.target.dataset.agypref, e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim()); return; }
    if (e.target.dataset?.codexpref) { saveCodexPref(e.target.dataset.codexpref, e.target.value.trim()); return; }
    // config.toml: the empty choice ("Codex default") removes the key; booleans go as booleans.
    if (e.target.dataset?.codexcfg) { const v = e.target.value.trim(); saveCodexConfig(e.target.dataset.codexcfg, v === '' ? null : e.target.dataset.kind === 'bool' ? v === 'true' : v); return; }
    // Dynamic workflows: like /config, turning it on or off also clears the older disableWorkflows, which would win.
    if (e.target.dataset?.claudeset) { const k = e.target.dataset.claudeset; saveClaudeSetting({ set: { [k]: claudeSettingValue(e.target), ...(k === 'enableWorkflows' ? { disableWorkflows: null } : {}) } }); return; }
    if (e.target.dataset?.pluginPin != null) { const k = e.target.dataset.pluginPin; if (e.target.checked) S.hiddenPlugins.delete(k); else S.hiddenPlugins.add(k); try { localStorage.setItem('omp-hidden-plugins', JSON.stringify([...S.hiddenPlugins])); } catch {} update(); return; }
    if (e.target.matches?.('[data-permselect]')) { const sel = e.target; sessionAction({ type: 'permission_mode', mode: sel.value }).then(ok => { if (!ok) sel.value = sel.dataset.mode; }); return; }
    if (e.target.matches?.('[data-advset]')) { advisorAction(e.target.checked ? 'on' : 'off'); return; }
    if (e.target.matches?.('[data-advhidden]')) { S.advHidden = e.target.checked; try { localStorage.setItem('omp-adv-hidden', S.advHidden ? '1' : '0'); } catch {} e.target.closest('.adv-menu')?.querySelectorAll('[data-advreviews],[data-advimportant]').forEach(x => { x.disabled = S.advHidden; }); S.lastSig = ''; update(); return; }
    if (e.target.matches?.('[data-advreviews]')) { S.advReviews = e.target.checked; try { localStorage.setItem('omp-adv-reviews', S.advReviews ? '1' : '0'); } catch {} S.lastSig = ''; update(); return; }
    if (e.target.matches?.('[data-advimportant]')) { S.advImportant = e.target.checked; try { localStorage.setItem('omp-adv-important', S.advImportant ? '1' : '0'); } catch {} S.lastSig = ''; update(); return; }
    if (e.target.id === 'imageInput') { const files = [...(e.target.files || [])]; e.target.value = ''; files.forEach(attachFile); }
    else if (e.target.matches?.('.ask-q input[type=radio]')) { const other = e.target.closest('fieldset').querySelector('.ask-other'); if (other) other.value = ''; }
    else if (e.target.dataset?.pluginToggle) savePlugin(e.target.checked ? 'enable' : 'disable', e.target.dataset.pluginToggle);
    else if (e.target.dataset?.mcpToggle) saveMcp(e.target.dataset.mcpToggle, e.target.checked);
    else if (e.target.dataset?.set) settingInput(e.target);
    else if (e.target.matches?.('[data-enhthinking]')) saveEnhanceThinking(e.target.value);
    else if (e.target.matches?.('[data-enhmode]')) saveEnhanceMode(e.target.value);
    else if (e.target.matches?.('[data-enhtests]')) saveEnhanceCheck('tests', e.target.checked);
    else if (e.target.matches?.('[data-enhsmoke]')) saveEnhanceCheck('smoke', e.target.checked);
    else if (e.target.matches?.('[data-enhreview]')) saveEnhanceCheck('videoReview', e.target.checked);
    else if (e.target.matches?.('[data-editor]')) saveEditor(e.target.value);
    else if (e.target.matches?.('[data-viewed]')) { const sec = e.target.closest('[data-cpath]'); if (sec) setViewed(current().parent, sec.dataset.cpath, e.target.dataset.viewed, e.target.checked); }
    else if (e.target.matches?.('[data-wtbase]')) { const id = current().parent.slice(2), w = S.wt.get(id) || {}; w.base = e.target.value === 'head' ? 'head' : 'start'; w.data = null; w.error = ''; S.wt.set(id, w); S.lastSig = ''; loadWorktree(id, true); }
    else if (e.target.dataset?.hotkey) {
      const v = e.target.value.split(',').map(s => s.trim()).filter(Boolean), bad = v.filter(s => !normCombo(s)), taken = v.filter(s => RESERVED_KEYS.has(normCombo(s)));
      if (bad.length) toast(`Not a usable hotkey: ${bad.join(', ')}. Use Ctrl, Alt or Meta plus a letter, digit or key name (Enter, Space, Tab, Up, Down, Esc, F1…), e.g. Alt+Q`, 'err');
      else if (taken.length) toast(`Already used by the dashboard: ${taken.join(', ')}`, 'err');
      else saveHotkey(e.target.dataset.hotkey, v.join(', '));
    }
  });
  document.addEventListener('paste', e => {
    if (e.target.id !== 'input' && e.target.id !== 'homePrompt') return;
    // Copied files (Explorer, Finder) attach even when the clipboard also holds their names as text; ones the composer
    // cannot send as images, PDFs or videos are uploaded and named by their stored path (attachFile).
    const copied = [...(e.clipboardData?.files || [])];
    if (copied.some(f => !f.type.startsWith('image/'))) { e.preventDefault(); copied.forEach(attachFile); return; }
    // Office apps put a picture of the selection next to the text: paste the text.
    if (e.clipboardData?.getData('text/plain')) return;
    const files = [...(e.clipboardData?.items || [])].filter(item => item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); files.forEach(attachFile); }
  });
  // Project headers reorder by drag. Their own data type keeps them apart from file drops (hasFiles) and other drags.
  // S.groupDrag: dragged group key while dragging (sidebar renders are held), '' once dropped, null when idle.
  const GROUP_DRAG = 'application/x-omp-group';
  const isGroupDrag = e => !!S.groupDrag && [...(e.dataTransfer?.types || [])].includes(GROUP_DRAG);
  const clearDropMark = () => document.querySelectorAll('#list .drop-before, #list.drop-end').forEach(n => n.classList.remove('drop-before', 'drop-end'));
  // The header a drop lands in front of: the hovered header in its upper half, else the next header; null is the end.
  function groupDropTarget(e) {
    let n = e.target.closest?.('#list > *');
    if (n?.classList.contains('group-head')) { const r = n.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) return n; }
    for (n = n?.nextElementSibling; n && !n.classList.contains('group-head'); n = n.nextElementSibling);
    return n || null;
  }
  document.addEventListener('dragstart', e => {
    const head = e.target.closest?.('#list .group-head[draggable="true"]');
    if (!head || !e.dataTransfer) return;
    S.groupDrag = head.querySelector('[data-group]').dataset.group;
    e.dataTransfer.setData(GROUP_DRAG, S.groupDrag);
    e.dataTransfer.effectAllowed = 'move';
    head.classList.add('dragging');
  });
  document.addEventListener('dragover', e => {
    if (!isGroupDrag(e) || !e.target.closest?.('#list')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const head = groupDropTarget(e);
    clearDropMark();
    (head || $('#list')).classList.add(head ? 'drop-before' : 'drop-end');
  });
  document.addEventListener('drop', e => {
    if (!isGroupDrag(e)) return;
    e.preventDefault();
    const key = S.groupDrag, inList = e.target.closest?.('#list'), head = inList && groupDropTarget(e);
    clearDropMark(); document.querySelector('#list .dragging')?.classList.remove('dragging'); // the header element survives the re-render
    S.groupDrag = '';
    if (inList) moveGroup(key, head ? head.querySelector('[data-group]').dataset.group : null);
  });
  document.addEventListener('dragend', () => {
    if (S.groupDrag == null) return;
    clearDropMark(); document.querySelector('#list .dragging')?.classList.remove('dragging');
    S.groupDrag = null; S.groupDragEnd = Date.now();
    renderList(); // applies polls held back during the drag
  });
  // Dropped images and PDFs attach to the composer; no file drop may navigate away from the dashboard. While files are
  // dragged over the window, composers show where to drop them.
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const dropReady = on => document.querySelectorAll('.composer').forEach(n => n.classList.toggle('drop-ready', on));
  document.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); dropReady(true); } });
  document.addEventListener('dragleave', e => { if (hasFiles(e) && !e.relatedTarget) dropReady(false); });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dropReady(false);
    if (e.target.closest?.('.composer')) [...e.dataTransfer.files].forEach(attachFile);
  });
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
  document.addEventListener('submit', e => {
    e.preventDefault();
    const f0 = e.target;
    if (f0.hasAttribute('data-noteform')) { saveNote(f0); return; }
    // Settings › Codex CLI › MCP servers: a URL adds a streamable HTTP server, anything else a stdio command.
    if (f0.id === 'codexMcpAdd') { const name = f0.elements.name.value.trim(), target = f0.elements.target.value.trim(); if (!name || !target) return; codexMcpChange(/^https?:\/\//i.test(target) ? { action: 'add', name, url: target } : { action: 'add', name, command: target }); return; }
    if (f0.hasAttribute('data-btwform')) { const q = f0.elements.q.value.trim(), c = current(); if (q && c.kind === 'session') askBtw(c.id, q, btwState(c.id).topic || undefined).then(ok => { const i = $('#btwForm input'); if (i) { i.value = ok ? '' : q; if (!ok) i.focus(); } }); return; }
    if (f0.hasAttribute('data-substeer-form')) {
      const message = f0.elements.message.value.trim(), btn = f0.querySelector('[type=submit]');
      if (!message) return;
      btn.disabled = true;
      sessionApi({ type: 'subagent_steer', id: f0.dataset.substeerForm, message }).then(() => { closeModal(); toast('Sent to the subagent'); loadBg(bgFile(), true); }, err => { btn.disabled = false; toast(err.message, 'err'); });
      return;
    }
    if (e.target.hasAttribute('data-compact') || e.target.hasAttribute('data-handoff')) {
      const f = e.target, instructions = f.elements.instructions.value.trim(), compact = f.hasAttribute('data-compact');
      const lock = on => f.querySelectorAll('button,textarea').forEach(x => { x.disabled = on; });
      lock(true);
      // Keep the dialog and the typed instructions until OMP accepts the request.
      sessionAction(compact ? { type: 'compact', ...(instructions ? { instructions } : {}) } : { type: 'handoff', instructions }).then(ok => { if (!ok) return lock(false); if ($('#modal')?.contains(f)) closeModal(); if (compact) toast('Compacting context…'); });
      return;
    }
    if (e.target.dataset.launch) { saveLaunch(e.target); return; }
    if (e.target.hasAttribute('data-toolform')) { runTool(e.target); return; }
    if (e.target.hasAttribute('data-uiform')) { answerQuestion(e.target.dataset.uiform, { value: e.target.elements.answer.value }, e.target); return; }
    if (e.target.hasAttribute('data-uitext')) { const field = e.target.elements.text; panelInput(e.target.dataset.uitext, ...field.value); field.value = ''; return; }
    if (e.target.hasAttribute('data-askform')) {
      const answers = [...e.target.querySelectorAll('fieldset[data-qid]')].map(fs => ({ id: fs.dataset.qid, selectedOptions: [...fs.querySelectorAll('.ask-opt input:checked:not(:disabled)')].map(x => x.value), customInput: fs.querySelector('.ask-text')?.value ?? (fs.querySelector('.ask-other')?.value.trim() || undefined) }));
      answerQuestion(e.target.dataset.askform, { answers }, e.target);
      return;
    }
    if (e.target.hasAttribute('data-treelabel')) { treeLabel(e.target); return; }
    if (e.target.dataset.mmadd) { const name = e.target.querySelector('input').value.trim(); if (!/^[\w.-]{1,60}$/.test(name)) return toast('Use letters, numbers, dots, dashes or underscores', 'err'); pickMapModel(e.target.dataset.mmadd, name); return; }
    if (e.target.hasAttribute('data-plugininstall')) { const v = e.target.querySelector('input').value.trim(); if (v) savePlugin('install', v); return; }
    if (e.target.id === 'mkdirForm') { createFolder(); return; }
    if (e.target.id === 'pathForm') goFolder($('#pathInput').value.trim().replace(/^"|"$/g, ''));
    if (e.target.id === 'connectForm') {
      const t = $('#tokenInput').value.trim();
      if (!t) return;
      // Probe without adopting the token: a wrong one keeps the form (and the pasted text) with its own message.
      api('/state?session=', undefined, { token: t }).then(() => { setToken(t); refreshNative(); toast('Connected'); }).catch(err => toast(err.message, 'err'));
    }
  });
  // A resting pointer gets synthetic mouseovers when the list scrolls under it; only real pointer movement takes the highlight back.
  document.addEventListener('mousemove', e => { if (S.picker && (e.movementX || e.movementY)) S.picker.kbd = false; });
  document.addEventListener('mouseover', e => {
    const row = e.target.closest?.('#picker [data-pi]');
    // Touch browsers send a synthetic mouseover with each tap; there the tap itself moves the selection.
    if (!row || !S.picker || S.picker.kbd || S.picker.touch || +row.dataset.pi === S.picker.hi) return;
    pickerHi(+row.dataset.pi);
  });
  document.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return; // IME composition: Enter confirms a character, not the message
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'p')) { e.preventDefault(); if (!S.picker && !$('#modal') && current().kind === 'session') togglePlan(current().id); return; }
    // Keep keyboard focus inside whichever dialog is on top.
    const dialog = $('#lightbox') || (S.picker ? $('#picker .picker') : $('#modal'));
    if (dialog && e.key === 'Tab') {
      const nodes = [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex="0"]')].filter(n => n.offsetParent !== null);
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (!dialog.contains(document.activeElement)) { e.preventDefault(); first?.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
    // Shift+Tab in a Claude Code session's composer cycles its permission mode, as in Claude Code's terminal.
    if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.target.id === 'input' && !S.slash && current().kind === 'session' && (() => { const s = S.store?.sessions.find(x => x.id === current().id); return isClaude(s) || isAgy(s) || isCodex(s); })()) { e.preventDefault(); cyclePermission(); return; }
    // Arrow keys move between the engine radios on New session.
    if (e.target.dataset?.enginePick && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); const opts = [...document.querySelectorAll('[data-engine-pick]:not(:disabled)')].map(b => b.dataset.enginePick); const i = opts.indexOf(e.target.dataset.enginePick); if (opts.length > 1 && i >= 0) { const next = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? opts[(i - 1 + opts.length) % opts.length] : opts[(i + 1) % opts.length]; pickEngine(next); } return; }
    // Ctrl+Shift+E enhances the composer draft (again cancels a running enhance).
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && keyIs(e, 'e') && (e.target.id === 'input' || e.target.id === 'homePrompt')) { e.preventDefault(); enhanceCurrent(); return; }
    // Ctrl+P cycles model roles from the composer (and closes the picker); elsewhere it stays the browser's Print.
    if ((e.ctrlKey || e.metaKey) && keyIs(e, 'p') && (S.picker || e.target.id === 'input' || e.target.id === 'homePrompt')) { e.preventDefault(); if (S.picker) { closePicker(); return; } cycleRole(e.shiftKey ? -1 : 1); return; }
    // Ctrl/⌘+K opens the quick switcher; again closes it.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && keyIs(e, 'k')) { e.preventDefault(); if ($('#modal')?._switcher) closeModal(); else if (!overlayOpen()) openSwitcher(); return; }
    if (e.key === 'Escape' && $('#modal') && !S.picker) { e.stopPropagation(); closeModal(); return; }
    if (e.target.id === 'swInput') {
      const sw = $('#modal')._switcher;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sw.hi = Math.max(0, Math.min(sw.rows.length - 1, sw.hi + (e.key === 'ArrowDown' ? 1 : -1))); renderSwitcher(); return; }
      if (e.key === 'Enter') { e.preventDefault(); pickSwitcher(sw.hi); return; }
    }
    if (e.key === 'Escape' && ($('#thinkMenu') || $('#advMenu'))) { closeThinkMenu(); return; }
    if (e.key === 'Escape' && $('#usagePanel')) { const b = $('#usagePanel')._btn; closeUsage(); if (b?.isConnected) b.focus(); return; }
    const t = e.target;
    if (S.picker) {
      if (e.key === 'Escape') { e.preventDefault(); closePicker(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); S.picker.kbd = true; pickerHi(Math.max(0, Math.min(S.picker.flat.length - 1, S.picker.hi + (e.key === 'ArrowDown' ? 1 : -1))))?.scrollIntoView({ block: 'nearest' }); return; }
      // Enter in the search box picks the highlighted row; focused buttons (rows, providers, levels, ★) activate natively.
      if (e.key === 'Enter' && t.id === 'pickerQ') { e.preventDefault(); pickModel(S.picker.hi); return; }
      return;
    }
    // The browser reserves Ctrl+L. The call bar takes OMP's other keys without stealing draft text or Copy.
    const toggle = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'l');
    if (toggle && !overlayOpen() && homeVoice()) { e.preventDefault(); if (!e.repeat) voiceAction('start'); return; }
    if (!overlayOpen() && current().kind === 'session') {
      const bar = t.closest?.('.live-call');
      if (toggle || bar || (e.key === 'Escape' && t.id === 'input' && !t.value)) {
        const s = voiceSession(), call = s?._live;
        const plainKey = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        const action = toggle && s ? (call ? 'stop' : 'start') : !call ? null
          : e.key === 'Escape' || (bar && e.ctrlKey && keyIs(e, 'c') && !window.getSelection()?.toString()) ? 'stop'
          : plainKey && bar && keyIs(e, 'i') ? 'mic' : plainKey && bar && keyIs(e, 'o') ? 'speaker'
          : plainKey && t === bar && e.key === ' ' ? (call.muted ? 'unmute' : 'mute') : null;
        if (action) { e.preventDefault(); if (!e.repeat) voiceAction(action); return; }
      }
    }
    // Software Return inserts a newline, even after a slash command. Send is a separate tap.
    if (t.id === 'input' && e.key === 'Enter' && phone() && coarseMq?.matches && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    if ((t.id === 'input' || t.id === 'homePrompt') && S.slash) {
      const n = S.slash.items.length, hi = S.slash.items[S.slash.hi];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); S.slash.hi = (S.slash.hi + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; renderSlash(); $('#slash .hi')?.scrollIntoView({ block: 'nearest' }); return; }
      // Enter completes a partial name; on a full name (or a command with no subcommand typed) it falls through and sends.
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !S.slash.bare && t.value !== '/' + hi.name)) { e.preventDefault(); pickSlash(hi.name); return; }
      if (e.key === 'Escape') { e.preventDefault(); S.slash = null; $('#slash').hidden = true; t.removeAttribute('aria-activedescendant'); return; }
    }
    if (t.matches('[data-steerinput]')) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const b = $('#thread [data-steersave]'); if (b && !b.disabled) saveSteer(b); return; }
      if (e.key === 'Escape') { e.preventDefault(); S.editSteer = null; S.lastSig = ''; update(); return; }
    }
    // On a Mac, Option+↑/↓ moves the caret inside text fields: leave it alone there.
    const macField = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') && /INPUT|TEXTAREA/.test(t.tagName);
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !macField && !$('#modal') && stepPrompt(e.key === 'ArrowUp' ? -1 : 1)) { e.preventDefault(); return; }
    // Alt+J / Alt+K: next / previous session that needs you, in any workspace.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (keyIs(e, 'j') || keyIs(e, 'k')) && !macField && !overlayOpen()) { e.preventDefault(); stepAttention(keyIs(e, 'j') ? 1 : -1); return; }
    if (t.id === 'input') {
      // Tab takes the ghost-text completion; without one it moves focus as usual.
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && acceptGhost(t)) { e.preventDefault(); return; }
      if (e.key === 'Escape' && dismissGhost(t)) { e.preventDefault(); return; }
      const s = current().kind === 'session' && S.store?.sessions.find(x => x.id === current().id);
      const live = s && (s.status === 'running' || s.status === 'queued'), act = live && hotkeyAction(e);
      if (act) { e.preventDefault(); send(act); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(live ? 'steer' : undefined); return; }
    }
    if (t.id === 'homePrompt' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); startSession(); return; }
    if (t.id === 'mkdirName' && e.key === 'Escape') { e.preventDefault(); setMkdir(false); return; }
    if (t.id === 'folderFilter' && e.key === 'Enter') { e.preventDefault(); const first = $('.folder-list [data-go]'); if (first) goFolder(first.dataset.go); return; }
    if (t.id === 'search' && e.key === 'Enter') { const first = $('#list [data-key]'); if (first) openItem(first.dataset.key); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'n')) { e.preventDefault(); if (!overlayOpen()) newSession(); return; }
    if (e.key === 'Escape') {
      const menu = t.closest?.('.menu.open');
      closeMenus(); menu?.querySelector('[data-act="menu"]')?.focus();
      if ($('#app').classList.contains('nav-open')) setNav(false, true);
      if (t.id === 'search') { t.value = ''; S.search = ''; renderList(); t.blur(); }
      else if (innerWidth <= 1100 && S.sideOpen && $('#tasks') && !$('#tasks').hidden) { S.sideOpen = false; $('#topbar')._html = ''; update(); }
      return;
    }
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !overlayOpen()) { e.preventDefault(); $('#search').focus(); return; }
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable && !overlayOpen()) { e.preventDefault(); openHelp(); }
  });
  $('#newBtn').addEventListener('click', () => newSession());
  // Touch swipe on a session row: right pins (or unpins), left archives (or restores); a long left swipe on a panel
  // session removes it from the panel. Each has Undo in its toast. Vertical moves stay the list's scroll (pan-y), and
  // the row slides over a label without changing the list's layout.
  let swipe = null;
  const SWIPE_ARM = 72;
  const swipeReset = () => { if (!swipe) return; const { row } = swipe; row.classList.remove('swiping', 'left', 'armed', 'danger'); row.style.removeProperty('--sx'); row.removeAttribute('data-swipe'); swipe = null; };
  $('#list')?.addEventListener?.('pointerdown', e => {
    if (e.pointerType !== 'touch' || S.groupDrag) return;
    const row = e.target.closest?.('.item-row'), item = row?.querySelector('.item[data-key]');
    if (!item || !e.target.closest('.item')) return;
    swipe = { row, key: item.dataset.key, x: e.clientX, y: e.clientY, dx: 0, on: false, w: row.offsetWidth || 300, action: '' };
  }, { passive: true });
  $('#list')?.addEventListener?.('pointermove', e => {
    if (!swipe || e.pointerType !== 'touch') return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // a scroll
      if (Math.abs(dx) < 12) return;
      swipe.on = true; swipe.row.classList.add('swiping');
      swipe.it = items().find(x => x.key === swipe.key);
    }
    const it = swipe.it, live = it && (it.status === 'running' || it.status === 'queued');
    const max = swipe.w * 0.85, x = Math.max(-max, Math.min(max * 0.6, dx));
    const far = x < 0 && -x > swipe.w * 0.6 && swipe.key.startsWith('s:') && !live;
    swipe.dx = x;
    swipe.action = x > 0 ? 'pin' : far ? 'hide' : live ? '' : 'archive';
    swipe.row.style.setProperty('--sx', Math.round(x) + 'px');
    swipe.row.dataset.swipe = x > 0 ? (it?.pinned ? 'Unpin' : 'Pin') : far ? 'Remove from panel' : live ? 'Running' : it?.archived ? 'Restore' : 'Archive';
    swipe.row.classList.toggle('left', x < 0);
    swipe.row.classList.toggle('armed', Math.abs(x) >= SWIPE_ARM && !!swipe.action);
    swipe.row.classList.toggle('danger', far);
  }, { passive: true });
  const swipeDone = e => {
    if (!swipe) return;
    const { on, dx, key, action, it } = swipe;
    swipeReset();
    if (!on) return;
    swipeEnd = Date.now();
    if (e.type === 'pointercancel' || Math.abs(dx) < SWIPE_ARM || !action || !it) return;
    try { globalThis.navigator?.vibrate?.(8); } catch {}
    if (action === 'pin') setPinned(key, !it.pinned);
    else if (action === 'archive') setArchived(key, !it.archived);
    else hideLater(key);
  };
  $('#list')?.addEventListener?.('pointerup', swipeDone);
  $('#list')?.addEventListener?.('pointercancel', swipeDone);
  setDensity(density(), false);
  document.querySelectorAll('[data-groupby]').forEach(b => b.addEventListener('click', () => setGroupBy(b.dataset.groupby)));
  $('#sortRecent')?.addEventListener('click', sortGroupsByRecent);
  $('#scrim').addEventListener('click', () => setNav(false, true));
  $('#disconnect').addEventListener('click', () => setToken(''));
  window.addEventListener('hashchange', () => {
    // Overlays act on the view they were opened from: close them all when the view changes (a submitting plan review refuses).
    const c = current();
    if (c.kind + ':' + (c.id || c.file || c.parent || '') !== S.view) { closePicker(); closeThinkMenu(); closeUsage(); closeCtx(); closeLightbox(); closeMenus(); closeModal(); }
    const t = new URLSearchParams(location.hash.slice(1)).get('token');
    if (t) { history.replaceState(null, '', location.pathname); setToken(t); refreshNative(); return; }
    route();
  });

  // Desktop app only: the shell lays its in-app browser over this page below this bar and calls ompBrowser() with what it
  // shows ({open, url, title}). The buttons navigate to /__desktop/browser/<action>, which the shell acts on and cancels
  // (nav_guard in src-tauri/src/main.rs), so this page stays as it is. Browsers and phones never get the call or the bar.
  window.ompBrowser = state => {
    let bar = $('#browserBar');
    if (!state?.open) { bar?.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'browserBar'; bar.className = 'browser-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'In-app browser');
      const btn = (act, label, text) => `<button type="button" class="btn sm ghost" data-browser="${act}" aria-label="${label}" title="${label}">${text}</button>`;
      bar.innerHTML = `${btn('back', 'Back', '←')}${btn('forward', 'Forward', '→')}${btn('reload', 'Reload', '⟳')}<span class="browser-page"><span class="browser-title"></span><span class="browser-url"></span></span>${btn('external', 'Open in your default browser', 'Open in browser')}${btn('close', 'Close and go back to the dashboard', '✕ Close')}`;
      bar.addEventListener('click', e => { const act = e.target.closest('[data-browser]')?.dataset.browser; if (act) location.assign(`/__desktop/browser/${act}`); });
      document.body.appendChild(bar);
    }
    let host = '';
    try { host = new URL(state.url).host; } catch {}
    $('.browser-title', bar).textContent = state.title || host || 'Loading…';
    const url = $('.browser-url', bar);
    url.textContent = url.title = state.url || '';
  };

  try { if (sessionStorage.getItem(RESTARTED) === '1') { sessionStorage.removeItem(RESTARTED); toast('The companion restarted. Paused sessions continue when you send a message.'); } } catch {}
  // The reload after an app update (appUpdate): its JSON says the version when it changed, so a failed update does not
  // claim success. Anything else (an older page's storage) is ignored.
  try {
    const raw = sessionStorage.getItem(UPDATED);
    if (raw !== null) {
      sessionStorage.removeItem(UPDATED);
      const done = JSON.parse(raw);
      toast(done?.version ? `OMP Control Room updated to ${done.version}.` : 'OMP Control Room restarted.');
    }
  } catch {}
  route();
  loop();
})();
