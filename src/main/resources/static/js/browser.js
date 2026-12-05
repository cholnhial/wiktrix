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

  async function fetchWiki({ host, title }, hash, signal) {
    const params = new URLSearchParams({
      action: 'parse', format: 'json', formatversion: '2', page: title, prop: 'text|displaytitle',
      redirects: '1', disableeditsection: '1', disabletoc: '1', origin: '*',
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
        script.src = 'js/vendor/Readability.js';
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

  function fetchPage(url, signal) {
    const key = withoutHash(url);
    if (cache.has(key)) {
      const page = cache.get(key);
      cache.delete(key);   // most recently used goes last
      cache.set(key, page);
      return Promise.resolve(page);
    }
    const u = parseUrl(url);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return Promise.reject(failure('bad-url'));
    const wiki = wikiArticle(u);
    const loading = wiki ? fetchWiki(wiki, u.hash, signal) : fetchWeb(u, signal);
    return loading.then((page) => {
      cache.set(key, page);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      return page;
    });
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

  function navigate(url) {
    remember();
    entries = entries.slice(0, index + 1);
    entries.push({ url, scroll: null });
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

  async function show(i) {
    const entry = entries[i];
    updateButtons();
    setUrl(entry.url);
    if (inFlight) inFlight.abort();
    const controller = new AbortController();
    inFlight = controller;
    dialog.classList.add('loading');
    if (!articleEl.querySelector('.wb-head')) renderLoading();
    try {
      const page = await fetchPage(entry.url, controller.signal);
      if (controller.signal.aborted || i !== index) return;
      const hash = parseUrl(entry.url)?.hash || parseUrl(page.url)?.hash || '';
      entry.url = withoutHash(page.url) + hash;
      setUrl(entry.url);
      render(page);
      if (entry.scroll != null) pageEl.scrollTop = entry.scroll;
      else if (!scrollToFragment(hash)) pageEl.scrollTop = 0;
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

  function open(url) {
    if (!isOpen()) {
      entries = [];
      index = -1;
      articleEl.replaceChildren();
      dialog.showModal();
      requestAnimationFrame(() => dialog.classList.add('shown'));
      // One history entry for the browser, so a phone's back button stays in Wiktrix.
      history.pushState({ wiktrixBrowser: true }, '');
    }
    navigate(url);
    pageEl.focus({ preventScroll: true });
  }

  function close({ fromHistory = false } = {}) {
    if (!isOpen()) return;
    if (inFlight) inFlight.abort();
    inFlight = null;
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
