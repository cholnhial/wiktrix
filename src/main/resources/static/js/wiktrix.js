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
  const SCROLL_PAUSE_MS = 1200;  // a line too long for the readout waits this long, then scrolls
  const SCROLL_SPEED = 0.06;     // px per ms
  const MARQUEE_GAP = '   ·   '; // between the end of a scrolling line and its next lap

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

    const sizeText = sizeLabel(edit);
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

  function sizeLabel(edit) {
    const size = edit.sizeChange | 0;
    return (size > 0 ? '+' : size < 0 ? '-' : '') + Math.abs(size);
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
      scrollMs: 0,               // how long the readout has been fully open, for scrolling long lines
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
      if (d.zoom === 1) d.scrollMs += ms;  // long lines scroll only once the readout is fully open
      else if (d.zoom === 0) d.scrollMs = 0;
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

  function drawEdits(now) {
    const unfolding = [];
    for (const d of edits) {
      if (d.zoom > 0) unfolding.push(d);      // drawn last, on top of everything else
      else drawColumn(d);
    }
    if (guideOn && !guided) drawBeacon(now);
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
   * Lays an edit out horizontally in the middle of the screen, in full: the title on top, then
   * "@editor · TYPE · ±bytes" a little smaller underneath. A line too wide for the screen becomes a
   * marquee. Also works out where each column glyph lands. Cached until the screen changes size.
   */
  function readoutLayout(d) {
    if (d.readout && d.readout.W === W && d.readout.H === H) return d.readout;
    const e = d.edit;
    const dim = e.bot ? 0.72 : 1;
    const seg = (text, level, glow = false) => ({ text, color: level >= 1 ? HEAD : shade(level * dim), glow });
    const sep = () => seg(' ' + SEPARATOR + ' ', 0.45);

    const meta = [seg('@' + (e.user || 'anonymous'), 0.72), sep(), seg((e.type || 'edit').toUpperCase(), 0.62)];
    if (e.bot) meta.push(sep(), seg('BOT', 0.62));
    meta.push(sep(), seg(sizeLabel(e), 1, true));

    const titleSize = fontSize * (W < 600 ? 1.7 : 2.3);
    const maxW = W * 0.84;
    const title = measureLine([seg((e.title || '').trim(), 0.8)], titleSize, maxW);
    const info = measureLine(meta, titleSize * 0.8, maxW);
    ctx.font = `${fontSize}px ${FONT}`;

    const titleH = titleSize * 1.3;
    const gap = titleSize * 0.55;
    const blockH = titleH + gap + info.size * 1.35;
    title.y = (H - blockH) / 2;
    info.y = title.y + titleH + gap;

    // Which character each column glyph flies to. The column may have cut the title or editor
    // short; a cut glyph flies to the character it stood in for.
    const cells = d.cells;
    const split = cells.findIndex((c) => c.kind !== 'title');
    const targets = new Array(cells.length).fill(null);
    for (let i = 0; i < split; i++) targets[i] = { line: title, k: Math.min(i, title.chars.length - 1) };
    if (split >= 0 && title.chars.length) targets[split] = { line: title, k: title.chars.length - 1, hide: true };
    let part = 0;
    let k = 0;
    for (let i = split + 1; i < cells.length; i++) {
      if (cells[i].kind === 'gap') {
        part++;                                         // the separator segment
        targets[i] = { line: info, k: info.starts[part] + 1 };
        part++;
        k = 0;
      }
      else {
        const length = Array.from(meta[part].text).length;
        targets[i] = { line: info, k: info.starts[part] + Math.min(k++, length - 1) };
      }
    }

    const padX = titleSize * 0.9;
    const padY = titleSize * 0.7;
    const panelW = Math.max(Math.max(title.viewW, info.viewW) + 2 * padX, Math.min(W - 16, 320));
    const rect = { x: (W - panelW) / 2, y: title.y - padY, w: panelW, h: blockH + 2 * padY };
    d.readout = { W, H, title, info, targets, rect };
    return d.readout;
  }

  /** Measures one readout line: where every character's centre falls, and whether it must scroll. */
  function measureLine(segs, size, maxW) {
    ctx.font = `${size}px ${FONT}`;
    const chars = [];
    const centres = [];
    const starts = [];
    const segX = [];
    let text = '';
    for (const sg of segs) {
      starts.push(chars.length);
      segX.push(ctx.measureText(text).width);
      for (const ch of Array.from(sg.text)) {
        const before = ctx.measureText(text).width;
        text += ch;
        centres.push((before + ctx.measureText(text).width) / 2);
        chars.push(ch);
      }
    }
    const width = ctx.measureText(text).width;
    const scrolls = width > maxW;
    const viewW = scrolls ? maxW : width;
    return {
      segs, size, chars, centres, starts, segX, width, scrolls, viewW,
      x0: (W - viewW) / 2,                         // where the text starts when it isn't scrolled
      gapW: ctx.measureText(MARQUEE_GAP).width,
      y: 0,
    };
  }

  /** How far a line has scrolled: a pause to read the start, then a steady loop. */
  function scrollOffset(line, d) {
    if (!line.scrolls || reduceMotion) return 0;
    return (Math.max(0, d.scrollMs - SCROLL_PAUSE_MS) * SCROLL_SPEED) % (line.width + line.gapW);
  }

  /** Draws a whole readout line; a scrolling one is clipped to the panel and loops seamlessly. */
  function drawLine(line, offset, alpha) {
    ctx.save();
    if (line.scrolls) {
      ctx.beginPath();
      ctx.rect(line.x0, line.y - line.size * 0.4, line.viewW, line.size * 1.8);
      ctx.clip();
    }
    ctx.font = `${line.size}px ${FONT}`;
    ctx.textAlign = 'left';
    const laps = line.scrolls ? [0, line.width + line.gapW] : [0];
    for (const lap of laps) {
      const x = line.x0 + lap - offset;
      line.segs.forEach((sg, i) => drawGlyph(sg.text, x + line.segX[i], line.y, sg.color, alpha, sg.glow));
      if (line.scrolls) drawGlyph(MARQUEE_GAP, x + line.width, line.y, shade(0.45), alpha, false);
    }
    ctx.restore();

    if (line.scrolls) {
      // Soft edges: text fades in and out of the box instead of being chopped off.
      const edge = Math.min(28, line.viewW * 0.08);
      for (const [from, to] of [[line.x0, line.x0 + edge], [line.x0 + line.viewW, line.x0 + line.viewW - edge]]) {
        const g = ctx.createLinearGradient(from, 0, to, 0);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = g;
        ctx.fillRect(Math.min(from, to), line.y - line.size * 0.4, edge, line.size * 1.8);
      }
      ctx.globalAlpha = 1;
    }
  }

  /**
   * Draws a held column unfolding into the readout: each glyph leaves the column in turn, swings
   * across and grows into its place, then the full text takes over (scrolling if it's too long).
   * Letting go plays it backwards, into a column that's moving again.
   */
  function drawUnfolded(d) {
    const view = readoutLayout(d);
    const n = d.cells.length;
    const written = Math.min(Math.floor(d.head), n - 1);
    const panel = easeInOut(d.zoom);
    const r = view.rect;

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

    // Near the end of the unfold the real text fades in over the glyphs that flew there.
    const full = clamp((d.zoom - 0.85) / 0.15, 0, 1);
    const offsets = new Map([[view.title, scrollOffset(view.title, d)], [view.info, scrollOffset(view.info, d)]]);

    if (full < 1) {
      const fromX = columnX(d.col);
      for (let i = 0; i < n; i++) {
        const target = view.targets[i];
        if (!target) continue;
        const local = reduceMotion ? d.zoom : clamp(d.zoom * (1 + STAGGER) - STAGGER * (i / n), 0, 1);
        const t = easeInOut(local);
        const look = glyphLook(d, i, written, t);
        if (!look) continue;

        const line = target.line;
        const toX = line.x0 + line.centres[target.k] - offsets.get(line);
        const toY = line.y;
        let alpha = look.alpha * (1 - full);
        let x, y, size;
        if (i > written) {
          // Not written yet: the rest of the edit fades in where it belongs.
          alpha *= t;
          x = toX; y = toY; size = line.size;
        }
        else {
          // x eases out and y eases in-out, so each glyph swings across in a curve.
          x = lerp(fromX, toX, easeOut(local));
          y = lerp(rowY(d.top + i), toY, t);
          size = lerp(fontSize, line.size, t);
        }
        if (target.hide) alpha *= 1 - t;
        // A glyph bound for a part of a scrolling line that's out of view fades as it arrives.
        if (line.scrolls && (toX < line.x0 || toX > line.x0 + line.viewW)) alpha *= 1 - t;
        if (alpha <= 0.01) continue;
        ctx.font = `${size.toFixed(1)}px ${FONT}`;
        drawGlyph(look.ch, x, y, look.color, alpha, look.glow);
      }
    }
    if (full > 0) {
      drawLine(view.title, offsets.get(view.title), full);
      drawLine(view.info, offsets.get(view.info), full);
    }
  }

  // ---------------------------------------------------------------- the beacon

  let beacon = null;             // the edit column whose byte count pulses while Morpheus talks

  const lifeLeft = (d) => (d.doneAt ? lifetime(d) - (d.clock - d.doneAt) : Infinity);

  /** Where a column's byte count is on screen (the middle of what's been written of it). */
  function numberSpot(d) {
    const last = Math.min(Math.floor(d.head), d.cells.length - 1);
    const sizeStart = d.cells.findIndex((c) => c.kind === 'size');
    const mid = sizeStart >= 0 && last >= sizeStart ? (sizeStart + last) / 2 : last;
    return { x: columnX(d.col), y: rowY(d.top + mid) + fontSize / 2 };
  }

  /** Is this spot hidden behind the tip card? */
  function behindGuide({ x, y }) {
    const pad = fontSize * 2;
    const r = guideEl.getBoundingClientRect();
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  /** A soft, pulsing green cloud behind one column's byte count: "hover here". */
  function drawBeacon(now) {
    if (!beacon || !edits.includes(beacon) || beacon.zoom > 0 || lifeLeft(beacon) < 700 || behindGuide(numberSpot(beacon))) {
      // Prefer a finished column with the most life left; otherwise the column closest to finishing.
      // Never one whose number is hidden behind Morpheus himself.
      const onScreen = ({ y }) => y > fontSize * 2 && y < H - fontSize * 3;
      const visible = edits.filter((d) => d.zoom === 0 && onScreen(numberSpot(d)) && !behindGuide(numberSpot(d)));
      const finished = visible.filter((d) => d.doneAt && lifeLeft(d) > 1500);
      const writing = visible.filter((d) => !d.doneAt);
      beacon = finished.sort((a, b) => lifeLeft(b) - lifeLeft(a))[0]
        || writing.sort((a, b) => (b.head / b.cells.length) - (a.head / a.cells.length))[0]
        || null;
    }
    if (!beacon) return;
    const { x, y } = numberSpot(beacon);
    const pulse = reduceMotion ? 0.5 : (Math.sin(now / 320) + 1) / 2;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const radius = fontSize * (2.4 + pulse * 0.9);
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, radius);
    cloud.addColorStop(0, `rgba(0,255,65,${0.3 + 0.2 * pulse})`);
    cloud.addColorStop(0.5, `rgba(0,255,65,${0.1 + 0.08 * pulse})`);
    cloud.addColorStop(1, 'rgba(0,255,65,0)');
    ctx.fillStyle = cloud;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    if (!reduceMotion) {
      // A ring that keeps rippling outwards, like a ping.
      const ping = (now % 1400) / 1400;
      ctx.globalAlpha = (1 - ping) * 0.6;
      ctx.strokeStyle = GLOW;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, fontSize * (0.8 + ping * 3.2), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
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
      guideDone();
    }
  }

  /** Opens the edit's article in the built-in browser, and lets go of the column. */
  function openEdit(d) {
    if (!d.edit.url) return;
    held = null;
    pinned = false;
    released = d;
    pointer = null;
    browser.open(d.edit.url, diffOf(d.edit));
  }

  /** The two revisions either side of an edit, so the browser can show what changed. */
  function diffOf(edit) {
    if (edit.type !== 'edit' || !(edit.oldRevision > 0) || !(edit.newRevision > 0)) return undefined;
    return { from: edit.oldRevision, to: edit.newRevision };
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
    drawEdits(now);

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

  const QUIET_MS = 10000;        // a narrow channel can go a while between edits: say so

  let source = null;
  let receiving = false;
  let retry = 0;
  let quiet = 0;

  function connect() {
    clearTimeout(retry);
    clearTimeout(quiet);
    receiving = false;
    signal(channel === 'all' ? 'CONNECTING TO WIKIPEDIA' : 'TUNING TO ' + channelLabel(channel));
    quiet = setTimeout(() => entered && !receiving && signal('QUIET CHANNEL. LISTENING'), QUIET_MS);
    source = new EventSource('edits?wiki=enwiki&channel=' + encodeURIComponent(channel));
    source.onmessage = (event) => {
      if (!receiving) {
        receiving = true;
        clearTimeout(quiet);
        signal(null);
        if (!guideScheduled) {             // first edit of this visit: Morpheus drops by once the rain fills in
          guideScheduled = true;
          scheduleGuide(GUIDE_FIRST_MS);
        }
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
    clearTimeout(quiet);
    if (source) source.close();   // the server sees its next write fail and hangs up on Wikipedia
    source = null;
    receiving = false;
  }

  // ---------------------------------------------------------------- channels

  const CHANNEL_PARAM = 'channel';
  const GROUP_NAMES = { TOPICS: 'TOPICS', REGIONS: 'REGIONS', SIGNALS: 'SIGNALS' };

  const channelEl = document.getElementById('channel');
  const channelButton = channelEl.querySelector('.channel-btn');
  const channelName = channelEl.querySelector('.channel-name');
  const channelList = document.getElementById('channel-list');
  let channels = [];             // [{id, label, group}] from the server, in menu order
  let channel = 'all';
  let channelActive = -1;        // index into channels of the keyboard-highlighted option
  let swallowClick = false;      // the click that closed the menu shouldn't also open an edit

  function channelLabel(id) {
    const found = channels.find((c) => c.id === id);
    return found ? found.label : 'ALL EDITS';
  }

  function menuOpen() {
    return !channelList.hidden;
  }

  function buildChannels(list) {
    channels = list;
    channelList.textContent = '';
    let group = null;
    list.forEach((c) => {
      if (c.group !== group && GROUP_NAMES[c.group]) {
        const head = document.createElement('li');
        head.className = 'channel-group';
        head.setAttribute('role', 'presentation');
        head.textContent = GROUP_NAMES[c.group];
        channelList.append(head);
      }
      group = c.group;
      const option = document.createElement('li');
      option.id = 'ch-' + c.id;
      option.className = 'channel-option';
      option.setAttribute('role', 'option');
      option.dataset.id = c.id;
      option.textContent = c.label;
      channelList.append(option);
    });

    const asked = new URLSearchParams(location.search).get(CHANNEL_PARAM);
    if (asked && channels.some((c) => c.id === asked)) channel = asked;
    else if (asked) writeChannelParam('all');         // an old or mistyped link: fall back to everything
    renderChannel();
    channelEl.hidden = false;
  }

  function renderChannel() {
    channelName.textContent = channelLabel(channel);
    for (const option of channelList.querySelectorAll('[role="option"]')) {
      option.setAttribute('aria-selected', String(option.dataset.id === channel));
    }
  }

  function writeChannelParam(id) {
    const url = new URL(location.href);
    if (id === 'all') url.searchParams.delete(CHANNEL_PARAM);
    else url.searchParams.set(CHANNEL_PARAM, id);
    history.replaceState(history.state, '', url);
  }

  function selectChannel(id) {
    closeMenu(true);
    if (id === channel) return;
    channel = id;
    renderChannel();
    writeChannelParam(id);
    if (!entered) return;
    disconnect();
    pending.length = 0;          // what's already falling drains away; the new channel falls in behind it
    connect();
  }

  function highlight(index) {
    channelActive = clamp(index, 0, channels.length - 1);
    const option = document.getElementById('ch-' + channels[channelActive].id);
    for (const o of channelList.querySelectorAll('.active')) o.classList.remove('active');
    option.classList.add('active');
    channelList.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function openMenu() {
    if (menuOpen()) return;
    channelList.hidden = false;
    channelEl.classList.add('open');
    channelButton.setAttribute('aria-expanded', 'true');
    highlight(Math.max(0, channels.findIndex((c) => c.id === channel)));
    channelList.focus({ preventScroll: true });
  }

  function closeMenu(refocus) {
    if (!menuOpen()) return;
    channelList.hidden = true;
    channelEl.classList.remove('open');
    channelButton.setAttribute('aria-expanded', 'false');
    channelList.removeAttribute('aria-activedescendant');
    if (refocus) channelButton.focus({ preventScroll: true });
  }

  channelButton.addEventListener('click', () => (menuOpen() ? closeMenu(true) : openMenu()));
  channelButton.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
    }
  });

  channelList.addEventListener('click', (event) => {
    const option = event.target.closest('[role="option"]');
    if (option) selectChannel(option.dataset.id);
  });
  channelList.addEventListener('pointermove', (event) => {
    const option = event.target.closest('[role="option"]');
    if (option) highlight(channels.findIndex((c) => c.id === option.dataset.id));
  });
  channelList.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowDown': highlight(channelActive + 1); break;
      case 'ArrowUp': highlight(channelActive - 1); break;
      case 'Home': highlight(0); break;
      case 'End': highlight(channels.length - 1); break;
      case 'Enter':
      case ' ': selectChannel(channels[channelActive].id); break;
      case 'Escape': closeMenu(true); break;
      case 'Tab': closeMenu(false); return;   // let focus move on
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();    // keep Esc from leaving the Wiktrix
  });

  // A press anywhere else closes the menu, and only closes it.
  document.addEventListener('pointerdown', (event) => {
    if (!menuOpen() || channelEl.contains(event.target)) return;
    closeMenu(false);
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 400);
  }, true);

  fetch('channels')
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then(buildChannels)
    .catch(() => { /* no menu: the rain stays on every edit */ });

  // ---------------------------------------------------------------- soundtrack

  const SOUND_KEY = 'wiktrix.sound';
  const audio = document.getElementById('soundtrack');
  const soundButton = document.getElementById('sound');
  let soundOn = readSound();     // off unless the visitor turned it on
  let fading = 0;

  function readSound() {
    try { return localStorage.getItem(SOUND_KEY) === '1'; }
    catch (ignored) { return false; }
  }

  function toggleSound() {
    soundOn = !soundOn;
    try { localStorage.setItem(SOUND_KEY, soundOn ? '1' : '0'); }
    catch (ignored) { /* private mode: it just won't be remembered */ }
    soundButton.setAttribute('aria-pressed', String(soundOn));
    if (soundOn) {
      audio.preload = 'auto';
      if (entered) startMusic(800);
    }
    else {
      fadeAudio(0, 400, () => audio.pause());
    }
  }

  function startMusic(ms) {
    clearInterval(fading);
    if (audio.paused) audio.volume = 0;
    audio.play().then(() => fadeAudio(0.8, ms)).catch(() => {});   // no sound is fine
  }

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

  // ---------------------------------------------------------------- Morpheus, the guide

  const GUIDE_FIRST_MS = 4000;   // after the first edit arrives
  const GUIDE_STAY_MS = 6000;    // after he finishes talking
  const GUIDE_AGAIN_MS = 10000;  // between visits: he keeps nagging until the visitor holds a column
  const GUIDED_KEY = 'wiktrix.guided';

  const guideEl = document.getElementById('morpheus');
  const guideText = document.getElementById('morpheus-text');
  const guideSr = document.getElementById('morpheus-sr');
  const touchOnly = matchMedia('(hover: none)').matches;
  const GUIDE_LINES = [
    'Hover over the number at the end of a falling column. It holds still and unfolds so you can read the edit.',
    'You\'re only watching the code. Hover over a column\'s number to hold it and read it.',
    'Every column is a live edit. Hover over its number to hold it and read the message.',
  ].map((line) => (touchOnly ? line.replace(/Hover over/g, 'Tap') : line));

  let guided = readGuided();     // has the visitor held a column this session?
  let guideOn = false;
  let guideScheduled = false;
  let guideTimer = 0;
  let guideTyping = 0;
  let guideLine = 0;

  function readGuided() {
    try { return sessionStorage.getItem(GUIDED_KEY) === '1'; }
    catch (ignored) { return false; }
  }

  function scheduleGuide(ms) {
    clearTimeout(guideTimer);
    if (!guided) guideTimer = setTimeout(showGuide, ms);
  }

  function showGuide() {
    if (!entered || guided || browser.isOpen()) return;
    guideOn = true;
    guideEl.classList.add('shown');
    say(GUIDE_LINES[guideLine++ % GUIDE_LINES.length], () => {
      guideTimer = setTimeout(() => {
        hideGuide();
        scheduleGuide(GUIDE_AGAIN_MS);
      }, GUIDE_STAY_MS);
    });
  }

  /** Types a line out while his mouth moves; calls {@code done} when he stops talking. */
  function say(text, done) {
    clearInterval(guideTyping);
    guideSr.textContent = text;
    if (reduceMotion) {
      guideText.textContent = text;
      if (done) done();
      return;
    }
    let shown = 0;
    guideText.textContent = '';
    guideEl.classList.add('speaking');
    guideTyping = setInterval(() => {
      guideText.textContent = text.slice(0, ++shown);
      if (shown >= text.length) {
        clearInterval(guideTyping);
        guideEl.classList.remove('speaking');
        if (done) done();
      }
    }, 45);
  }

  function hideGuide() {
    guideOn = false;
    beacon = null;
    clearInterval(guideTyping);
    guideEl.classList.remove('shown', 'speaking');
  }

  /** The visitor held their first column: job done for this session. */
  function guideDone() {
    if (guided) return;
    guided = true;
    try { sessionStorage.setItem(GUIDED_KEY, '1'); }
    catch (ignored) { /* private mode: he just won't remember */ }
    clearTimeout(guideTimer);
    if (guideOn) {
      say('Now you see it.', () => { guideTimer = setTimeout(hideGuide, 2000); });
    }
  }

  guideEl.querySelector('.tip-close').addEventListener('click', () => {   // closed for now; he still comes back until the first hold
    clearTimeout(guideTimer);
    hideGuide();
    scheduleGuide(GUIDE_AGAIN_MS);
  });

  // ---------------------------------------------------------------- entering and leaving

  const enterButton = document.getElementById('enter');
  const browser = window.wiktrixBrowser;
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

    if (soundOn) startMusic(2500);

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
    hideGuide();
    clearTimeout(guideTimer);
    guideScheduled = false;
    closeMenu(false);
    browser.close();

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
    if (openingLink) {            // a link opening in a new tab drops fullscreen; stay in the rain
      openingLink = false;
      return;
    }
    if (browser.isOpen()) {       // Esc while reading: the browser eats the key, so close the page, not Wiktrix
      browser.close();
      return;
    }
    if (menuOpen()) {             // Esc with the channel menu open: close the menu, not Wiktrix
      closeMenu(true);
      return;
    }
    leave();                      // Esc in fullscreen lands here: the browser eats the key itself
  }

  enterButton.addEventListener('click', enter);
  // Start fetching the soundtrack once the visitor shows interest, and only if they want sound.
  const preloadSound = () => { if (soundOn) audio.preload = 'auto'; };
  enterButton.addEventListener('pointerenter', preloadSound, { once: true });
  enterButton.addEventListener('focus', preloadSound, { once: true });
  soundButton.addEventListener('click', toggleSound);
  soundButton.setAttribute('aria-pressed', String(soundOn));

  browser.onLeave(() => {        // a link is opening in a new tab, which drops fullscreen
    if (!isFullscreen()) return;
    openingLink = true;
    setTimeout(() => { openingLink = false; }, 1500);
  });
  browser.onClose(() => {
    nudgeIdle();
    if (entered) scheduleGuide(GUIDE_AGAIN_MS);
  });

  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (event.key === 'm' || event.key === 'M') {   // on the gate too, so sound can be chosen before entering
      toggleSound();
      return;
    }
    if (!entered) return;
    if (event.key === 'Escape' && menuOpen()) {
      event.preventDefault();
      closeMenu(true);
    }
    else if (event.key === 'Escape' && browser.isOpen()) {
      event.preventDefault();
      browser.close();
    }
    else if (event.key === 'Escape') leave();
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
    if (!entered || swallowClick) return;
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
      if (d) {
        d.awaySince = 0;
        guideDone();
      }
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
