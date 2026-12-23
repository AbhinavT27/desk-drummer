// pattern.js: the beat itself. 4 bars of 4/4 on a 16th-note grid = 64 steps,
// up to 4 layers. Drums: 0 kick, 1 snare, 2 hat.

export const STEPS_PER_BAR = 16;
export const BARS = 4;
export const TOTAL_STEPS = STEPS_PER_BAR * BARS;
export const MAX_LAYERS = 4;
export const MIN_BPM = 50;
export const MAX_BPM = 200;

export function emptyPattern(bpm = 96, kit = '808') {
  return { bpm, kit, band: { style: 'lofi', key: null }, layers: [] };
}

export function clampBpm(bpm) {
  const b = Math.round(Number(bpm));
  if (!Number.isFinite(b)) return 96;
  return Math.max(MIN_BPM, Math.min(MAX_BPM, b));
}

export const stepSeconds = (bpm) => 60 / bpm / 4;

// Tempo snap: a tap at `time` (seconds) in a recording that started at `start`
// lands on the nearest 16th. Returns null if the tap is outside the take.
export function quantize(time, start, bpm) {
  const rel = (time - start) / stepSeconds(bpm);
  if (rel < -0.5 || rel >= TOTAL_STEPS + 0.5) return null;
  return ((Math.round(rel) % TOTAL_STEPS) + TOTAL_STEPS) % TOTAL_STEPS;
}

// How far off the grid the tap was, in milliseconds (negative = early).
export function timingError(time, start, bpm) {
  const s = stepSeconds(bpm);
  const rel = (time - start) / s;
  return (rel - Math.round(rel)) * s * 1000;
}

export function addHit(layer, step, drum, vel) {
  const v = Math.max(0.05, Math.min(1, vel));
  const existing = layer.hits.find((h) => h.step === step && h.drum === drum);
  if (existing) { existing.vel = Math.max(existing.vel, v); return existing; }
  const hit = { step, drum, vel: v };
  layer.hits.push(hit);
  layer.hits.sort((a, b) => a.step - b.step || a.drum - b.drum);
  return hit;
}

export function newLayer() { return { hits: [], muted: false }; }

export function hitsAtStep(pattern, step) {
  const out = [];
  for (const l of pattern.layers) if (!l.muted && !l.recording) for (const h of l.hits) if (h.step === step) out.push(h);
  return out;
}

export function totalHits(pattern) { return pattern.layers.reduce((n, l) => n + l.hits.length, 0); }
