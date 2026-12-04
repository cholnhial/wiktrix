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
  const UNFOLD_MS = 650;         // a held column unfolds into a horizontal readout this fast
  const FOLD_MS = 420;           // and snaps back into its column this fast once let go
  const STAGGER = 0.45;          // glyphs leave one after another: 0 = all at once
  const LET_GO_MS = 350;         // grace before a hold ends, so the mouse can travel to the readout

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
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const lerp = (a, b, t) => a + (b - a) * t;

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
      zoom: 0,                   // 0 = a column in the rain, 1 = fully unfolded into the readout
      readout: null,             // where each glyph sits in the horizontal readout (cached per screen size)
      awaySince: 0,              // when the pointer left this held drop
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
      d.zoom = reduceMotion ? (grow ? 1 : 0) : clamp(d.zoom + (grow ? ms / UNFOLD_MS : -ms / FOLD_MS), 0, 1);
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
    const unfolding = [];
    for (const d of edits) {
      if (d.zoom > 0) unfolding.push(d);      // drawn last, on top of everything else
      else drawColumn(d);
    }
    if (!unfolding.length) return;

    // Dim the rain behind the readout so the eye goes to it.
    ctx.globalAlpha = 0.6 * Math.max(...unfolding.map((d) => easeInOut(d.zoom)));
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
    for (const d of unfolding) drawUnfolded(d);
    ctx.font = `${fontSize}px ${FONT}`;
  }

  function drawColumn(d) {
    const x = columnX(d.col);
    const written = Math.min(Math.floor(d.head), d.cells.length - 1);
    for (let i = 0; i <= written; i++) {
      const look = glyphLook(d, i, written, 0);
      if (look) drawGlyph(look.ch, x, rowY(d.top + i), look.color, look.alpha, look.glow);
    }
  }

  /**
   * How glyph i of an edit drop looks right now, or null when it's invisible. {@code relight}
   * (0..1) is how far it has unfolded: it steadies the glyph and brings back a fading one.
   */
  function glyphLook(d, i, written, relight) {
    const cell = d.cells[i];
    if (!cell.ch) return null;

    let fade = 1;
    if (d.doneAt) {
      const start = d.doneAt + HOLD_MS + i * CASCADE_MS;
      fade = clamp(1 - (d.clock - start) / FADE_MS, 0, 1);
    }
    fade += (1 - fade) * relight;            // a fading column lights back up while it's held
    if (fade <= 0) return null;

    const steady = d === held || relight > 0;   // no flicker while someone is reading it
    const decoding = d.clock - d.litAt[i] < DECODE_MS;
    const glitching = i === d.glitch && d.clock < d.glitchUntil;
    const ch = !steady && !reduceMotion && (decoding || glitching) ? randomGlyph() : cell.ch;

    if (!d.doneAt && i === written && relight < 0.5) return { ch, color: HEAD, alpha: fade, glow: true };
    if (cell.kind === 'size') {
      // The byte count lands last and glows brightest, then fades with the column.
      return { ch, color: fade > 0.6 ? HEAD : shade(fade), alpha: 1, glow: fade > 0.3 };
    }
    const nearHead = !d.doneAt && written - i <= 2 && relight === 0 ? 0.15 : 0;
    const boost = d === held ? 0.15 : 0;
    const botDim = d.edit.bot ? 0.72 : 1;
    return { ch, color: shade(Math.min(1, (cell.level + nearHead + boost) * botDim) * fade), alpha: 1, glow: false };
  }

  /**
   * Lays an edit out horizontally in the middle of the screen: the title on top, wrapped by word,
   * then "@editor · TYPE · ±bytes" a little smaller underneath. Returns each glyph's spot, and the
   * panel around them. Cached until the screen changes size.
   */
  function readoutLayout(d) {
    if (d.readout && d.readout.W === W && d.readout.H === H) return d.readout;
    const cells = d.cells;
    const n = cells.length;
    const split = cells.findIndex((c) => c.kind !== 'title');   // the separator after the title
    ctx.font = `${fontSize}px ${FONT}`;                         // drawUnfolded changes it per glyph
    const advance = ctx.measureText('M').width / fontSize;      // monospace: every glyph this wide

    // Title words, then the editor/type/size tokens with their separators.
    const words = [];
    let word = [];
    for (let i = 0; i < split; i++) {
      if (cells[i].ch) word.push(i);
      else if (word.length) { words.push(word); word = []; }
    }
    if (word.length) words.push(word);
    const tokens = [];
    let token = [];
    for (let i = split + 1; i < n; i++) {
      if (cells[i].kind === 'gap') { tokens.push(token, i); token = []; }
      else token.push(i);
    }
    tokens.push(token);

    let titleScale = W < 600 ? 1.7 : 2.3;
    let titleLines, metaLines;
    for (;;) {
      const metaScale = titleScale * 0.8;
      const titleMax = Math.max(6, Math.floor((W * 0.84) / (advance * fontSize * titleScale)));
      const metaMax = Math.max(6, Math.floor((W * 0.84) / (advance * fontSize * metaScale)));
      titleLines = wrapWords(words, titleMax);
      metaLines = wrapTokens(tokens, metaMax);
      if (titleLines.length <= 4 || titleScale <= 1.1) break;
      titleScale -= 0.1;
    }

    const pos = new Array(n).fill(null);
    const titleSize = fontSize * titleScale;
    const metaSize = titleSize * 0.8;
    const titleLineH = titleSize * 1.3;
    const metaLineH = metaSize * 1.35;
    const gap = titleSize * 0.55;
    const blockH = titleLines.length * titleLineH + gap + metaLines.length * metaLineH;
    let y = (H - blockH) / 2;
    let left = W;
    let right = 0;

    const place = (lines, size, lineH) => {
      const slotW = advance * size;
      for (const line of lines) {
        const width = line.reduce((sum, e) => sum + e.w, 0) * slotW;
        let x = (W - width) / 2;
        left = Math.min(left, x);
        right = Math.max(right, x + width);
        for (const e of line) {
          if (e.i >= 0) pos[e.i] = { x: x + (e.w * slotW) / 2, y, size };
          x += e.w * slotW;
        }
        y += lineH;
      }
    };
    place(titleLines, titleSize, titleLineH);
    // The separator between title and editor has no place in the readout: it fades where the title ends.
    if (split >= 0 && split < n) {
      const lastTitle = pos[titleLines.length ? titleLines[titleLines.length - 1].filter((e) => e.i >= 0).pop().i : 0];
      pos[split] = lastTitle ? { x: lastTitle.x, y: lastTitle.y, size: titleSize, hide: true } : null;
    }
    y += gap;
    place(metaLines, metaSize, metaLineH);

    const padX = titleSize * 0.9;
    const padY = titleSize * 0.7;
    const panelW = Math.max(right - left + 2 * padX, Math.min(W - 16, 320));
    const rect = { x: (W - panelW) / 2, y: (H - blockH) / 2 - padY, w: panelW, h: blockH + 2 * padY };
    d.readout = { W, H, pos, rect };
    return d.readout;
  }

  /** Greedy word wrap; a word longer than a line is split. Entries are {i: cell index or -1 for a space, w: slots}. */
  function wrapWords(words, max) {
    const lines = [];
    let line = [];
    let len = 0;
    for (const whole of words) {
      for (let k = 0; k < whole.length; k += max) {
        const piece = whole.slice(k, k + max);
        if (len && len + 1 + piece.length > max) { lines.push(line); line = []; len = 0; }
        if (len) { line.push({ i: -1, w: 1 }); len += 1; }
        for (const i of piece) line.push({ i, w: 1 });
        len += piece.length;
      }
    }
    if (line.length) lines.push(line);
    return lines;
  }

  /** Like wrapWords, for "@editor · TYPE · +42": separators take three slots and end a line when it wraps. */
  function wrapTokens(tokens, max) {
    const lines = [];
    let line = [];
    let len = 0;
    for (const t of tokens) {
      if (typeof t === 'number') { line.push({ i: t, w: 3 }); len += 3; continue; }
      const piece = t.slice(0, max);
      if (len && len + piece.length > max) { lines.push(line); line = []; len = 0; }
      for (const i of piece) line.push({ i, w: 1 });
      len += piece.length;
    }
    if (line.length) lines.push(line);
    return lines;
  }

  /**
   * Draws a held column unfolding into the readout: each glyph leaves the column in turn, swings
   * across and grows into its place. Letting go plays it backwards, into a column that's moving again.
   */
  function drawUnfolded(d) {
    const layoutNow = readoutLayout(d);
    const n = d.cells.length;
    const written = Math.min(Math.floor(d.head), n - 1);
    const panel = easeInOut(d.zoom);
    const r = layoutNow.rect;

    // The panel grows out from its centre.
    const pw = r.w * (0.6 + 0.4 * panel);
    const ph = r.h * (0.6 + 0.4 * panel);
    const px = r.x + (r.w - pw) / 2;
    const py = r.y + (r.h - ph) / 2;
    ctx.globalAlpha = Math.min(1, panel * 1.4);
    ctx.fillStyle = '#000';
    ctx.fillRect(px, py, pw, ph);
    ctx.globalAlpha = panel;
    ctx.strokeStyle = GLOW;
    ctx.lineWidth = 1;
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 16;
    ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;

    const fromX = columnX(d.col);
    for (let i = 0; i < n; i++) {
      const to = layoutNow.pos[i];
      if (!to) continue;
      const local = reduceMotion ? d.zoom : clamp(d.zoom * (1 + STAGGER) - STAGGER * (i / n), 0, 1);
      const t = easeInOut(local);
      const look = glyphLook(d, i, written, t);
      if (!look) continue;

      let alpha = look.alpha;
      let x, y, size;
      if (i > written) {
        // Not written yet: the rest of the edit fades in where it belongs.
        if (t <= 0) continue;
        alpha *= t;
        x = to.x; y = to.y; size = to.size;
      }
      else {
        // x eases out and y eases in-out, so each glyph swings across in a curve.
        x = lerp(fromX, to.x, easeOut(local));
        y = lerp(rowY(d.top + i), to.y, t);
        size = lerp(fontSize, to.size, t);
      }
      if (to.hide) alpha *= 1 - t;
      if (alpha <= 0.01) continue;
      ctx.font = `${size.toFixed(1)}px ${FONT}`;
      drawGlyph(look.ch, x, y, look.color, alpha, look.glow);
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

  /** Is (x, y) on this drop: near its column, or on its readout panel while that's showing? */
  function isOver(d, x, y) {
    const r = d.readout && d.zoom > 0 ? d.readout.rect : null;
    if (r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return true;
    const row = Math.floor(y / rowH);
    const written = Math.min(Math.floor(d.head), d.cells.length - 1);
    return Math.abs(x - columnX(d.col)) <= colW && row >= d.top - 1 && row <= d.top + written + 1;
  }

  /** Hovering a column holds it; leaving both the column and its readout for a moment lets it go. */
  function updateHold(now) {
    if (!entered) {
      held = null;
      return;
    }
    if (held && !pinned) {
      if (pointer && isOver(held, pointer.x, pointer.y)) held.awaySince = 0;
      else if (!held.awaySince) held.awaySince = now;
      else if (now - held.awaySince > LET_GO_MS) {
        released = held;
        held = null;
      }
    }
    if (!pointer) {
      released = null;
      return;
    }
    const under = dropAt(pointer.x, pointer.y);
    if (under !== released) released = null;
    if (!held && under && under !== released) {
      held = under;
      held.awaySince = 0;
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
    updateHold(now);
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
      if (d) d.awaySince = 0;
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
