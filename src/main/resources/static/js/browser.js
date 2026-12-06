/*
 * The built-in browser: opens an edit's article (and any link in it) inside Wiktrix.
 *
 * Wikipedia won't be framed (X-Frame-Options: DENY), so pages are fetched and drawn into our own
 * DOM instead:
 *   - Wikipedia articles come straight from the wiki's parse API (it allows any origin).
 *   - Other sites come through our server (/page) and Mozilla Readability pulls the article out.
 * Everything passes an allowlist sanitizer first. Back and forward are our own history.
 */
(() => {
  'use strict';

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const VERSION = new URL(document.currentScript.src).search;   // ?v=<commit>, passed on to what we load later
  const CACHE_SIZE = 30;

  const dialog = document.getElementById('browser');
  const pageEl = dialog.querySelector('.wb-page');
  const articleEl = dialog.querySelector('.wb-article');
  const urlEl = dialog.querySelector('.wb-url');
  const backBtn = dialog.querySelector('.wb-back');
  const forwardBtn = dialog.querySelector('.wb-forward');
  const closeBtn = dialog.querySelector('.wb-close');

  let entries = [];          // [{ url, scroll }]
  let index = -1;
  let inFlight = null;       // AbortController of the page being fetched
  let ignoreNextPop = false;
  const cache = new Map();   // url without hash -> page, oldest first
  const closeHandlers = [];
  const leaveHandlers = [];

  // ---------------------------------------------------------------- addresses

  function parseUrl(text, base) {
    try { return new URL(text, base); }
    catch (ignored) { return null; }
  }

  function decode(text) {
    try { return decodeURIComponent(text); }
    catch (ignored) { return text; }
  }

  /** {host, title} when this is a Wikipedia article, else null. Mobile hosts map to desktop. */
  function wikiArticle(u) {
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
    const m = /^([a-z0-9-]+)(?:\.m)?\.wikipedia\.org$/i.exec(u.hostname);
    if (!m) return null;
    let title = '';
    if (u.pathname.startsWith('/wiki/')) title = decode(u.pathname.slice(6));
    else if (u.pathname === '/w/index.php' && u.searchParams.get('title')
        && !['action', 'oldid', 'diff', 'curid', 'redlink', 'printable'].some((p) => u.searchParams.has(p))) {
      title = u.searchParams.get('title');
    }
    title = title.replace(/_/g, ' ').trim();
    return title ? { host: `${m[1].toLowerCase()}.wikipedia.org`, title } : null;
  }

  function wikiUrl(host, title, hash = '') {
    const path = encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':');
    return `https://${host}/wiki/${path}${hash}`;
  }

  function withoutHash(url) {
    const i = url.indexOf('#');
    return i < 0 ? url : url.slice(0, i);
  }

  /** The address bar shows what a person would type, not percent-escapes. */
  function shownUrl(url) {
    try { return decodeURI(url); }
    catch (ignored) { return url; }
  }

  // ---------------------------------------------------------------- fetching

  class PageError extends Error {
    constructor(title, detail) {
      super(detail);
      this.title = title;
    }
  }

  const FAILURES = {
    'missingtitle': ['THIS PAGE DOESN\'T EXIST', 'Nobody has written it yet, or it was deleted.'],
    'pagecannotexist': ['THIS PAGE ONLY LIVES ON WIKIPEDIA', 'Special pages can\'t be shown in Wiktrix.'],
    'invalidtitle': ['THIS PAGE ONLY LIVES ON WIKIPEDIA', 'Special pages can\'t be shown in Wiktrix.'],
    'bad-url': ['THAT ISN\'T AN ADDRESS', 'Only http and https pages can be opened.'],
    'blocked': ['THAT ADDRESS IS OFF LIMITS', 'Wiktrix only opens pages on the public internet.'],
    'not-html': ['THAT\'S NOT A WEB PAGE', 'It\'s a file, which Wiktrix can\'t show.'],
    'too-large': ['THAT PAGE IS TOO BIG', 'It\'s more than Wiktrix will carry.'],
    'busy': ['TOO MANY OPERATORS', 'Wiktrix is busy fetching pages for others. Try again in a moment.'],
  };

  function failure(code, fallback) {
    const [title, detail] = FAILURES[code] || ['SIGNAL LOST', fallback || 'The site didn\'t answer.'];
    return new PageError(title, detail);
  }

  /** An article from the wiki's parse API: the latest, or one revision of it when {@code rev} is given. */
  async function fetchWiki({ host, title }, hash, signal, rev) {
    const params = new URLSearchParams({
      action: 'parse', format: 'json', formatversion: '2', prop: 'text|displaytitle',
      redirects: '1', disableeditsection: '1', disabletoc: '1', origin: '*',
      ...(rev ? { oldid: String(rev) } : { page: title }),
    });
    let data;
    try {
      const res = await fetch(`https://${host}/w/api.php?${params}`, { signal, credentials: 'omit' });
      data = await res.json();
    }
    catch (e) {
      if (e.name === 'AbortError') throw e;
      throw failure('unreachable', 'Wikipedia didn\'t answer.');
    }
    if (data.error || !data.parse) throw failure(data.error && data.error.code);
    const parsed = data.parse;
    const redirect = parsed.redirects && parsed.redirects[0];
    const fragment = redirect && redirect.tofragment ? `#${redirect.tofragment.replace(/ /g, '_')}` : hash;
    const url = wikiUrl(host, parsed.title, fragment);
    const shownTitle = new DOMParser().parseFromString(parsed.displaytitle || parsed.title, 'text/html').body.textContent;
    return { url, base: url, title: shownTitle, site: host, byline: '', html: parsed.text };
  }

  let readability = null;

  function loadReadability() {
    if (!readability) {
      readability = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `js/vendor/Readability.js${VERSION}`;
        script.onload = () => resolve(window.Readability);
        script.onerror = () => {
          readability = null;
          reject(failure('unreachable', 'The page reader didn\'t load.'));
        };
        document.head.append(script);
      });
    }
    return readability;
  }

  async function fetchWeb(u, signal) {
    let res;
    let data;
    try {
      res = await fetch(`page?url=${encodeURIComponent(withoutHash(u.href))}`, { signal });
      data = await res.json();
    }
    catch (e) {
      if (e.name === 'AbortError') throw e;
      throw failure('unreachable');
    }
    if (!res.ok) throw failure(data.error, data.message);

    const Readability = await loadReadability();
    const doc = new DOMParser().parseFromString(data.html, 'text/html');
    const ownBase = doc.querySelector('base[href]');
    const base = (ownBase && parseUrl(ownBase.getAttribute('href'), data.url) || parseUrl(data.url)).href;
    doc.querySelectorAll('base').forEach((b) => b.remove());
    absolutize(doc, base);   // our CSP forbids <base>, so links are made absolute before Readability sees them

    let article = null;
    try { article = new Readability(doc, { charThreshold: 300 }).parse(); }
    catch (ignored) { /* falls through to the message below */ }
    if (!article || !article.content) {
      throw new PageError('NOTHING TO READ HERE', 'This page needs JavaScript, or there\'s no article on it.');
    }
    const finalUrl = parseUrl(data.url);
    return {
      url: data.url + (u.hash || ''),
      base,
      title: article.title || finalUrl.hostname,
      site: article.siteName || finalUrl.hostname,
      byline: article.byline || '',
      html: article.content,
    };
  }

  const URL_ATTRS = ['href', 'src', 'data-src', 'data-original', 'data-lazy-src'];
  const SRCSET_ATTRS = ['srcset', 'data-srcset'];

  /** Rewrites relative links and image sources against the page's own address. */
  function absolutize(doc, base) {
    for (const attr of URL_ATTRS) {
      doc.querySelectorAll(`[${attr}]`).forEach((node) => {
        const value = node.getAttribute(attr).trim();
        if (!value || value.startsWith('#') || /^data:/i.test(value)) return;
        const abs = parseUrl(value, base);
        if (abs) node.setAttribute(attr, abs.href);
      });
    }
    for (const attr of SRCSET_ATTRS) {
      doc.querySelectorAll(`[${attr}]`).forEach((node) => {
        node.setAttribute(attr, node.getAttribute(attr).split(',').map((part) => {
          const [link, ...size] = part.trim().split(/\s+/);
          const abs = link && parseUrl(link, base);
          return abs ? [abs.href, ...size].join(' ') : part;
        }).join(', '));
      });
    }
  }

  function cached(key, load) {
    if (cache.has(key)) {
      const page = cache.get(key);
      cache.delete(key);   // most recently used goes last
      cache.set(key, page);
      return Promise.resolve(page);
    }
    return load().then((page) => {
      cache.set(key, page);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      return page;
    });
  }

  function fetchPage(url, signal) {
    return cached(withoutHash(url), () => {
      const u = parseUrl(url);
      if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return Promise.reject(failure('bad-url'));
      const wiki = wikiArticle(u);
      return wiki ? fetchWiki(wiki, u.hash, signal) : fetchWeb(u, signal);
    });
  }

  /** One revision of a Wikipedia article, exactly as it was. */
  function fetchRevision(host, rev, signal) {
    return cached(`rev:${host}:${rev}`, () => fetchWiki({ host }, '', signal, rev));
  }

  // ---------------------------------------------------------------- sanitizing

  // Gone, content and all.
  const DROP = new Set(['script', 'style', 'link', 'meta', 'base', 'title', 'head', 'iframe', 'frame', 'frameset',
    'object', 'embed', 'applet', 'form', 'input', 'button', 'select', 'textarea', 'option', 'template', 'noscript',
    'audio', 'video', 'canvas', 'source', 'track', 'dialog', 'slot', 'portal', 'map', 'area', 'nav']);
  // Kept as they are (minus attributes). Anything else is unwrapped: its children stay.
  const KEEP = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'caption', 'cite', 'code', 'col',
    'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3',
    'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's',
    'samp', 'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th',
    'thead', 'time', 'tr', 'u', 'ul', 'var', 'wbr']);
  const ATTRS = new Set(['href', 'src', 'srcset', 'alt', 'title', 'id', 'class', 'colspan', 'rowspan', 'width',
    'height', 'lang', 'dir', 'datetime', 'start', 'reversed', 'scope', 'open', 'data-wb-frag']);
  // Wikipedia furniture that means nothing here.
  const NOISE = '.mw-editsection, .navbox, .navbox-styles, .vertical-navbox, .noprint, .mw-empty-elt, '
    + '.shortdescription, .portalbox, .sistersitebox, .mw-jump-link';
  // Only these classes survive, renamed so they can't collide with the app's own.
  const CLASSES = {
    'infobox': 'wb-infobox', 'sidebar': 'wb-infobox', 'hatnote': 'wb-hatnote', 'dablink': 'wb-hatnote',
    'reference': 'wb-ref', 'reflist': 'wb-refs', 'references': 'wb-refs', 'wikitable': 'wb-table',
    'quotebox': 'wb-quote', 'mwe-math-fallback-image-inline': 'wb-math',
    'mwe-math-fallback-image-display': 'wb-math wb-math-block',
  };

  function unwrap(el) {
    el.replaceWith(...el.childNodes);
  }

  function hidden(el) {
    return /display\s*:\s*none/i.test(el.getAttribute('style') || '') || el.hasAttribute('hidden');
  }

  /** Turns fetched HTML into a fragment that's safe to put in our page. */
  function sanitize(html, page) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ctx = { base: page.base, doc };
    clean(doc.body, ctx);
    const fragment = document.createDocumentFragment();
    fragment.append(...[...doc.body.childNodes].map((n) => document.adoptNode(n)));
    return fragment;
  }

  function clean(node, ctx) {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {          // comments, processing instructions
        child.remove();
        continue;
      }
      const name = child.localName;
      if (child.namespaceURI !== HTML_NS || DROP.has(name) || hidden(child) || child.matches(NOISE)) {
        child.remove();                                     // svg and math go too: images stand in for formulas
        continue;
      }
      clean(child, ctx);
      if (!KEEP.has(name)) {
        unwrap(child);
        continue;
      }
      if (name === 'a' && !keepLink(child, ctx)) {
        scrub(child);
        unwrap(child);
        continue;
      }
      if (name === 'img') {
        scrub(child);                                       // first, so the attributes keepImage adds survive
        if (!keepImage(child, ctx)) child.remove();
        continue;
      }
      scrub(child);
      if (name === 'table' && !child.classList.contains('wb-infobox') && !child.parentElement.closest('table')) {
        const scroller = ctx.doc.createElement('div');
        scroller.className = 'wb-table-scroll';
        child.replaceWith(scroller);
        scroller.append(child);
      }
    }
  }

  /** Strips every attribute we don't know, prefixes ids, keeps only mapped classes. */
  function scrub(el) {
    const ours = [...el.classList].filter((c) => c.startsWith('wb-'));
    const mapped = [...el.classList].map((c) => CLASSES[c]).filter(Boolean);
    for (const { name } of [...el.attributes]) {
      if (!ATTRS.has(name)) el.removeAttribute(name);
    }
    if (el.id) el.id = `wb-${el.id}`;
    const classes = [...new Set([...ours, ...mapped])];
    if (classes.length) el.className = classes.join(' ');
    else el.removeAttribute('class');
  }

  /** Decides where a link goes. False means it becomes plain text. */
  function keepLink(a, ctx) {
    a.removeAttribute('data-wb-frag');                      // only we get to mark in-page links
    const raw = (a.getAttribute('href') || '').trim();
    if (!raw || raw === '#') return a.hasAttribute('id');
    if (a.classList.contains('new') || a.classList.contains('mw-file-description') || a.classList.contains('image')) {
      return false;                                         // redlinks, and image links (a tap shows the colours instead)
    }
    if (raw.startsWith('#')) {
      a.setAttribute('href', `#wb-${decode(raw.slice(1))}`);
      a.dataset.wbFrag = '1';
      return true;
    }
    const target = parseUrl(raw, ctx.base);
    if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:')) return false;
    if (/[?&](action|redlink)=/.test(target.search) && /wikipedia\.org$/.test(target.hostname)) return false;

    const here = parseUrl(ctx.base);
    const wikiTarget = wikiArticle(target);
    const wikiHere = here && wikiArticle(here);
    const samePage = target.hash && (withoutHash(target.href) === withoutHash(ctx.base)
      || (wikiTarget && wikiHere && wikiTarget.host === wikiHere.host && wikiTarget.title === wikiHere.title));
    if (samePage) {
      a.setAttribute('href', `#wb-${decode(target.hash.slice(1))}`);
      a.dataset.wbFrag = '1';
      return true;
    }
    a.setAttribute('href', target.href);
    if (!wikiTarget) a.classList.add('wb-ext');
    return true;
  }

  function keepImage(img, ctx) {
    const src = (img.getAttribute('src') || '').trim();
    const u = parseUrl(src, ctx.base);
    const ok = u && (u.protocol === 'https:' || u.protocol === 'http:' || /^data:image\//i.test(src));
    if (!ok) return false;
    const w = Number(img.getAttribute('width'));
    const h = Number(img.getAttribute('height'));
    if ((w && w <= 2) || (h && h <= 2)) return false;      // tracking pixels
    img.setAttribute('src', u.href);
    const srcset = img.getAttribute('srcset');
    if (srcset) {
      const candidates = srcset.split(',').map((part) => {
        const [link, ...size] = part.trim().split(/\s+/);
        const abs = parseUrl(link, ctx.base);
        return abs && /^https?:$/.test(abs.protocol) ? [abs.href, ...size].join(' ') : null;
      }).filter(Boolean);
      if (candidates.length) img.setAttribute('srcset', candidates.join(', '));
      else img.removeAttribute('srcset');
    }
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
    return true;
  }

  // ---------------------------------------------------------------- drawing

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function render(page) {
    const head = el('header', 'wb-head');
    head.append(el('p', 'wb-site', page.site), el('h1', 'wb-title', page.title));
    if (page.byline) head.append(el('p', 'wb-byline', page.byline));
    const body = el('div', 'wb-body');
    body.append(sanitize(page.html, page));
    articleEl.replaceChildren(head, body);
  }

  function renderError(error, url) {
    const box = el('div', 'wb-error');
    box.append(el('p', 'wb-site', 'ERROR'), el('h1', 'wb-title', error.title || 'SIGNAL LOST'),
      el('p', '', error.message || 'Something went wrong.'));
    if (url) {
      const out = el('a', 'wb-ext wb-escape', 'open it in a new tab');
      out.href = url;
      out.target = '_blank';
      out.rel = 'noopener noreferrer';
      const line = el('p', 'wb-escape-line', 'Still want it? ');
      line.append(out);
      box.append(line);
    }
    articleEl.replaceChildren(box);
  }

  function renderLoading() {
    articleEl.replaceChildren(el('p', 'wb-status', 'LOADING'));
  }

  function scrollToFragment(hash) {
    if (!hash || hash.length < 2) return false;
    const target = document.getElementById(`wb-${decode(hash.slice(1))}`);
    if (!target || !articleEl.contains(target)) return false;
    const top = target.getBoundingClientRect().top - pageEl.getBoundingClientRect().top + pageEl.scrollTop;
    pageEl.scrollTop = Math.max(0, top - 12);
    return true;
  }

  // ---------------------------------------------------------------- what an edit changed
  //
  // Both revisions are rendered by the parse API and run through the sanitizer, then their visible
  // text is compared word by word. Diffing what the reader sees (not the wikitext) means a change
  // inside a template or a citation still lands where it shows. Added text is wrapped in a green
  // <mark>; removed text no longer exists, so it comes back as red struck-through <del> where it was.

  const MAX_D = 1500;        // past this many token edits, the middle counts as one replacement
  const NEAR = 200;          // changes closer than this (in characters) are one stop for the jump bar
  const GHOST_MAX = 600;     // removed text longer than this is cut short
  const DENSE = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}'
    + '\\p{sc=Myanmar}\\p{sc=Tibetan}';
  // A character of a script written without spaces, a run of spaces, a word, or one other character.
  const TOKEN = new RegExp(`[${DENSE}]|\\s+|(?:(?![${DENSE}])[\\p{L}\\p{M}\\p{N}])+|[^]`, 'gu');
  // Text straight inside these can't hold an inline element.
  const NOT_INLINE = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'ul', 'ol', 'dl']);

  /**
   * The text under root, with where each text node starts in it. Citation markers read as "[#]":
   * adding one reference renumbers every later one, and that isn't what the editor changed.
   */
  function textIndex(root) {
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    const starts = [];
    const refs = [];
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const ref = !!(node.parentElement && node.parentElement.closest('.wb-ref'));
      nodes.push(node);
      starts.push(text.length);
      refs.push(ref);
      text += ref ? node.data.replace(/[\p{L}\p{N}]+/gu, '#') : node.data;
    }
    starts.push(text.length);
    return { text, nodes, starts, refs };
  }

  /** The text a page shows, sanitized just like render() does, without putting it on screen. */
  function pageText(page) {
    const doc = new DOMParser().parseFromString(page.html, 'text/html');   // inert: loads no images
    clean(doc.body, { base: page.base, doc });
    return textIndex(doc.body).text;
  }

  function tokenize(text, intern) {
    const ids = [];
    const starts = [];
    for (const match of text.matchAll(TOKEN)) {
      const key = /^\s/.test(match[0]) ? ' ' : match[0];   // any run of spaces matches any other
      let id = intern.get(key);
      if (id === undefined) {
        id = intern.size;
        intern.set(key, id);
      }
      ids.push(id);
      starts.push(match.index);
    }
    starts.push(text.length);
    return { ids, starts };
  }

  /** Myers' O(ND) diff: 0 keep, 1 delete from a, 2 insert from b. Null when they differ by more than MAX_D. */
  function myers(a, b) {
    const n = a.length;
    const m = b.length;
    const max = Math.min(n + m, MAX_D);
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2));   // k runs -d..d, and reads k±1
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) {
          x++;
          y++;
        }
        v[off + k] = x;
        if (x >= n && y >= m) return backtrack(trace, n, m, d);
      }
    }
    return null;
  }

  function backtrack(trace, n, m, depth) {
    const ops = [];
    let x = n;
    let y = m;
    for (let d = depth; d >= 0; d--) {
      const snap = trace[d];
      const at = (k) => snap[k + d + 1];
      const k = x - y;
      const prevK = (k === -d || (k !== d && at(k - 1) < at(k + 1))) ? k + 1 : k - 1;
      const prevX = at(prevK);
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        ops.push(0);
        x--;
        y--;
      }
      if (d > 0) ops.push(x === prevX ? 2 : 1);
      x = prevX;
      y = prevY;
    }
    return ops.reverse();
  }

  /**
   * What changed between two texts, as hunks in the new text's offsets: {start, end} was added
   * (empty when nothing was), and {removed} is the old text that stood there.
   */
  function diffTexts(oldText, newText) {
    const intern = new Map();
    const a = tokenize(oldText, intern);
    const b = tokenize(newText, intern);
    const A = a.ids;
    const B = b.ids;
    let pre = 0;
    while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
    let suf = 0;
    while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
    const am = A.slice(pre, A.length - suf);
    const bm = B.slice(pre, B.length - suf);
    const script = myers(am, bm) || [...am.map(() => 1), ...bm.map(() => 2)];

    const hunks = [];
    let i = pre;
    let j = pre;
    let hunk = null;
    for (const op of script) {
      if (op === 0) {
        hunk = null;
        i++;
        j++;
        continue;
      }
      if (!hunk) {
        hunk = { a0: i, a1: i, b0: j, b1: j };
        hunks.push(hunk);
      }
      if (op === 1) hunk.a1 = ++i;
      else hunk.b1 = ++j;
    }

    // "quick brown" -> "slow red" is one change, not two split by the space between.
    const space = intern.get(' ');
    const merged = [];
    for (const h of hunks) {
      const last = merged[merged.length - 1];
      const gap = last ? A.slice(last.a1, h.a0) : null;
      if (last && gap.length <= 1 && gap.every((id) => id === space)) {
        last.a1 = h.a1;
        last.b1 = h.b1;
      }
      else merged.push({ ...h });
    }

    return merged.map((h) => {
      let start = b.starts[h.b0];
      let end = b.starts[h.b1];
      while (start < end && /\s/.test(newText[start])) start++;
      while (end > start && /\s/.test(newText[end - 1])) end--;
      let removed = oldText.slice(a.starts[h.a0], a.starts[h.a1]).replace(/\s+/g, ' ').replace(/\[#\]/g, '');
      if (!removed.trim()) removed = '';
      return { start, end, removed };
    }).filter((h) => h.end > h.start || h.removed);
  }

  /** The last text node starting at or before offset. */
  function nodeAt(map, offset) {
    let lo = 0;
    let hi = map.nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (map.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Offset in the text back to an offset inside node i. Citation markers are all or nothing. */
  function localOffset(map, i, offset) {
    const node = map.nodes[i];
    const rel = offset - map.starts[i];
    if (map.refs[i]) return rel <= 0 ? 0 : node.data.length;
    return Math.max(0, Math.min(rel, node.data.length));
  }

  function inline(node) {
    return node.parentElement && !NOT_INLINE.has(node.parentElement.localName);
  }

  /** A collapsed range where removed text can go back in, near offset. */
  function ghostSpot(map, offset) {
    if (!map.nodes.length) return null;
    const i = nodeAt(map, offset);
    const node = map.nodes[i];
    const local = localOffset(map, i, offset);
    const candidates = [[i, local]];
    if (local === node.data.length) {
      if (!node.data.trim()) candidates.unshift([i + 1, 0]);   // not between two paragraphs, if it can help it
      else candidates.push([i + 1, 0]);
    }
    for (let k = i + 2; k < Math.min(map.nodes.length, i + 20); k++) candidates.push([k, 0]);
    for (const [n, at] of candidates) {
      if (n < map.nodes.length && inline(map.nodes[n])) {
        const range = document.createRange();
        range.setStart(map.nodes[n], at);
        return range;
      }
    }
    return null;
  }

  function ghost(text) {
    const del = el('del', 'wb-diff wb-diff-del', text.length > GHOST_MAX ? `${text.slice(0, GHOST_MAX).trimEnd()}…` : text);
    del.title = 'Removed in this edit';
    return del;
  }

  /** Marks every hunk in the rendered body; returns the changes as stops: [{ els }]. */
  function markChanges(map, hunks) {
    // Every range is laid down before anything moves. Ranges are live, so they follow the text
    // nodes as earlier marks split them.
    const plans = hunks.map((h) => {
      const slices = [];
      if (h.end > h.start) {
        for (let i = nodeAt(map, h.start); i < map.nodes.length && map.starts[i] < h.end; i++) {
          const node = map.nodes[i];
          const from = localOffset(map, i, Math.max(h.start, map.starts[i]));
          const to = localOffset(map, i, Math.min(h.end, map.starts[i + 1]));
          if (to <= from || !node.data.slice(from, to).trim() || !inline(node)) continue;
          const range = document.createRange();
          range.setStart(node, from);
          range.setEnd(node, to);
          slices.push(range);
        }
      }
      return { h, slices, spot: h.removed && !slices.length ? ghostSpot(map, h.start) : null };
    });

    const stops = [];
    let lastEnd = -Infinity;
    for (const { h, slices, spot } of plans) {
      const els = slices.map((range) => {
        const mark = el('mark', 'wb-diff wb-diff-add');
        mark.title = 'Added in this edit';
        range.surroundContents(mark);
        return mark;
      });
      if (h.removed) {
        const del = ghost(h.removed);
        if (els.length) els[0].before(del);              // old, then new: reads like the edit
        else if (spot) spot.insertNode(del);
        if (del.isConnected) els.unshift(del);
      }
      if (!els.length) continue;
      for (const node of els) {
        for (let d = node.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
      }
      if (stops.length && h.start - lastEnd < NEAR) stops[stops.length - 1].els.push(...els);
      else stops.push({ els });
      lastEnd = Math.max(h.end, h.start);
    }
    return stops;
  }

  // ---------------------------------------------------------------- gliding to a change

  const changesEl = dialog.querySelector('.wb-changes');
  const changesCount = changesEl.querySelector('.wb-changes-count');
  const prevBtn = changesEl.querySelector('.wb-prev');
  const nextBtn = changesEl.querySelector('.wb-next');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let changes = [];          // stops on the page now, kept here: a page could fake our classes
  let current = 0;
  let tracing = null;        // AbortController of the edit being traced
  let glideFrame = 0;
  let noticeTimer = 0;

  function cancelGlide() {
    cancelAnimationFrame(glideFrame);
    glideFrame = 0;
  }

  /** Eases the page until target sits a third of the way down. Follows it if images shift the layout. */
  function glideTo(target, done) {
    cancelGlide();
    const goal = () => {
      const top = target.getBoundingClientRect().top - pageEl.getBoundingClientRect().top + pageEl.scrollTop;
      return Math.max(0, Math.min(top - pageEl.clientHeight / 3, pageEl.scrollHeight - pageEl.clientHeight));
    };
    if (reducedMotion.matches) {
      pageEl.scrollTop = goal();
      done();
      return;
    }
    const from = pageEl.scrollTop;
    const duration = Math.min(1200, Math.max(500, 350 + Math.abs(goal() - from) * 0.06));
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
      pageEl.scrollTop = from + (goal() - from) * eased;
      if (t < 1) glideFrame = requestAnimationFrame(step);
      else {
        glideFrame = 0;
        done();
      }
    };
    glideFrame = requestAnimationFrame(step);
  }

  function flash(els) {
    for (const node of els) {
      node.classList.remove('wb-flash');
      void node.offsetWidth;                                // restart the animation
      node.classList.add('wb-flash');
    }
  }

  function setPill(text, { arrows = false, busy = false } = {}) {
    clearTimeout(noticeTimer);
    changesCount.textContent = text;
    changesEl.classList.toggle('busy', busy);
    changesEl.classList.toggle('arrows', arrows);
    prevBtn.hidden = !arrows;
    nextBtn.hidden = !arrows;
    prevBtn.setAttribute('aria-disabled', String(changes.length < 2));
    nextBtn.setAttribute('aria-disabled', String(changes.length < 2));
    changesEl.hidden = false;
  }

  function hideChanges() {
    clearTimeout(noticeTimer);
    cancelGlide();
    if (tracing) tracing.abort();
    tracing = null;
    changes = [];
    changesEl.hidden = true;
  }

  function goTo(n, { glide = true } = {}) {
    if (!changes.length) return;
    current = (n + changes.length) % changes.length;
    setPill(`CHANGE ${current + 1}/${changes.length}`, { arrows: true });
    const { els } = changes[current];
    if (glide) glideTo(els[0], () => flash(els));
  }

  /** Waits for the old revision, marks what changed, and (on a fresh visit) glides to the first change. */
  async function traceEdit(entry, older, i, controller, fresh) {
    const settled = pageEl.scrollTop;
    tracing = controller;
    setPill('TRACING EDIT', { busy: true });
    let oldPage;
    try {
      oldPage = await older;
    }
    catch (ignored) {
      if (!controller.signal.aborted && i === index) changesEl.hidden = true;   // no old revision, no highlights
      return;
    }
    if (controller.signal.aborted || i !== index) return;
    const body = articleEl.querySelector('.wb-body');
    if (!body) return;
    const map = textIndex(body);
    if (!entry.hunks) entry.hunks = diffTexts(pageText(oldPage), map.text);
    changes = markChanges(map, entry.hunks);
    tracing = null;
    if (!changes.length) {
      setPill('NO VISIBLE CHANGE');
      noticeTimer = setTimeout(() => { changesEl.hidden = true; }, 3000);
      return;
    }
    // Don't yank someone who started reading while the old revision was on its way.
    goTo(0, { glide: fresh && Math.abs(pageEl.scrollTop - settled) < 4 });
  }

  prevBtn.addEventListener('click', () => goTo(current - 1));
  nextBtn.addEventListener('click', () => goTo(current + 1));
  for (const type of ['wheel', 'touchstart', 'mousedown', 'keydown']) {
    pageEl.addEventListener(type, cancelGlide, { passive: true });   // the reader took the wheel
  }
  articleEl.addEventListener('animationend', (event) => event.target.classList.remove('wb-flash'));

  // ---------------------------------------------------------------- history

  function setUrl(url) {
    urlEl.value = shownUrl(url);
    urlEl.title = urlEl.value;
    urlEl.scrollLeft = 0;
  }

  /** aria-disabled, not disabled: a disabled button drops the focus, and outside the dialog everything's inert. */
  function updateButtons() {
    backBtn.setAttribute('aria-disabled', String(index <= 0));
    forwardBtn.setAttribute('aria-disabled', String(index >= entries.length - 1));
  }

  function remember() {
    if (entries[index]) entries[index].scroll = pageEl.scrollTop;
  }

  function navigate(url, diff) {
    remember();
    entries = entries.slice(0, index + 1);
    entries.push({ url, scroll: null, diff: diff || null });
    index = entries.length - 1;
    show(index);
  }

  function back() {
    if (index <= 0) return;
    remember();
    index--;
    show(index);
  }

  function forward() {
    if (index >= entries.length - 1) return;
    remember();
    index++;
    show(index);
  }

  /**
   * The page for an entry. An edit shows its own revision (so the highlights line up even if the
   * article has been edited again since), with the revision before it on its way for the diff.
   */
  async function load(entry, signal) {
    const wiki = entry.diff && wikiArticle(parseUrl(entry.url));
    if (!wiki) return { page: await fetchPage(entry.url, signal), older: null };
    const older = fetchRevision(wiki.host, entry.diff.from, signal);
    older.catch(() => {});                                  // judged later; failing only means no highlights
    try {
      return { page: await fetchRevision(wiki.host, entry.diff.to, signal), older };
    }
    catch (e) {
      if (e.name === 'AbortError' || signal.aborted) throw e;
      entry.diff = null;                                    // hidden or deleted revision: show the article as it is
      return { page: await fetchPage(entry.url, signal), older: null };
    }
  }

  async function show(i) {
    const entry = entries[i];
    updateButtons();
    setUrl(entry.url);
    hideChanges();
    if (inFlight) inFlight.abort();
    const controller = new AbortController();
    inFlight = controller;
    dialog.classList.add('loading');
    if (!articleEl.querySelector('.wb-head')) renderLoading();
    try {
      const { page, older } = await load(entry, controller.signal);
      if (controller.signal.aborted || i !== index) return;
      const hash = parseUrl(entry.url)?.hash || parseUrl(page.url)?.hash || '';
      entry.url = withoutHash(page.url) + hash;
      setUrl(entry.url);
      render(page);
      const fresh = entry.scroll == null;
      if (!fresh) pageEl.scrollTop = entry.scroll;
      else if (!scrollToFragment(hash)) pageEl.scrollTop = 0;
      if (older) traceEdit(entry, older, i, controller, fresh);
    }
    catch (error) {
      if (error.name === 'AbortError' || controller.signal.aborted) return;
      renderError(error, entry.url);
      pageEl.scrollTop = 0;
    }
    finally {
      if (inFlight === controller) {
        inFlight = null;
        dialog.classList.remove('loading');
      }
    }
  }

  // ---------------------------------------------------------------- opening and closing

  function isOpen() {
    return dialog.open;
  }

  /** Opens url. With diff ({ from, to } revision ids of a Wikipedia edit), shows what that edit changed. */
  function open(url, diff) {
    if (!isOpen()) {
      entries = [];
      index = -1;
      articleEl.replaceChildren();
      dialog.showModal();
      requestAnimationFrame(() => dialog.classList.add('shown'));
      // One history entry for the browser, so a phone's back button stays in Wiktrix.
      history.pushState({ wiktrixBrowser: true }, '');
    }
    navigate(url, diff);
    pageEl.focus({ preventScroll: true });
  }

  function close({ fromHistory = false } = {}) {
    if (!isOpen()) return;
    if (inFlight) inFlight.abort();
    inFlight = null;
    hideChanges();
    dialog.classList.remove('shown', 'loading');
    dialog.close();
    articleEl.replaceChildren();
    if (!fromHistory && history.state && history.state.wiktrixBrowser) {
      ignoreNextPop = true;
      history.back();
    }
    closeHandlers.forEach((fn) => fn());
  }

  window.addEventListener('popstate', () => {
    if (ignoreNextPop) {
      ignoreNextPop = false;
      return;
    }
    if (!isOpen()) return;
    if (index > 0) {                                        // the phone's back button walks our history first
      back();
      history.pushState({ wiktrixBrowser: true }, '');
    }
    else close({ fromHistory: true });
  });

  backBtn.addEventListener('click', back);
  forwardBtn.addEventListener('click', forward);
  closeBtn.addEventListener('click', () => close());
  urlEl.addEventListener('focus', () => urlEl.select());

  dialog.addEventListener('cancel', (event) => {           // Esc, when nothing else caught it
    event.preventDefault();
    close();
  });

  document.addEventListener('keydown', (event) => {
    if (!isOpen() || !event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      back();
    }
    else if (event.key === 'ArrowRight') {
      event.preventDefault();
      forward();
    }
    else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && changes.length) {
      event.preventDefault();
      goTo(current + (event.key === 'ArrowUp' ? -1 : 1));
    }
  });

  articleEl.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) {
      const img = event.target.closest('img');
      if (img) img.classList.toggle('revealed');          // tap a picture to see its real colours
      return;
    }
    if (link.classList.contains('wb-escape')) {
      leaveHandlers.forEach((fn) => fn());
      return;                                               // the one link that really leaves, in a new tab
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
      leaveHandlers.forEach((fn) => fn());                  // asked for a new tab or window: let them
      return;
    }
    event.preventDefault();
    if (link.dataset.wbFrag) {
      scrollToFragment(link.getAttribute('href').replace(/^#wb-/, '#'));
      return;
    }
    navigate(link.href);
  });

  articleEl.addEventListener('auxclick', (event) => {
    if (event.button === 1 && event.target.closest('a[href]')) leaveHandlers.forEach((fn) => fn());
  });

  window.wiktrixBrowser = {
    open,
    close: () => close(),
    isOpen,
    onClose: (fn) => closeHandlers.push(fn),
    /** Called just before a link opens outside, in a new tab: fullscreen is about to drop. */
    onLeave: (fn) => leaveHandlers.push(fn),
  };
})();
