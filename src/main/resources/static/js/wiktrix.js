/*
 * Wiktrix: live Wikipedia edits as Matrix code rain.
 *
 * Two kinds of drops fall down the canvas:
 *   - rain drops: random mirrored glyphs that mutate as they fall, like the film. Pure atmosphere.
 *   - edit drops: one live edit each, written down a column as
 *       title · @editor · TYPE [· BOT] · ±bytes
 *     The head glyph glows white and "decodes" through random glyphs before settling. When the
 *     column is complete, the byte count glows, then the column fades top-down, so the
 *     numbers go last.
 */
(() => {
  'use strict';

  const FONT = '"Share Tech Mono", ui-monospace, monospace';
  // Latin stand-ins for the film's glyph set: digits, capitals and the same handful of symbols.
  const GLYPHS = Array.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:."=*+-<>¦|_çZ');
  const SEPARATOR = '·';

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MOTION = reduceMotion ? 0.6 : 1;

  // Edit drop timing (ms)
  const DECODE_MS = 90;          // a newly written glyph flickers this long before it settles
  const HOLD_MS = 1600;          // a finished column stays fully lit this long
  const CASCADE_MS = 16;         // each glyph starts fading this much after the one above it
  const FADE_MS = 650;           // how long one glyph takes to fade out
  const ZOOM_IN_MS = 180;        // a held column grows this fast
  const ZOOM_OUT_MS = 150;       // and shrinks back this fast once let go
  const MAX_ZOOM = 2;            // a held column grows to at most twice its size

  // Colour ramp from black through the film's greens to the pale head colour.
  const STOPS = [
    [0.00, [0, 0, 0]],
    [0.25, [0, 59, 0]],          // #003b00
    [0.55, [0, 143, 17]],        // #008f11
    [0.85, [0, 255, 65]],        // #00ff41
    [1.00, [180, 255, 195]],
  ];
  const HEAD = '#e6ffe6';
  const GLOW = '#00ff41';
  const PALETTE = Array.from({ length: 101 }, (_, i) => {
    const t = i / 100;
    let k = 1;
    while (k < STOPS.length - 1 && STOPS[k][0] < t) k++;
    const [t0, c0] = STOPS[k - 1];
    const [t1, c1] = STOPS[k];
    const f = (t - t0) / (t1 - t0);
    const c = c0.map((v, j) => Math.round(v + (c1[j] - v) * f));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  });
  const shade = (level) => PALETTE[Math.max(0, Math.min(100, Math.round(level * 100)))];

  const random = (n) => Math.floor(Math.random() * n);
  const randomGlyph = () => GLYPHS[random(GLYPHS.length)];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  // ---------------------------------------------------------------- canvas and grid

  const canvas = document.getElementById('rain');
  const ctx = canvas.getContext('2d', { alpha: false });

  let W = 0, H = 0, dpr = 1;
  let fontSize = 16, colW = 16, rowH = 18, cols = 0, rows = 0, offsetX = 0;

  let rain = [];                 // rain drops
  let edits = [];                // edit drops
  let columnEdit = [];           // column -> edit drop in it
  let columnRain = [];           // column -> newest rain drop in it
  const pending = [];            // edits waiting for a free column

  let entered = false;
  let pointer = null;            // last mouse position while inside the Wiktrix
  let pointerType = 'mouse';     // what pressed last: mouse, pen or touch
  let held = null;               // the edit drop being held still and magnified
  let pinned = false;            // held by a tap (touch has no hover), so the pointer can't release it
  let released = null;           // just let go: not grabbed again until the pointer moves off it

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    fontSize = Math.round(clamp(W / 90, 14, 20));
    colW = Math.round(fontSize * 1.05);
    rowH = Math.round(fontSize * 1.12);
    cols = Math.max(1, Math.floor(W / colW));
    rows = Math.max(8, Math.ceil(H / rowH));
    offsetX = (W - cols * colW) / 2;

    rain = rain.filter((d) => d.col < cols);
    edits = edits.filter((d) => d.col < cols);
    columnEdit = new Array(cols).fill(null);
    columnRain = new Array(cols).fill(null);
    for (const d of edits) columnEdit[d.col] = d;
    for (const d of rain) columnRain[d.col] = d;
    if (held && !edits.includes(held)) held = null;
  }

  const columnX = (col) => offsetX + col * colW + colW / 2;
  const rowY = (row) => row * rowH + (rowH - fontSize) / 2;

  // ---------------------------------------------------------------- rain drops

  /** A drop whose head is at {@code head}; {@code midFall} drops arrive with their trail already drawn. */
  function spawnRain(col, head = -random(12), midFall = false) {
    const length = 6 + random(Math.max(6, Math.floor(rows * 0.6)));
    const d = {
      col,
      top: Math.floor(head) - (midFall ? length : 0),
      head,
      length,
      speed: (7 + Math.random() * 16) * MOTION,
      chars: [],
      dyingAt: 0,
    };
    rain.push(d);
    columnRain[col] = d;
    return d;
  }

  function updateRain(dt, now) {
    for (const d of rain) {
      d.head += d.speed * dt;
      const written = Math.floor(d.head) - d.top + 1;
      while (d.chars.length < written) d.chars.push(randomGlyph());
      // Glyphs in the trail keep changing, as in the film.
      if (!reduceMotion && d.chars.length > 1 && Math.random() < 0.35) {
        d.chars[random(d.chars.length)] = randomGlyph();
      }
    }
    rain = rain.filter((d) => {
      const gone = d.head - d.length > rows || (d.dyingAt && now - d.dyingAt > 300);
      if (gone && columnRain[d.col] === d) columnRain[d.col] = null;
      return !gone;
    });

    // New drops start in quiet columns. Inside the Wiktrix they thin out so the edits stand out.
    const rate = entered ? 0.28 : 0.45;
    for (let col = 0; col < cols; col++) {
      if (columnEdit[col]) continue;
      const newest = columnRain[col];
      if (newest && newest.head - newest.length < rows * 0.35) continue;
      if (Math.random() < rate * dt) spawnRain(col);
    }
  }

  function drawRain(now) {
    // Mirror the whole pass once: the film's glyphs are mirror images.
    ctx.setTransform(-dpr, 0, 0, dpr, W * dpr, 0);
    const dim = entered ? 0.6 : 1;
    for (const d of rain) {
      const x = W - columnX(d.col);
      const headRow = Math.floor(d.head);
      const fade = d.dyingAt ? clamp(1 - (now - d.dyingAt) / 300, 0, 1) : 1;
      const from = Math.max(d.top, headRow - d.length, 0);
      const to = Math.min(headRow, rows - 1);
      for (let row = from; row <= to; row++) {
        const distance = headRow - row;
        const ch = d.chars[row - d.top];
        if (distance === 0) {
          drawGlyph(reduceMotion || Math.random() > 0.3 ? ch : randomGlyph(), x, rowY(row), HEAD, fade * dim, true);
        }
        else {
          const level = Math.pow(1 - distance / d.length, 1.4) * 0.88 * dim * fade;
          if (level > 0.02) drawGlyph(ch, x, rowY(row), shade(level), 1, false);
        }
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------------------------------------------------------------- edit drops

  /** Lays one edit out as the glyphs of a column, title first and byte count last. */
  function layout(edit, room) {
    const cells = [];
    const add = (text, level, kind) => {
      for (const ch of Array.from(text)) cells.push({ ch: ch === ' ' ? '' : ch, level, kind });
    };
    const sep = () => cells.push({ ch: SEPARATOR, level: 0.45, kind: 'gap' });

    const size = edit.sizeChange | 0;
    const sizeText = (size > 0 ? '+' : size < 0 ? '-' : '') + Math.abs(size);
    const type = (edit.type || 'edit').toUpperCase();

    // The byte count must always land, so the title and then the editor give way on short screens.
    const fixed = 3 + type.length + (edit.bot ? 4 : 0) + sizeText.length;   // separators, type, bot, size
    const fit = (chars, max) => (chars.length > max ? chars.slice(0, Math.max(1, max - 1)).concat('…') : chars);
    const user = fit(Array.from('@' + (edit.user || 'anonymous')), clamp(room - fixed - 4, 3, 24));
    const title = fit(Array.from((edit.title || '').trim()), Math.max(3, room - fixed - user.length));

    add(title.join(''), 0.8, 'title');
    sep();
    add(user.join(''), 0.72, 'user');
    sep();
    add(type, 0.62, 'type');
    if (edit.bot) {
      sep();
      add('BOT', 0.62, 'type');
    }
    sep();
    add(sizeText, 1, 'size');
    return cells;
  }

  /** A random column for the next edit: away from other edits if possible, then free of rain. */
  function freeColumn() {
    const tiers = [[], [], [], []];
    for (let col = 0; col < cols; col++) {
      if (columnEdit[col]) continue;
      const crowded = !!(columnEdit[col - 1] || columnEdit[col + 1]);   // side by side, two columns blur together
      tiers[(crowded ? 2 : 0) + (columnRain[col] ? 1 : 0)].push(col);
    }
    const tier = tiers.find((t) => t.length);
    return tier ? tier[random(tier.length)] : -1;
  }

  function spawnEdit(edit, col, backlog) {
    const top = random(Math.max(1, Math.floor(rows * 0.22)));
    const cells = layout(edit, rows - top);
    const speed = (8 + Math.random() * 5) * (1 + Math.min(backlog, 1.5)) * MOTION;
    const d = {
      col, top, cells, edit, speed,
      head: 0,
      clock: 0,                  // the drop's own time in ms; it stands still while the drop is held
      litAt: new Array(cells.length).fill(-1),
      doneAt: 0,
      glitch: -1,
      glitchUntil: 0,
      zoom: 0,                   // 0 = in the rain, 1 = fully magnified
      zoomRect: null,            // where the magnified strip is on screen
    };
    // A rain drop already in this column fades out fast instead of overlapping the text.
    for (const r of rain) if (r.col === col && !r.dyingAt) r.dyingAt = performance.now();
    edits.push(d);
    columnEdit[col] = d;
  }

  const lifetime = (d) => HOLD_MS + d.cells.length * CASCADE_MS + FADE_MS;

  function updateEdits(dt) {
    const ms = dt * 1000;
    for (const d of edits) {
      const grow = d === held;
      d.zoom = reduceMotion ? (grow ? 1 : 0) : clamp(d.zoom + (grow ? ms / ZOOM_IN_MS : -ms / ZOOM_OUT_MS), 0, 1);
      if (d === held) continue;            // held: frozen in time until it's let go

      d.clock += ms;
      d.head += d.speed * dt;
      const written = Math.min(Math.floor(d.head), d.cells.length - 1);
      for (let i = 0; i <= written; i++) if (d.litAt[i] < 0) d.litAt[i] = d.clock;
      if (!d.doneAt && written === d.cells.length - 1) d.doneAt = d.clock;
      // Now and then a settled glyph glitches for a moment.
      if (!reduceMotion && written > 2 && Math.random() < 0.012) {
        d.glitch = random(written);
        d.glitchUntil = d.clock + 80;
      }
    }
    edits = edits.filter((d) => {
      const gone = d !== held && d.doneAt && d.clock - d.doneAt > lifetime(d);
      if (gone) columnEdit[d.col] = null;
      return !gone;
    });

    const maxActive = Math.max(1, Math.floor(cols * 0.45));   // under half, so edits can keep a column apart
    while (pending.length && edits.length < maxActive) {
      const col = freeColumn();
      if (col < 0) break;
      spawnEdit(pending.shift(), col, pending.length / cols);
    }
  }

  function drawEdits() {
    const zoomed = [];
    for (const d of edits) {
      if (d.zoom > 0) {
        zoomed.push(d);              // drawn last, on top of everything else
        continue;
      }
      d.zoomRect = null;
      drawColumn(d, columnX(d.col), (i) => rowY(d.top + i), 0);
    }
    for (const d of zoomed) drawZoomed(d);
  }

  /**
   * Draws a held column magnified in place: same spot, bigger glyphs, on a black strip with a
   * green edge. Short columns grow to MAX_ZOOM; long ones only as far as the screen allows.
   */
  function drawZoomed(d) {
    const ease = easeOut(d.zoom);
    const count = Math.min(Math.floor(d.head), d.cells.length - 1) + 1;
    const pad = rowH;
    const fit = clamp((H - 2 * pad) / (count * rowH), 1, MAX_ZOOM);
    const scale = 1 + (fit - 1) * ease;

    // Keep the column's middle where it was, but keep the whole strip on screen.
    const top = d.top * rowH;
    const bottom = top + count * rowH;
    const height = count * rowH * scale;
    const lo = Math.min(pad, top);
    const hi = Math.max(lo, H - Math.min(pad, H - bottom) - height);
    const y0 = clamp((top + bottom) / 2 - height / 2, lo, hi);

    const width = colW * 1.7 * scale;
    const x = clamp(columnX(d.col), width / 2 + 1, W - width / 2 - 1);   // edge columns grow inwards
    const margin = rowH * 0.4 * scale;
    d.zoomRect = { x: x - width / 2, y: y0 - margin, w: width, h: height + 2 * margin };

    const r = d.zoomRect;
    ctx.globalAlpha = Math.min(1, ease * 2);
    ctx.fillStyle = '#000';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = ease;
    ctx.strokeStyle = GLOW;
    ctx.lineWidth = 1;
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 14;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;

    ctx.font = `${fontSize * scale}px ${FONT}`;
    drawColumn(d, x, (i) => y0 + i * rowH * scale + ((rowH - fontSize) * scale) / 2, ease);
    ctx.font = `${fontSize}px ${FONT}`;
  }

  /** Draws one edit column; {@code ease} > 0 while it's magnified, which steadies and relights it. */
  function drawColumn(d, x, yAt, ease) {
    const written = Math.min(Math.floor(d.head), d.cells.length - 1);
    const holding = d === held;
    const steady = holding || ease > 0;      // no flicker while someone is reading it
    const boost = holding ? 0.15 : 0;
    const botDim = d.edit.bot ? 0.72 : 1;
    for (let i = 0; i <= written; i++) {
      const cell = d.cells[i];
      if (!cell.ch) continue;
      const y = yAt(i);

      let fade = 1;
      if (d.doneAt) {
        const start = d.doneAt + HOLD_MS + i * CASCADE_MS;
        fade = clamp(1 - (d.clock - start) / FADE_MS, 0, 1);
      }
      fade += (1 - fade) * ease;             // a fading column lights back up while it's held
      if (fade <= 0) continue;

      const isHead = !d.doneAt && i === written;
      const age = d.clock - d.litAt[i];
      const decoding = age < DECODE_MS;
      const glitching = i === d.glitch && d.clock < d.glitchUntil;
      const ch = !steady && !reduceMotion && (decoding || glitching) ? randomGlyph() : cell.ch;

      if (isHead) {
        drawGlyph(ch, x, y, HEAD, fade, true);
      }
      else if (cell.kind === 'size') {
        // The byte count lands last and glows brightest, then fades with the column.
        drawGlyph(ch, x, y, fade > 0.6 ? HEAD : shade(fade), 1, fade > 0.3);
      }
      else {
        const nearHead = !d.doneAt && written - i <= 2 ? 0.15 : 0;
        drawGlyph(ch, x, y, shade(Math.min(1, (cell.level + nearHead + boost) * botDim) * fade), 1, false);
      }
    }
  }

  function drawGlyph(ch, x, y, color, alpha, glow) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    if (glow) {
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = fontSize * 0.7;
    }
    ctx.fillText(ch, x, y);
    if (glow) ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }

  function dropAt(x, y) {
    const col = Math.floor((x - offsetX) / colW);
    const d = columnEdit[col];
    if (!d) return null;
    const row = Math.floor(y / rowH);
    const written = Math.min(Math.floor(d.head), d.cells.length - 1);
    return row >= d.top && row <= d.top + written ? d : null;
  }

  /** Is (x, y) on this drop: its magnified strip if it has one, otherwise its column? */
  function isOver(d, x, y) {
    const r = d.zoomRect;
    if (r) return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    return dropAt(x, y) === d;
  }

  /** Hovering a column holds it; moving off its magnified strip lets it go. */
  function updateHold() {
    if (!entered) {
      held = null;
      return;
    }
    if (held && !pinned && !(pointer && isOver(held, pointer.x, pointer.y))) {
      released = held;
      held = null;
    }
    if (!pointer) {
      released = null;
      return;
    }
    const under = dropAt(pointer.x, pointer.y);
    if (under !== released) released = null;
    if (!held && under && under !== released) {
      held = under;
      pinned = false;
    }
  }

  function openEdit(d) {
    if (!d.edit.url) return;
    if (isFullscreen()) {
      openingLink = true;
      setTimeout(() => { openingLink = false; }, 1500);
    }
    window.open(d.edit.url, '_blank', 'noopener');
  }

  // ---------------------------------------------------------------- frame loop

  let last = performance.now();

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);   // a hidden tab pauses the loop; don't leap ahead
    last = now;

    updateRain(dt, now);
    updateEdits(dt);
    updateHold();
    document.body.classList.toggle('over-edit', !!held);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.font = `${fontSize}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    drawRain(now);
    drawEdits();

    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- status line

  const signalEl = document.getElementById('signal');
  let typing = 0;

  function signal(text) {
    clearInterval(typing);
    if (!text) {
      signalEl.hidden = true;
      signalEl.textContent = '';
      return;
    }
    signalEl.hidden = false;
    if (reduceMotion) {
      signalEl.textContent = text;
      return;
    }
    let shown = 0;
    signalEl.textContent = '';
    typing = setInterval(() => {
      signalEl.textContent = text.slice(0, ++shown);
      if (shown >= text.length) clearInterval(typing);
    }, 55);
  }

  // ---------------------------------------------------------------- the edit stream

  let source = null;
  let receiving = false;
  let retry = 0;

  function connect() {
    clearTimeout(retry);
    receiving = false;
    signal('CONNECTING TO WIKIPEDIA');
    source = new EventSource('edits?wiki=enwiki');
    source.onmessage = (event) => {
      if (!receiving) {
        receiving = true;
        signal(null);
      }
      pending.push(JSON.parse(event.data));
      while (pending.length > cols * 2) pending.shift();   // can't keep up: drop the oldest
    };
    source.onerror = () => {
      receiving = false;
      if (source.readyState === EventSource.CLOSED) {      // the server refused, so the browser gave up
        source = null;
        signal('CONNECTION FAILED. RETRYING');
        retry = setTimeout(() => entered && connect(), 15000);
      }
      else {                                               // the stream dropped; the browser retries
        signal('SIGNAL LOST. RECONNECTING');
      }
    };
  }

  function disconnect() {
    clearTimeout(retry);
    if (source) source.close();   // the server sees its next write fail and hangs up on Wikipedia
    source = null;
    receiving = false;
  }

  // ---------------------------------------------------------------- soundtrack

  const audio = document.getElementById('soundtrack');
  let fading = 0;

  function fadeAudio(to, ms, then) {
    clearInterval(fading);
    const from = audio.volume;
    const start = performance.now();
    fading = setInterval(() => {
      const t = Math.min(1, (performance.now() - start) / ms);
      audio.volume = from + (to - from) * t;
      if (t === 1) {
        clearInterval(fading);
        if (then) then();
      }
    }, 40);
  }

  // ---------------------------------------------------------------- entering and leaving

  const enterButton = document.getElementById('enter');
  let openingLink = false;
  let idleTimer = 0;

  function isFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function goFullscreen() {
    const root = document.documentElement;
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!request) return;   // iPhone Safari: the rain still fills the screen
    try {
      const result = request.call(root, { navigationUI: 'hide' });
      if (result && result.catch) result.catch(() => {});
    }
    catch (ignored) { /* not allowed here; stay windowed */ }
  }

  function enter() {
    if (entered) return;
    entered = true;
    document.body.classList.add('entered');
    goFullscreen();

    clearInterval(fading);
    audio.volume = 0;
    audio.play().then(() => fadeAudio(0.8, 2500)).catch(() => {});   // no sound is fine

    connect();
    nudgeIdle();
  }

  function leave() {
    if (!entered) return;
    entered = false;
    document.body.classList.remove('entered', 'idle', 'over-edit');
    disconnect();
    signal(null);

    pending.length = 0;
    for (const d of edits) columnEdit[d.col] = null;
    edits = [];
    pointer = null;
    held = null;
    pinned = false;
    released = null;

    fadeAudio(0, 900, () => audio.pause());
    if (isFullscreen()) {
      const result = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      if (result && result.catch) result.catch(() => {});
    }
    enterButton.focus({ preventScroll: true });
  }

  function nudgeIdle() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => entered && document.body.classList.add('idle'), 2500);
  }

  function onFullscreenChange() {
    if (isFullscreen() || !entered) return;
    if (openingLink) {            // opening an edit in a new tab drops fullscreen; stay in the rain
      openingLink = false;
      return;
    }
    leave();                      // Esc in fullscreen lands here: the browser eats the key itself
  }

  enterButton.addEventListener('click', enter);
  // Start fetching the soundtrack once the visitor shows interest, not on every page view.
  enterButton.addEventListener('pointerenter', () => { audio.preload = 'auto'; }, { once: true });
  enterButton.addEventListener('focus', () => { audio.preload = 'auto'; }, { once: true });

  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  document.addEventListener('keydown', (event) => {
    if (!entered || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') leave();
    else if (event.key === 'm' || event.key === 'M') audio.muted = !audio.muted;
    else if ((event.key === 'f' || event.key === 'F') && !isFullscreen()) goFullscreen();
  });

  canvas.addEventListener('pointerdown', (event) => { pointerType = event.pointerType; });
  canvas.addEventListener('pointermove', (event) => {
    if (!entered || event.pointerType === 'touch') return;   // touch has no hover; taps hold instead
    pointer = { x: event.clientX, y: event.clientY };
    nudgeIdle();
  });
  canvas.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') pointer = null;
  });

  canvas.addEventListener('click', (event) => {
    if (!entered) return;
    const x = event.clientX;
    const y = event.clientY;
    if (held && isOver(held, x, y)) {
      openEdit(held);
      return;
    }
    const d = dropAt(x, y);
    if (pointerType === 'touch') {           // first tap holds a column, a tap elsewhere lets it go
      held = d;
      pinned = !!d;
      released = null;
      return;
    }
    if (d) openEdit(d);
  });

  // ---------------------------------------------------------------- start

  window.addEventListener('resize', resize);
  resize();
  // Fill the backdrop straight away instead of waiting for drops to fall in from the top.
  for (let col = 0; col < cols; col++) {
    if (Math.random() < 0.55) spawnRain(col, random(rows), true);
  }
  if (document.fonts && document.fonts.load) document.fonts.load(`16px ${FONT}`).catch(() => {});
  requestAnimationFrame(frame);
})();
