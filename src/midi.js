// midi.js: write the pattern as a Standard MIDI File (format 0, General MIDI drums on channel 10).
import { DRUMS } from './synth.js';

export const GM_NOTES = { kick: 36, snare: 38, hat: 42, clap: 39, tom: 45, crash: 49 };
// General MIDI programs for the backing band (0-based): electric piano, finger bass, synth bass, pluck, pad
export const GM_PROGRAMS = { ep: 4, bass: 33, funkbass: 36, pluck: 81, pad: 89 };
const BAND_CH = { bass: 1, funkbass: 1, ep: 0, pluck: 2, pad: 3 };
export const PPQ = 480;

function vlq(n) {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const text = (s) => Array.from(new TextEncoder().encode(s));

export function patternToMidi(pattern, { loops = 1, bandEvents = [] } = {}) {
  const ticksPerStep = PPQ / 4;
  const events = []; // {tick, order, bytes}
  for (let loop = 0; loop < loops; loop++) {
    for (const layer of pattern.layers) {
      if (layer.muted) continue;
      for (const h of layer.hits) {
        const note = GM_NOTES[DRUMS[h.drum]];
        const tick = (loop * 64 + h.step) * ticksPerStep;
        const vel = Math.max(1, Math.min(127, Math.round(h.vel * 127)));
        events.push({ tick, order: 1, bytes: [0x99, note, vel] });
        events.push({ tick: tick + ticksPerStep / 2, order: 0, bytes: [0x89, note, 0] });
      }
    }
    for (const ev of bandEvents) {
      const ch = BAND_CH[ev.inst] ?? 0;
      const tick = (loop * 64 + ev.step) * ticksPerStep;
      const vel = Math.max(1, Math.min(127, Math.round(ev.vel * 90)));
      for (const n of ev.notes) {
        events.push({ tick, order: 1, bytes: [0x90 | ch, n, vel] });
        events.push({ tick: tick + Math.max(1, Math.round(ev.dur * ticksPerStep)), order: 0, bytes: [0x80 | ch, n, 0] });
      }
    }
  }
  const usPerQuarter = Math.round(60e6 / pattern.bpm);
  const end = loops * 64 * ticksPerStep;
  // notes that ring past the loop end are cut at the end
  for (const e of events) if (e.tick > end) e.tick = end;
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const programs = [];
  const usedInst = [...new Set(bandEvents.map((e) => e.inst))];
  for (const inst of usedInst) programs.push(0x00, 0xc0 | (BAND_CH[inst] ?? 0), GM_PROGRAMS[inst] ?? 0);
  const name = text('Desk Drummer');
  const track = [
    0x00, 0xff, 0x03, ...vlq(name.length), ...name,
    0x00, 0xff, 0x51, 0x03, (usPerQuarter >> 16) & 255, (usPerQuarter >> 8) & 255, usPerQuarter & 255,
    0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8, // 4/4
    ...programs,
  ];
  let last = 0;
  for (const e of events) { track.push(...vlq(e.tick - last), ...e.bytes); last = e.tick; }
  track.push(...vlq(Math.max(0, end - last)), 0xff, 0x2f, 0x00);
  return Uint8Array.from([
    ...text('MThd'), ...u32(6), ...u16(0), ...u16(1), ...u16(PPQ),
    ...text('MTrk'), ...u32(track.length), ...track,
  ]);
}
