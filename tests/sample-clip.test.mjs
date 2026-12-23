// Runs the real pipeline (tap detector -> features -> classifier) on every labelled clip
// in samples/. The shipped clip is synthetic; real recordings saved from the app can be
// dropped in next to it and are tested the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFeatures } from '../src/dsp.js';
import { teachFromClip, matchTaps } from '../src/train.js';
import { detectAll } from '../src/onset.js';
import { loadClips, scaled } from './helpers.mjs';

const clips = loadClips();

test('there is at least one sample clip, and synthetic clips say so', () => {
  assert.ok(clips.length >= 1);
  for (const c of clips) {
    assert.equal(typeof c.labels.synthetic, 'boolean', `${c.name}: say whether it is synthetic`);
    if (c.labels.synthetic) assert.match(c.labels.note, /synthetic/i);
  }
});

function accuracy(wav, labels) {
  const { clf, events } = teachFromClip(wav, labels);
  const play = labels.taps.filter((t) => t.part === 'play');
  if (!play.length) {
    const st = clf.selfTest();
    return { acc: st.accuracy, n: st.tested, events };
  }
  let ok = 0;
  for (const { tap, event } of matchTaps(events, play)) {
    if (!event) continue;
    const r = clf.classify(extractFeatures(event.frame, wav.sampleRate));
    if (r && !r.unknown && r.label === tap.object) ok++;
  }
  return { acc: ok / play.length, n: play.length, events };
}

for (const clip of clips) {
  test(`${clip.name}: every labelled tap is detected, within 5 ms, with no extras`, () => {
    const events = detectAll(clip.wav.samples, clip.wav.sampleRate);
    const pairs = matchTaps(events, clip.labels.taps);
    const missed = pairs.filter((p) => !p.event).map((p) => p.tap.t);
    assert.deepEqual(missed, []);
    for (const p of pairs) assert.ok(Math.abs(p.event.time - p.tap.t) < 0.005, `tap at ${p.tap.t}`);
    assert.equal(events.length, clip.labels.taps.length, 'extra taps detected');
  });

  test(`${clip.name}: teach taps train a classifier that gets the groove right`, () => {
    const { acc, n } = accuracy(clip.wav, clip.labels);
    assert.ok(n > 0);
    assert.ok(acc >= 0.95, `accuracy ${acc}`);
  });

  test(`${clip.name}: still right when everything is 14 dB quieter`, () => {
    const { acc } = accuracy(scaled(clip.wav, 0.2), clip.labels);
    assert.ok(acc >= 0.95, `accuracy ${acc}`);
  });

  test(`${clip.name}: still mostly right with extra background noise`, () => {
    const { acc } = accuracy(scaled(clip.wav, 1, 0.006), clip.labels);
    assert.ok(acc >= 0.9, `accuracy ${acc}`);
  });
}

test('the shipped clip plays a recognisable groove: mug, laptop, notebook, laptop', () => {
  const c = clips.find((x) => x.name === 'desk-taps');
  const { clf, events } = teachFromClip(c.wav, c.labels);
  const play = c.labels.taps.filter((t) => t.part === 'play').slice(0, 4);
  const got = matchTaps(events, play).map(({ event }) => clf.classify(extractFeatures(event.frame, c.wav.sampleRate)).label);
  assert.deepEqual(got, ['mug', 'laptop', 'notebook', 'laptop']);
});
