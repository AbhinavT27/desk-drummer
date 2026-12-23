import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bandEvents, chordsFor, chordNameAt, BAND_IDS } from '../src/band.js';
import { renderPattern, renderNote } from '../src/synth.js';

const beat = {
  bpm: 96, kit: '808',
  layers: [{ muted: false, hits: [{ step: 0, drum: 0, vel: 1 }, { step: 6, drum: 0, vel: 1 }, { step: 8, drum: 1, vel: 1 }, { step: 20, drum: 3, vel: 1 }, { step: 40, drum: 2, vel: 0.5 }] }],
};

test('the bass lands exactly on your kicks', () => {
  const bass = bandEvents(beat, { style: 'lofi' }).filter((e) => e.inst === 'bass');
  assert.deepEqual(bass.map((e) => e.step), [0, 6]);
});

test('with no kicks yet, the bass still plays on beats 1 and 3', () => {
  const bass = bandEvents({ layers: [] }, { style: 'lofi' }).filter((e) => e.inst === 'bass');
  assert.deepEqual(bass.map((e) => e.step), [0, 8, 16, 24, 32, 40, 48, 56]);
});

test('funk chord stabs answer your snares and claps', () => {
  const stabs = bandEvents(beat, { style: 'funk' }).filter((e) => e.inst === 'ep' && e.dur === 1 && e.vel === 1);
  assert.deepEqual(stabs.map((e) => e.step), [8, 20]);
});

test('muted layers do not steer the band', () => {
  const muted = { layers: [{ muted: true, hits: [{ step: 4, drum: 0, vel: 1 }] }] };
  assert.ok(!bandEvents(muted, { style: 'lofi' }).some((e) => e.inst === 'bass' && e.step === 4));
});

test('band off means no notes, and every style stays inside the loop', () => {
  assert.equal(bandEvents(beat, { style: 'off' }).length, 0);
  for (const id of BAND_IDS.filter((x) => x !== 'off')) {
    const ev = bandEvents(beat, { style: id });
    assert.ok(ev.length > 0, id);
    assert.ok(ev.every((e) => e.step >= 0 && e.step < 64 && e.notes.every((n) => n >= 24 && n <= 96)), id);
  }
});

test('chords follow the key and are voiced close together', () => {
  assert.deepEqual(chordsFor('synth').map((c) => c.name), ['Am', 'F', 'C', 'G']);
  assert.deepEqual(chordsFor('synth', 0).map((c) => c.name), ['Cm', 'Ab', 'Eb', 'Bb']);
  for (const c of chordsFor('lofi')) assert.ok(Math.max(...c.notes) - Math.min(...c.notes) <= 11);
  assert.equal(chordNameAt({ style: 'lofi' }, 17), 'G7');
});

test('band instruments render finite sound and the mix keeps the drums on top', () => {
  for (const inst of ['bass', 'funkbass', 'ep', 'pluck', 'pad']) assert.ok(renderNote(inst, 52, 0.3, 44100).every(Number.isFinite), inst);
  const rms = (b) => Math.sqrt(b.reduce((a, v) => a + v * v, 0) / b.length);
  const drumsOnly = renderPattern(beat, { sampleRate: 22050 });
  const withBand = renderPattern(beat, { sampleRate: 22050, bandEvents: bandEvents(beat, { style: 'lofi' }) });
  assert.equal(withBand.length, drumsOnly.length);
  assert.ok(rms(withBand) > rms(drumsOnly));
  assert.ok(withBand.reduce((m, v) => Math.max(m, Math.abs(v)), 0) <= 1);
});
