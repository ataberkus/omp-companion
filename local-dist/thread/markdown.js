import { esc, memo } from '../core/format.js';

export function createMarkdown({ onMathReady }) {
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
        mathCache.clear(); mdCache.clear(); mdNew.length = 0; onMathReady();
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

  return { highlight, mathInline, md };
}
