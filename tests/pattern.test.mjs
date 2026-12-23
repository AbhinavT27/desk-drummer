import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quantize, timingError, addHit, newLayer, clampBpm, stepSeconds, TOTAL_STEPS } from '../src/pattern.js';

test('tempo snap puts a slightly late tap on the beat', () => {
  const s = stepSeconds(120); // 125 ms
  assert.equal(quantize(10 + 4 * s + 0.03, 10, 120), 4);
  assert.equal(quantize(10 + 4 * s - 0.05, 10, 120), 4);
  assert.equal(quantize(10 + 4 * s + 0.07, 10, 120), 5);
});

test('a tap just before the take starts lands on step 0', () => {
  assert.equal(quantize(10 - 0.03, 10, 120), 0);
  assert.equal(quantize(10 - 1, 10, 120), null);
});

test('a tap right at the end wraps to step 0 (the next downbeat)', () => {
  const s = stepSeconds(100);
  assert.equal(quantize(TOTAL_STEPS * s - 0.01, 0, 100), 0);
  assert.equal(quantize(TOTAL_STEPS * s + 1, 0, 100), null);
});

test('timing error is signed in milliseconds', () => {
  const s = stepSeconds(120);
  assert.ok(Math.abs(timingError(2 * s + 0.02, 0, 120) - 20) < 1e-6);
  assert.ok(Math.abs(timingError(2 * s - 0.02, 0, 120) + 20) < 1e-6);
});

test('two taps on the same step and drum become one hit (the louder)', () => {
  const l = newLayer();
  addHit(l, 3, 1, 0.4); addHit(l, 3, 1, 0.9); addHit(l, 3, 2, 0.5);
  assert.equal(l.hits.length, 2);
  assert.equal(l.hits.find((h) => h.drum === 1).vel, 0.9);
});

test('tempo is kept in a sensible range', () => {
  assert.equal(clampBpm(10), 50); assert.equal(clampBpm(500), 200); assert.equal(clampBpm('abc'), 96); assert.equal(clampBpm('101.4'), 101);
});
