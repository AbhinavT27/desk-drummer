import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fft, extractFeatures, FEATURE_NAMES, FRAME_SIZE, melFilterbank } from '../src/dsp.js';
import { synthTap } from './helpers.mjs';

test('fft matches a naive DFT', () => {
  const n = 64;
  const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1));
  const re = Float64Array.from(x), im = new Float64Array(n);
  fft(re, im);
  for (let k = 0; k < n; k++) {
    let r = 0, m = 0;
    for (let t = 0; t < n; t++) { r += x[t] * Math.cos((2 * Math.PI * k * t) / n); m -= x[t] * Math.sin((2 * Math.PI * k * t) / n); }
    assert.ok(Math.abs(r - re[k]) < 1e-9 && Math.abs(m - im[k]) < 1e-9, `bin ${k}`);
  }
});

test('fft rejects sizes that are not powers of two', () => {
  assert.throws(() => fft(new Float64Array(6), new Float64Array(6)));
});

test('features have the documented length and are finite', () => {
  const f = extractFeatures(synthTap(44100, 900), 44100);
  assert.equal(f.length, FEATURE_NAMES.length);
  assert.ok(f.every(Number.isFinite));
});

test('features ignore loudness: a soft and a hard tap match', () => {
  const tap = synthTap(48000, 1200);
  const soft = tap.map((v) => v * 0.05);
  const a = extractFeatures(tap, 48000), b = extractFeatures(soft, 48000);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 0.05, FEATURE_NAMES[i]); // only float rounding differs
});

test('features tell a low thud from a high ring', () => {
  const lo = extractFeatures(synthTap(44100, 150), 44100), hi = extractFeatures(synthTap(44100, 3000), 44100);
  const ci = FEATURE_NAMES.indexOf('centroid');
  assert.ok(hi[ci] > lo[ci] + 2);
});

test('silence gives no features (so nothing is played)', () => {
  assert.equal(extractFeatures(new Float32Array(FRAME_SIZE), 44100), null);
});

test('mel filterbank has no empty bands at common sample rates', () => {
  for (const sr of [44100, 48000, 96000]) {
    for (const [n, b] of [[1024, 20], [512, 8]]) {
      for (const f of melFilterbank(n, sr, b)) assert.ok(f.some((v) => v > 0), `${sr} ${n}`);
    }
  }
});
