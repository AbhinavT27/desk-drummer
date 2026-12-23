// show.js: full-screen "show mode" and the sound-fingerprint drawings.
// Draws on a canvas: a ring sequencer of the loop, one fingerprint "flower" per object,
// the live tap's fingerprint flying to the object it matched, and a burst on every hit.

export const DRUM_COLORS = ['#ff6b57', '#ffa630', '#6cb8ff', '#ff5fa2', '#5ce1b9', '#c79bff'];
export const DRUM_WORDS = ['KICK', 'SNARE', 'HAT', 'CLAP', 'TOM', 'CRASH'];
const MEL = 20; // fingerprint bands drawn (the first 20 feature values)

// Draw a closed, smooth radial shape from fingerprint values (mean-removed log-mel bands).
export function drawFlower(g, values, cx, cy, r, color, { alpha = 1, fill = true, width = 2 } = {}) {
  if (!values) return;
  const n = Math.min(MEL, values.length);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const v = Math.max(-6, Math.min(6, values[i]));
    const rr = r * (0.28 + 0.72 * ((v + 6) / 12));
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  g.save();
  g.globalAlpha = alpha;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    if (i === 0) g.moveTo(p1[0], p1[1]);
    // Catmull-Rom to Bezier
    g.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
  g.closePath();
  if (fill) { g.fillStyle = color; g.globalAlpha = alpha * 0.28; g.fill(); g.globalAlpha = alpha; }
  g.strokeStyle = color; g.lineWidth = width; g.stroke();
  g.restore();
}

// Average fingerprint per object from a classifier's teach taps.
export function fingerprints(clf) {
  const out = {};
  if (!clf) return out;
  for (const lab of clf.labels) {
    const ex = clf.examples.filter((e) => e.label === lab);
    const avg = new Float64Array(MEL);
    for (const e of ex) for (let i = 0; i < MEL; i++) avg[i] += e.f[i] / ex.length;
    out[lab] = avg;
  }
  return out;
}

export class Show {
  constructor(canvas, api) {
    this.cv = canvas;
    this.api = api; // { state(), objects(), clf(), analyser(), chord(), stepPos(), latency() }
    this.open = false;
    this.particles = [];
    this.rings = [];
    this.words = [];
    this.flyers = [];
    this.glow = {};
    this.shake = 0;
    this.pulse = 0;
    this.scope = null;
    this.raf = null;
    this._frame = this._frame.bind(this);
  }

  start() { this.open = true; if (!this.raf) this.raf = requestAnimationFrame(this._frame); }
  stop() { this.open = false; if (this.raf) cancelAnimationFrame(this.raf); this.raf = null; }

  // Where each object's flower sits.
  layout(w, h) {
    const objs = this.api.objects();
    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) * 0.36;
    const inner = R * 0.62;
    const pos = {};
    objs.forEach((o, i) => {
      const a = (i / objs.length) * Math.PI * 2 - Math.PI / 2;
      pos[o.id] = { x: cx + Math.cos(a) * inner, y: cy + Math.sin(a) * inner, a };
    });
    return { cx, cy, R, inner, pos, flowerR: Math.max(26, Math.min(70, R * (objs.length > 4 ? 0.2 : 0.26))) };
  }

  // A drum sounded (live tap or loop). objectId optional.
  hit(drum, vel = 0.8, { objectId = null, live = false } = {}) {
    if (!this.open) return;
    const { width: w, height: h } = this._size();
    const L = this.layout(w, h);
    const p = objectId && L.pos[objectId] ? L.pos[objectId] : { x: L.cx, y: L.cy };
    const color = DRUM_COLORS[drum] || '#fff';
    const n = Math.round((live ? 34 : 14) * (0.5 + vel));
    for (let i = 0; i < n && this.particles.length < 500; i++) {
      const a = Math.random() * Math.PI * 2, sp = (live ? 3 : 1.6) * (0.4 + Math.random()) * (0.6 + vel);
      this.particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, color, size: 2 + Math.random() * 3 });
    }
    this.rings.push({ x: p.x, y: p.y, r: 10, life: 1, color, w: live ? 6 : 3 });
    if (objectId) this.glow[objectId] = 1;
    if (drum === 0) this.shake = Math.max(this.shake, 10 * vel);
    if (drum === 0 || drum === 5) this.pulse = 1;
    if (live) this.words.push({ text: DRUM_WORDS[drum], color, life: 1 });
  }

  // A live tap was classified: show its fingerprint flying to the object it matched.
  tap(features, result) {
    if (!this.open || !features || !result) return;
    this.flyers.push({ values: Array.from(features).slice(0, MEL), target: result.unknown ? null : result.label, conf: result.confidence, t: 0 });
    if (this.flyers.length > 6) this.flyers.shift();
  }

  _size() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.cv.clientWidth || window.innerWidth, h = this.cv.clientHeight || window.innerHeight;
    if (this.cv.width !== Math.round(w * dpr) || this.cv.height !== Math.round(h * dpr)) { this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr); }
    return { width: w, height: h, dpr };
  }

  _frame() {
    if (!this.open) return;
    this.raf = requestAnimationFrame(this._frame);
    const { width: w, height: h, dpr } = this._size();
    const g = this.cv.getContext('2d');
    const st = this.api.state();
    const L = this.layout(w, h);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sx = (Math.random() - 0.5) * this.shake, sy = (Math.random() - 0.5) * this.shake;
    this.shake *= 0.85; this.pulse *= 0.9;

    // background
    const bg = g.createRadialGradient(L.cx, L.cy, 10, L.cx, L.cy, Math.max(w, h) * 0.75);
    bg.addColorStop(0, `rgba(${36 + 60 * this.pulse | 0}, ${56 + 20 * this.pulse | 0}, 107, 1)`);
    bg.addColorStop(1, '#0b1226');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.translate(sx, sy);

    // ring sequencer: 64 steps round the circle, a dot per hit
    const pat = st.pattern;
    const pos = this.api.stepPos();
    for (let s = 0; s < 64; s++) {
      const a = (s / 64) * Math.PI * 2 - Math.PI / 2;
      const rr = L.R + (s % 16 === 0 ? 10 : s % 4 === 0 ? 5 : 0);
      g.fillStyle = s % 16 === 0 ? 'rgba(255,244,224,.55)' : 'rgba(168,179,207,.25)';
      g.beginPath(); g.arc(L.cx + Math.cos(a) * rr, L.cy + Math.sin(a) * rr, s % 4 === 0 ? 2.5 : 1.5, 0, Math.PI * 2); g.fill();
    }
    pat.layers.forEach((layer) => {
      if (layer.muted) return;
      for (const hit of layer.hits) {
        const a = (hit.step / 64) * Math.PI * 2 - Math.PI / 2;
        const rr = L.R + 18 + hit.drum * 9;
        const lit = pos >= 0 && Math.floor(pos) % 64 === hit.step;
        g.fillStyle = DRUM_COLORS[hit.drum];
        g.globalAlpha = lit ? 1 : 0.75;
        g.beginPath(); g.arc(L.cx + Math.cos(a) * rr, L.cy + Math.sin(a) * rr, lit ? 6 : 3.5, 0, Math.PI * 2); g.fill();
        g.globalAlpha = 1;
      }
    });
    if (pos >= 0) {
      const a = ((pos % 64) / 64) * Math.PI * 2 - Math.PI / 2;
      g.strokeStyle = 'rgba(255,244,224,.8)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(L.cx + Math.cos(a) * (L.R - 14), L.cy + Math.sin(a) * (L.R - 14)); g.lineTo(L.cx + Math.cos(a) * (L.R + 70), L.cy + Math.sin(a) * (L.R + 70)); g.stroke();
    }

    // fingerprints of each object
    const fps = fingerprints(this.api.clf());
    for (const o of this.api.objects()) {
      const p = L.pos[o.id];
      const glow = this.glow[o.id] || 0;
      this.glow[o.id] = glow * 0.9;
      const color = DRUM_COLORS[o.drum];
      const r = L.flowerR * (1 + glow * 0.25);
      if (glow > 0.05) { g.save(); g.shadowColor = color; g.shadowBlur = 40 * glow; drawFlower(g, fps[o.id], p.x, p.y, r, color, { width: 3 }); g.restore(); }
      if (fps[o.id]) drawFlower(g, fps[o.id], p.x, p.y, r, color, { alpha: 0.85 + glow * 0.15 });
      else { g.strokeStyle = color; g.setLineDash([4, 6]); g.beginPath(); g.arc(p.x, p.y, r * 0.6, 0, Math.PI * 2); g.stroke(); g.setLineDash([]); }
      g.fillStyle = '#fff4e0'; g.font = '600 15px system-ui'; g.textAlign = 'center';
      g.fillText(o.name, p.x, p.y + r + 20);
      g.fillStyle = color; g.font = '600 12px system-ui';
      g.fillText(DRUM_WORDS[o.drum], p.x, p.y + r + 36);
    }

    // live taps: fingerprint appears in the middle and flies to its match
    for (const f of this.flyers) {
      f.t += 1 / 22;
      const t = Math.min(1, f.t);
      const ease = t < 0.35 ? 0 : (t - 0.35) / 0.65;
      const e = 1 - (1 - ease) ** 3;
      const target = f.target && L.pos[f.target] ? L.pos[f.target] : { x: L.cx, y: L.cy - L.R * 0.15 };
      const x = L.cx + (target.x - L.cx) * e, y = L.cy + (target.y - L.cy) * e;
      const r = L.flowerR * (1.6 - 0.6 * e);
      const obj = this.api.objects().find((o) => o.id === f.target);
      const color = obj ? DRUM_COLORS[obj.drum] : '#a8b3cf';
      drawFlower(g, f.values, x, y, r, color, { alpha: 1 - t * 0.7, width: 2.5 });
      if (t < 0.5 && obj) {
        g.fillStyle = '#fff4e0'; g.font = '600 14px system-ui'; g.textAlign = 'center';
        g.globalAlpha = 1 - t * 2;
        g.fillText(`${obj.name} · ${Math.round(f.conf * 100)}%`, L.cx, L.cy + L.flowerR * 2);
        g.globalAlpha = 1;
      }
    }
    this.flyers = this.flyers.filter((f) => f.t < 1);

    // bursts
    for (const r of this.rings) {
      r.r += 7 + r.w; r.life -= 0.035;
      g.strokeStyle = r.color; g.globalAlpha = Math.max(0, r.life); g.lineWidth = r.w * r.life;
      g.beginPath(); g.arc(r.x, r.y, r.r, 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const p of this.particles) {
      p.x += p.vx; p.y += p.vy; p.vx *= 0.97; p.vy = p.vy * 0.97 + 0.04; p.life -= 0.02;
      g.fillStyle = p.color; g.globalAlpha = Math.max(0, p.life);
      g.fillRect(p.x, p.y, p.size, p.size);
    }
    g.globalAlpha = 1;
    this.particles = this.particles.filter((p) => p.life > 0);

    // big drum word for live taps
    for (const wd of this.words) {
      wd.life -= 0.04;
      const s = 1 + (1 - wd.life) * 0.4;
      g.save(); g.translate(L.cx, L.cy); g.scale(s, s);
      g.globalAlpha = Math.max(0, wd.life); g.fillStyle = wd.color; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `800 ${Math.round(Math.min(w, h) * 0.09)}px system-ui`;
      g.fillText(wd.text, 0, 0);
      g.restore();
    }
    this.words = this.words.filter((wd) => wd.life > 0).slice(-3);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // live input scope along the bottom
    const an = this.api.analyser();
    if (an) {
      if (!this.scope || this.scope.length !== an.fftSize) this.scope = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(this.scope);
      g.strokeStyle = 'rgba(92,225,185,.7)'; g.lineWidth = 1.5; g.beginPath();
      const y0 = h - 50;
      for (let i = 0; i < this.scope.length; i++) {
        const x = (i / (this.scope.length - 1)) * w, y = y0 - Math.max(-1, Math.min(1, this.scope[i] * 4)) * 34;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    }

    // corner labels
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = '#fff4e0'; g.font = '800 22px system-ui'; g.fillText('Desk Drummer', 24, 40);
    g.fillStyle = '#a8b3cf'; g.font = '14px system-ui';
    const chord = this.api.chord();
    g.fillText(`${st.pattern.bpm} BPM · ${this.api.kitName()} kit${chord ? ` · band: ${chord}` : ''}`, 24, 62);
    const lat = this.api.latency();
    g.textAlign = 'right';
    if (lat) g.fillText(`latency ≈ ${lat} ms`, w - 24, 40);
    g.fillText('Esc to exit · Space play · R record', w - 24, h - 16);
  }
}
