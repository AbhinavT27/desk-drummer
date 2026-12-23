import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TapClassifier } from '../src/classifier.js';

function cluster(center, n, spread, seed) {
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  return Array.from({ length: n }, () => center.map((c) => c + r() * spread));
}

function trained() {
  const c = new TapClassifier();
  cluster([0, 0, 0, 0], 5, 0.4, 1).forEach((f) => c.add('mug', f));
  cluster([3, 0, 1, 0], 5, 0.4, 2).forEach((f) => c.add('notebook', f));
  cluster([0, 3, 0, 2], 5, 0.4, 3).forEach((f) => c.add('laptop', f));
  return c;
}

test('classifies new taps to the nearest object', () => {
  const c = trained();
  for (const f of cluster([3, 0, 1, 0], 10, 0.4, 9)) assert.equal(c.classify(f).label, 'notebook');
  for (const f of cluster([0, 3, 0, 2], 10, 0.4, 8)) assert.equal(c.classify(f).label, 'laptop');
});

test('scores add up to 1 and the winner has the top score', () => {
  const r = trained().classify([0.1, 0, 0, 0]);
  const sum = Object.values(r.scores).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.equal(r.label, 'mug');
  assert.ok(r.confidence >= Math.max(...Object.values(r.scores)) - 1e-12);
});

test('a sound unlike any object is marked unknown', () => {
  const r = trained().classify([40, -40, 40, -40]);
  assert.equal(r.unknown, true);
});

test('self test reports perfect separation for clean clusters', () => {
  assert.equal(trained().selfTest().accuracy, 1);
});

test('reteaching one object clears only that object', () => {
  const c = trained();
  c.clear('mug');
  assert.equal(c.count('mug'), 0);
  assert.equal(c.count('laptop'), 5);
});

test('saves and loads through JSON', () => {
  const c = trained();
  const d = TapClassifier.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
  assert.deepEqual(d.classify([3, 0, 1, 0]).label, c.classify([3, 0, 1, 0]).label);
});

test('untrained or empty input returns null', () => {
  assert.equal(new TapClassifier().classify([1, 2]), null);
  assert.equal(trained().classify(null), null);
  assert.equal(new TapClassifier().add('x', null), false);
});
