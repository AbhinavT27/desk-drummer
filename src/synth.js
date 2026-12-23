// synth.js: drum kits synthesised from scratch in plain JavaScript. The same code
// renders the live hits (as AudioBuffers) and the WAV export, so what you hear is
// what you download. Deterministic: same input, same samples.

export const DRUMS = ['kick', 'snare', 'hat'];
export const KITS = {
  '808': { name: '808', blurb: 'Boomy kick, tight snare, metal hat' },
  lofi: { name: 'Lo-fi', blurb: 'Crunchy, dusty, a little wobbly' },
  orch: { name: 'Orchestral', blurb: 'Timpani, concert snare, triangle' },
};
export const KIT_IDS = Object.keys(KITS);

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 * 2 - 1; };
}

// RBJ biquad, processes in place.
export function biquad(buf, type, freq, q, sr) {
  const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr;
  const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; }
  else if (type === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; } // bandpass
  a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y; buf[i] = y;
  }
  return buf;
}

const env = (t, decay) => Math.exp(-t / decay);

function kick({ sr, f0, f1, sweep, decay, drive, click }) {
  const len = Math.ceil(sr * decay * 6);
  const out = new Float32Array(len);
  let phase = 0;
  const r = rng(11);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f = f1 + (f0 - f1) * Math.exp(-t / sweep);
    phase += (2 * Math.PI * f) / sr;
    let v = Math.sin(phase) * env(t, decay);
    v += click * r() * env(t, 0.0015);
    out[i] = Math.tanh(v * drive) / Math.tanh(drive);
  }
  return out;
}

function noiseBurst(sr, seconds, decay, seed) {
  const len = Math.ceil(sr * seconds);
  const out = new Float32Array(len);
  const r = rng(seed);
  for (let i = 0; i < len; i++) out[i] = r() * env(i / sr, decay);
  return out;
}

function tones(sr, seconds, partials) {
  const len = Math.ceil(sr * seconds);
  const out = new Float32Array(len);
  for (const [f, amp, decay] of partials) {
    for (let i = 0; i < len; i++) out[i] += amp * Math.sin((2 * Math.PI * f * i) / sr) * env(i / sr, decay);
  }
  return out;
}

function mix(...bufs) {
  const len = Math.max(...bufs.map(([b]) => b.length));
  const out = new Float32Array(len);
  for (const [b, g] of bufs) for (let i = 0; i < b.length; i++) out[i] += b[i] * g;
  return out;
}

function normalize(buf, peak = 0.9) {
  let m = 0;
  for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]));
  if (m > 0) for (let i = 0; i < buf.length; i++) buf[i] *= peak / m;
  // 2 ms fade-out at the very end so the tail never clicks
  const fade = Math.min(buf.length, 96);
  for (let i = 0; i < fade; i++) buf[buf.length - 1 - i] *= i / fade;
  return buf;
}

function crush(buf, levels, hold) {
  let held = 0;
  for (let i = 0; i < buf.length; i++) {
    if (i % hold === 0) held = Math.round(buf[i] * levels) / levels;
    buf[i] = held;
  }
  return buf;
}

function metalHat(sr, decay) {
  // Six detuned square waves, the classic 808 cymbal trick.
  const freqs = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0].map((f) => f * 1.7);
  const len = Math.ceil(sr * decay * 7);
  const out = new Float32Array(len);
  for (const f of freqs) for (let i = 0; i < len; i++) out[i] += Math.sign(Math.sin((2 * Math.PI * f * i) / sr)) / 6;
  biquad(out, 'bandpass', 10000, 1.2, sr);
  biquad(out, 'highpass', 7000, 0.7, sr);
  for (let i = 0; i < len; i++) out[i] *= env(i / sr, decay);
  return out;
}

export function renderDrum(kitId, drum, sr) {
  if (!KITS[kitId]) throw new Error(`unknown kit ${kitId}`);
  if (!DRUMS.includes(drum)) throw new Error(`unknown drum ${drum}`);
  let b;
  if (kitId === '808') {
    if (drum === 'kick') b = kick({ sr, f0: 160, f1: 46, sweep: 0.045, decay: 0.42, drive: 1.6, click: 0.25 });
    if (drum === 'snare') b = mix(
      [tones(sr, 0.4, [[185, 1, 0.07], [330, 0.6, 0.05]]), 0.55],
      [biquad(noiseBurst(sr, 0.4, 0.09, 5), 'highpass', 1800, 0.7, sr), 0.9],
    );
    if (drum === 'hat') b = metalHat(sr, 0.035);
  } else if (kitId === 'lofi') {
    if (drum === 'kick') b = kick({ sr, f0: 115, f1: 52, sweep: 0.03, decay: 0.22, drive: 2.6, click: 0.1 });
    if (drum === 'snare') b = mix(
      [tones(sr, 0.35, [[210, 1, 0.05]]), 0.4],
      [biquad(noiseBurst(sr, 0.35, 0.11, 9), 'bandpass', 2600, 0.8, sr), 1.2],
    );
    if (drum === 'hat') b = biquad(noiseBurst(sr, 0.15, 0.022, 13), 'highpass', 5000, 0.7, sr);
    crush(b, 24, 3);
    biquad(b, 'lowpass', 4200, 0.7, sr);
  } else if (kitId === 'orch') {
    if (drum === 'kick') {
      // timpani: tuned membrane partials plus a soft felt-mallet thump
      const f = 87.3; // F2
      b = mix(
        [tones(sr, 2.2, [[f, 1, 0.7], [f * 1.5, 0.5, 0.45], [f * 1.98, 0.3, 0.35], [f * 2.44, 0.18, 0.25]]), 1],
        [biquad(noiseBurst(sr, 0.2, 0.012, 17), 'lowpass', 600, 0.7, sr), 1.4],
      );
    }
    if (drum === 'snare') b = mix(
      [tones(sr, 0.6, [[240, 1, 0.04]]), 0.35],
      [biquad(noiseBurst(sr, 0.6, 0.16, 21), 'bandpass', 4200, 0.6, sr), 1.3],
    );
    if (drum === 'hat') b = tones(sr, 2.5, [[1250, 1, 0.9], [3450, 0.5, 0.6], [6750, 0.25, 0.35]]);
  }
  return normalize(b, drum === 'hat' ? 0.55 : 0.9);
}

const cache = new Map();
export function getDrum(kitId, drum, sr) {
  const key = `${kitId}|${drum}|${sr}`;
  if (!cache.has(key)) cache.set(key, renderDrum(kitId, drum, sr));
  return cache.get(key);
}

export function velocityGain(vel) { return Math.max(0.05, Math.min(1, vel)) ** 1.5; }

// Render a looped pattern to a mono buffer exactly one loop long. Tails that run past
// the end wrap round to the start, so the file loops seamlessly.
export function renderPattern(pattern, { sampleRate = 44100, kit } = {}) {
  const { bpm } = pattern;
  const kitId = kit || pattern.kit || '808';
  const stepSec = 60 / bpm / 4;
  const len = Math.round(64 * stepSec * sampleRate);
  const out = new Float32Array(len);
  for (const layer of pattern.layers) {
    if (layer.muted) continue;
    for (const h of layer.hits) {
      const src = getDrum(kitId, DRUMS[h.drum], sampleRate);
      const g = velocityGain(h.vel) * 0.7;
      const start = Math.round(h.step * stepSec * sampleRate);
      for (let i = 0; i < src.length; i++) out[(start + i) % len] += src[i] * g;
    }
  }
  // soft limiter
  for (let i = 0; i < len; i++) out[i] = Math.tanh(out[i] * 1.1) * 0.95;
  return out;
}
