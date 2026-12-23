#!/usr/bin/env node
// Makes samples/desk-taps.wav + samples/desk-taps.json.
//
// HONEST NOTE: this clip is SYNTHETIC. It was made with modal synthesis (a ringing
// ceramic mug, a dull notebook thud, a plastic laptop click, plus room noise), because
// the build machine has no microphone. It exists so the page works without a mic and so
// the tests have something to run on. Replace it with a real recording: open the app,
// teach it with your mic, press "Save my taps as the sample", and drop the two files here.
//
// Usage: node tools/make-sample-clip.mjs [outDir]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav } from '../src/wav.js';
import { biquad } from '../src/synth.js';

const SR = 44100;
const outDir = process.argv[2] || new URL('../samples/', import.meta.url).pathname;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const R = rng(20261223);
const uni = (a, b) => a + (b - a) * R();
const noise = () => R() * 2 - 1;

function partial(len, f, amp, decay) {
  const out = new Float32Array(len);
  const ph = R() * Math.PI * 2;
  for (let i = 0; i < len; i++) out[i] = amp * Math.sin(ph + (2 * Math.PI * f * i) / SR) * Math.exp(-i / SR / decay);
  return out;
}
function burst(len, decay, amp) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = amp * noise() * Math.exp(-i / SR / decay);
  return out;
}
function sum(len, ...parts) {
  const out = new Float32Array(len);
  for (const p of parts) for (let i = 0; i < len; i++) out[i] += p[i];
  return out;
}

export function tap(object) {
  const len = Math.round(SR * 0.6);
  let b;
  if (object === 'mug') {
    const j = uni(-0.03, 0.03);
    b = sum(len,
      biquad(burst(len, 0.0015, 0.6), 'highpass', 2000, 0.7, SR),
      ...[[1180, 1, 0.2], [2650, 0.6, 0.14], [4350, 0.4, 0.09], [6200, 0.25, 0.06]].map(([f, a, d]) =>
        partial(len, f * (1 + j + uni(-0.005, 0.005)), a * uni(0.7, 1.3), d * uni(0.6, 1.0))),
    );
  } else if (object === 'notebook') {
    b = sum(len,
      biquad(burst(len, 0.025, 1), 'lowpass', uni(700, 1000), 0.7, SR),
      partial(len, uni(120, 160), 0.7, 0.05),
      biquad(burst(len, 0.004, 0.15), 'highpass', 4000, 0.7, SR),
    );
  } else if (object === 'laptop') {
    b = sum(len,
      biquad(burst(len, 0.006, 3), 'bandpass', uni(2200, 2800), 1.5, SR),
      partial(len, uni(480, 560), 0.5, 0.035),
      partial(len, uni(1500, 1800), 0.35, 0.02),
    );
  } else throw new Error(object);
  let m = 0;
  for (const v of b) m = Math.max(m, Math.abs(v));
  for (let i = 0; i < b.length; i++) b[i] /= m;
  return b;
}

function build() {
  const objects = ['mug', 'notebook', 'laptop'];
  const taps = [];
  let t = 0.5;
  for (const o of objects) for (let k = 0; k < 5; k++) { taps.push({ t: +t.toFixed(4), object: o, part: 'teach', gain: uni(0.25, 0.7) }); t += 0.55; }
  const teachEnd = t;
  const bpm = 100;
  const eighth = 60 / bpm / 2;
  const playStart = teachEnd + 1.2;
  const bar = ['mug', 'laptop', 'notebook', 'laptop', 'mug', 'laptop', 'notebook', 'laptop'];
  for (let b = 0; b < 4; b++) {
    bar.forEach((o, i) => {
      const ideal = playStart + (b * 8 + i) * eighth;
      const dB = uni(-8, 0);
      taps.push({ t: +(ideal + uni(-0.018, 0.018)).toFixed(4), object: o, part: 'play', gain: 0.6 * 10 ** (dB / 20) });
    });
  }
  const total = Math.ceil((playStart + 32 * eighth + 1.0) * SR);
  const out = new Float32Array(total);
  // room: soft low-passed noise and a little mains hum
  const room = new Float32Array(total);
  for (let i = 0; i < total; i++) room[i] = noise();
  biquad(room, 'lowpass', 1500, 0.7, SR);
  for (let i = 0; i < total; i++) out[i] = room[i] * 0.004 + 0.0008 * Math.sin((2 * Math.PI * 60 * i) / SR);
  for (const tp of taps) {
    const s = tap(tp.object);
    const start = Math.round(tp.t * SR);
    for (let i = 0; i < s.length && start + i < total; i++) out[start + i] += s[i] * tp.gain;
  }
  return {
    wav: encodeWav(out, SR),
    labels: {
      synthetic: true,
      note: 'Synthetic stand-in made with tools/make-sample-clip.mjs (modal synthesis), not a microphone recording. Replace with a real recording saved from the app.',
      sampleRate: SR,
      objects,
      drums: { mug: 'kick', notebook: 'snare', laptop: 'hat' },
      bpm,
      teachEnd: +teachEnd.toFixed(4),
      playStart: +playStart.toFixed(4),
      taps: taps.map(({ t, object, part }) => ({ t, object, part })),
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(outDir, { recursive: true });
  const { wav, labels } = build();
  writeFileSync(join(outDir, 'desk-taps.wav'), wav);
  writeFileSync(join(outDir, 'desk-taps.json'), JSON.stringify(labels, null, 2) + '\n');
  console.log(`wrote ${labels.taps.length} taps, ${(wav.length / 1024).toFixed(0)} KB -> ${outDir}`);
}
