import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patternToMidi, GM_NOTES, PPQ } from '../src/midi.js';
import { encodeWav, decodeWav } from '../src/wav.js';
import { encodePattern, decodePattern } from '../src/share.js';
import { renderPattern, renderDrum, KIT_IDS, DRUMS } from '../src/synth.js';
import { stepSeconds, TOTAL_STEPS } from '../src/pattern.js';

const beat = {
  bpm: 100, kit: 'lofi',
  layers: [
    { muted: false, hits: [{ step: 0, drum: 0, vel: 1 }, { step: 8, drum: 1, vel: 0.8 }, { step: 32, drum: 0, vel: 0.6 }] },
    { muted: false, hits: [2, 6, 10, 14].map((s) => ({ step: s, drum: 2, vel: 0.5 })) },
    { muted: true, hits: [{ step: 63, drum: 1, vel: 0.3 }] },
  ],
};

// Tiny MIDI reader, enough to check what we wrote.
function readMidi(b) {
  const str = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const u32 = (o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  assert.equal(str(0), 'MThd');
  const ppq = (b[12] << 8) | b[13];
  assert.equal(str(14), 'MTrk');
  const end = 22 + u32(18);
  let i = 22, tick = 0, tempo = null;
  const notes = [];
  while (i < end) {
    let d = 0, c;
    do { c = b[i++]; d = (d << 7) | (c & 0x7f); } while (c & 0x80);
    tick += d;
    const st = b[i++];
    if (st === 0xff) { const type = b[i++]; const len = b[i++]; if (type === 0x51) tempo = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; i += len; if (type === 0x2f) break; }
    else if ((st & 0xf0) === 0xc0 || (st & 0xf0) === 0xd0) i++; // program change: one data byte
    else { const n = b[i++], v = b[i++]; if ((st & 0xf0) === 0x90 && v > 0) notes.push({ tick, ch: st & 15, n, v }); }
  }
  assert.equal(i, end, 'track length matches');
  return { ppq, tempo, notes, endTick: tick };
}

test('MIDI file: GM drums on channel 10, right notes, tempo and timing; muted layers left out', () => {
  const m = readMidi(patternToMidi(beat));
  assert.equal(m.ppq, PPQ);
  assert.equal(m.tempo, Math.round(60e6 / 100));
  assert.equal(m.notes.length, 7);
  assert.ok(m.notes.every((n) => n.ch === 9));
  assert.deepEqual(m.notes.slice(0, 3).map((n) => [n.tick, n.n]), [[0, GM_NOTES.kick], [240, GM_NOTES.hat], [720, GM_NOTES.hat]]);
  assert.equal(m.endTick, TOTAL_STEPS * (PPQ / 4)); // exactly 4 bars
});

test('WAV encode/decode round trip', () => {
  const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.5);
  const d = decodeWav(encodeWav(x, 22050));
  assert.equal(d.sampleRate, 22050);
  assert.equal(d.samples.length, 1000);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(d.samples[i] - x[i]) < 1e-4);
});

test('WAV decoder rejects files that are not WAV', () => {
  assert.throws(() => decodeWav(new TextEncoder().encode('hello there, not a wav at all')));
});

test('exported loop is exactly 4 bars long, not silent and never clips', () => {
  const sr = 44100;
  const out = renderPattern(beat, { sampleRate: sr });
  assert.equal(out.length, Math.round(TOTAL_STEPS * stepSeconds(100) * sr));
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak > 0.1 && peak <= 1);
  assert.ok(out.every(Number.isFinite));
});

test('every kit renders every drum, and kits sound different', () => {
  for (const k of KIT_IDS) for (const d of DRUMS) {
    const b = renderDrum(k, d, 48000);
    const peak = b.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak > 0.3 && peak <= 0.91, `${k} ${d} peak ${peak}`);
    assert.ok(b.every(Number.isFinite));
  }
  const a = renderDrum('808', 'kick', 44100), b = renderDrum('orch', 'kick', 44100);
  assert.notEqual(a.length, b.length);
  assert.throws(() => renderDrum('polka', 'kick', 44100));
});

test('drum rendering is deterministic', () => {
  const a = renderDrum('lofi', 'snare', 44100), b = renderDrum('lofi', 'snare', 44100);
  assert.deepEqual(Array.from(a.slice(0, 500)), Array.from(b.slice(0, 500)));
});

test('share link round trip keeps the beat', () => {
  const code = encodePattern(beat);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  const back = decodePattern(code);
  assert.equal(back.bpm, 100); assert.equal(back.kit, 'lofi'); assert.equal(back.layers.length, 3);
  assert.equal(back.layers[2].muted, true);
  assert.deepEqual(back.layers[1].hits.map((h) => h.step), [2, 6, 10, 14]);
  assert.ok(Math.abs(back.layers[0].hits[1].vel - 0.8) < 0.01);
});

test('a full 4-layer loop still fits in a reasonable link', () => {
  const full = { bpm: 120, kit: '808', layers: Array.from({ length: 4 }, () => ({ muted: false, hits: Array.from({ length: 64 }, (_, s) => ({ step: s, drum: s % 3, vel: 0.7 })) })) };
  const code = encodePattern(full);
  assert.ok(code.length < 800, `${code.length} chars`);
  assert.equal(decodePattern(code).layers[3].hits.length, 64);
});

test('share links carry all 6 drums and the backing band', () => {
  const p = { bpm: 90, kit: 'orch', band: { style: 'funk', key: 7 }, layers: [{ muted: false, hits: [0, 1, 2, 3, 4, 5].map((d) => ({ step: d * 3, drum: d, vel: 0.9 })) }] };
  const back = decodePattern(encodePattern(p));
  assert.deepEqual(back.band, { style: 'funk', key: 7 });
  assert.deepEqual(back.layers[0].hits.map((h) => h.drum), [0, 1, 2, 3, 4, 5]);
});

test('old (v1) share links still open', () => {
  // v1: version 1, bpm 100, kit 808, 1 layer with 2 hits: kick on step 0, snare on step 8
  const bytes = [1, 100, 0, 1, 2, (0 << 2) | 0, 127, (8 << 2) | 1, 64];
  const code = Buffer.from(bytes).toString('base64url');
  const p = decodePattern(code);
  assert.equal(p.band.style, 'off');
  assert.deepEqual(p.layers[0].hits.map((h) => [h.step, h.drum]), [[0, 0], [8, 1]]);
});

test('MIDI includes the band on its own channels with instrument changes', () => {
  const ev = [{ step: 0, inst: 'bass', notes: [40], dur: 4, vel: 1 }, { step: 0, inst: 'ep', notes: [60, 64, 67], dur: 70, vel: 1 }];
  const bytes = patternToMidi(beat, { bandEvents: ev });
  const m = readMidi(bytes);
  assert.ok(m.notes.some((n) => n.ch === 1 && n.n === 40), 'bass on channel 2');
  assert.equal(m.notes.filter((n) => n.ch === 0).length, 3, 'chord on channel 1');
  assert.equal(m.endTick, TOTAL_STEPS * (PPQ / 4), 'long notes are cut at the loop end');
  assert.ok([...bytes].some((b, i) => b === 0xc1 && bytes[i + 1] === 33), 'bass program change');
});

test('broken share links are rejected, not half-loaded', () => {
  const code = encodePattern(beat);
  for (const bad of ['', '!!!', code.slice(0, code.length - 3), 'AAAA', code + 'AA', 'Ag']) {
    assert.throws(() => decodePattern(bad), undefined, JSON.stringify(bad));
  }
});
