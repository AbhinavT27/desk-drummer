import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OnsetDetector, detectAll } from '../src/onset.js';
import { FRAME_SIZE, PREROLL } from '../src/dsp.js';
import { synthTap } from './helpers.mjs';

const SR = 44100;
function clip(times, { amp = 0.5, noise = 0.002, len = 3 } = {}) {
  const out = new Float32Array(SR * len);
  let s = 7;
  for (let i = 0; i < out.length; i++) { s = (s * 16807) % 2147483647; out[i] = noise * (s / 2147483647 * 2 - 1); }
  for (const t of times) { const tap = synthTap(SR, 1500, 0.04, amp); const st = Math.round(t * SR); for (let i = 0; i < tap.length && st + i < out.length; i++) out[st + i] += tap[i]; }
  return out;
}

test('finds every tap at the right time', () => {
  const times = [0.3, 0.7, 1.05, 1.6, 2.2];
  const ev = detectAll(clip(times), SR);
  assert.equal(ev.length, times.length);
  ev.forEach((e, i) => assert.ok(Math.abs(e.time - times[i]) < 0.002, `tap ${i}: ${e.time}`));
});

test('room noise alone never triggers', () => {
  assert.equal(detectAll(clip([], { noise: 0.01 }), SR).length, 0);
});

test('a second tap inside the refractory time is ignored', () => {
  const ev = detectAll(clip([0.5, 0.53, 1.0]), SR);
  assert.deepEqual(ev.map((e) => +e.time.toFixed(2)), [0.5, 1.0]);
});

test('soft taps are found as well as loud ones', () => {
  assert.equal(detectAll(clip([0.4, 1.2], { amp: 0.03 }), SR).length, 2);
});

test('each tap frame is FRAME_SIZE long and starts PREROLL samples before the onset', () => {
  const [e] = detectAll(clip([0.5]), SR);
  assert.equal(e.frame.length, FRAME_SIZE);
  assert.equal(e.readyIndex - e.index, FRAME_SIZE - PREROLL); // the listening part of the latency
  assert.ok(Math.abs(e.frame[PREROLL - 2]) < 0.01 && Math.abs(e.frame[PREROLL + 10]) > 0.01);
});

test('results do not depend on the audio block size', () => {
  const c = clip([0.3, 0.9, 1.4]);
  const a = detectAll(c, SR, {}, 128).map((e) => e.index);
  const b = detectAll(c, SR, {}, 1000).map((e) => e.index);
  assert.deepEqual(a, b);
});

test('suppression windows hide taps (speaker guard) and expire', () => {
  const c = clip([0.5, 1.0, 1.5]);
  const det = new OnsetDetector({ sampleRate: SR });
  det.suppress(Math.round(0.95 * SR), Math.round(1.1 * SR));
  const ev = [];
  for (let i = 0; i < c.length; i += 128) ev.push(...det.process(c.subarray(i, i + 128), i));
  assert.deepEqual(ev.map((e) => +e.time.toFixed(1)), [0.5, 1.5]);
});

test('needs a sample rate', () => { assert.throws(() => new OnsetDetector({})); });
