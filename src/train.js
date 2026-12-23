// train.js: teach a classifier from the labelled teach taps in a recorded clip.
// Used by sample mode in the page and by the tests. Pure: no DOM, no audio APIs.
import { extractFeatures } from './dsp.js';
import { detectAll } from './onset.js';
import { TapClassifier } from './classifier.js';

export const MATCH_WINDOW = 0.03; // a detected tap matches a label within 30 ms

export function matchTaps(events, taps, window = MATCH_WINDOW) {
  const used = new Set();
  return taps.map((tap) => {
    let best = null, bestD = window;
    events.forEach((e, i) => {
      const d = Math.abs(e.time - tap.t);
      if (!used.has(i) && d <= bestD) { best = i; bestD = d; }
    });
    if (best !== null) used.add(best);
    return { tap, event: best === null ? null : events[best] };
  });
}

export function teachFromClip(wav, labels, { part = 'teach' } = {}) {
  const clf = new TapClassifier();
  const events = detectAll(wav.samples, wav.sampleRate);
  const pairs = matchTaps(events, labels.taps);
  const peaks = [];
  for (const { tap, event } of pairs) {
    if (tap.part !== part || !event) continue;
    clf.add(tap.object, extractFeatures(event.frame, wav.sampleRate));
    peaks.push(event.peak);
  }
  peaks.sort((a, b) => a - b);
  return { clf, events, pairs, peakRef: peaks[Math.floor(peaks.length / 2)] || 0.3 };
}
