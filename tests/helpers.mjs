import { readFileSync, readdirSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';

export const SAMPLES_DIR = new URL('../samples/', import.meta.url);

// Every clip in samples/ that has a labels file next to it.
export function loadClips() {
  return readdirSync(SAMPLES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const stem = f.slice(0, -5);
      return {
        name: stem,
        labels: JSON.parse(readFileSync(new URL(f, SAMPLES_DIR), 'utf8')),
        wav: decodeWav(new Uint8Array(readFileSync(new URL(`${stem}.wav`, SAMPLES_DIR)))),
      };
    });
}

export function scaled(wav, gain, noiseAmp = 0, seed = 1) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 * 2 - 1; };
  const out = new Float32Array(wav.samples.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, wav.samples[i] * gain + noiseAmp * rnd()));
  return { ...wav, samples: out };
}

// A short decaying "tap": a click plus a ringing tone.
export function synthTap(sr, freq, decay = 0.05, amp = 0.5) {
  const n = Math.round(sr * 0.3);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr) * Math.exp(-i / sr / decay);
  return out;
}
