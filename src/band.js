// band.js: a backing band that follows your loop. Pure: pattern in, note events out.
// The bass lands where your kicks are; the chords answer your snares.
import { TOTAL_STEPS, STEPS_PER_BAR, BARS } from './pattern.js';

export const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Chords as [root offset from key, quality]. Qualities map to intervals below.
const Q = { maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], dom7: [0, 4, 7, 10], maj: [0, 4, 7], min: [0, 3, 7], m9: [0, 3, 7, 10, 14] };
const QNAME = { maj7: 'maj7', m7: 'm7', dom7: '7', maj: '', min: 'm', m9: 'm9' };

export const BAND_STYLES = {
  off: { name: 'Off' },
  lofi: { name: 'Lo-fi keys', key: 2, prog: [[0, 'm9'], [5, 'dom7'], [10, 'maj7'], [7, 'm7']], bass: 'bass', keys: 'ep' }, // Dm9 G7 Cmaj7 Am7
  funk: { name: 'Funk', key: 4, prog: [[0, 'm7'], [0, 'm7'], [5, 'm7'], [7, 'dom7']], bass: 'funkbass', keys: 'ep' }, // Em7 Em7 Am7 B7
  synth: { name: 'Synthwave', key: 9, prog: [[0, 'min'], [8, 'maj'], [3, 'maj'], [10, 'maj']], bass: 'bass', keys: 'pluck' }, // Am F C G
};
export const BAND_IDS = Object.keys(BAND_STYLES);

export function chordsFor(styleId, key) {
  const st = BAND_STYLES[styleId];
  if (!st || !st.prog) return [];
  const k = key == null ? st.key : key;
  return st.prog.map(([off, q]) => {
    const rootPc = (k + off) % 12;
    const bass = 36 + rootPc; // C2..B2
    // close voicing: every chord tone folded into G3..F#5's lower octave (55-66),
    // so the chords move smoothly instead of jumping around
    const notes = Q[q].map((iv) => 55 + ((((rootPc + iv) - 55) % 12) + 12) % 12).sort((a, b) => a - b);
    return { name: KEYS[rootPc] + QNAME[q], bass, notes };
  });
}

function stepsOf(pattern, drum) {
  const set = new Set();
  for (const l of pattern.layers) if (!l.muted && !l.recording) for (const h of l.hits) if (h.drum === drum) set.add(h.step);
  return [...set].sort((a, b) => a - b);
}

// Returns [{step, inst, notes: [midi], dur (in steps), vel}] for one 4-bar loop.
export function bandEvents(pattern, band = {}) {
  const styleId = band.style || 'off';
  const st = BAND_STYLES[styleId];
  if (!st || !st.prog) return [];
  const chords = chordsFor(styleId, band.key);
  const kicks = stepsOf(pattern, 0);
  const snares = [...new Set([...stepsOf(pattern, 1), ...stepsOf(pattern, 3)])].sort((a, b) => a - b); // snare + clap
  const ev = [];
  const chordAt = (step) => chords[Math.floor(step / STEPS_PER_BAR) % BARS];

  // Bass: on your kicks; with no kicks yet, a simple 1-and-3 so the band still grooves.
  const bassSteps = kicks.length ? kicks : Array.from({ length: BARS * 2 }, (_, i) => i * 8);
  if (styleId === 'synth') {
    // driving 8th-note bass that accents where your kicks are
    for (let s = 0; s < TOTAL_STEPS; s += 2) ev.push({ step: s, inst: st.bass, notes: [chordAt(s).bass + (s % 4 === 2 ? 12 : 0)], dur: 1.6, vel: kicks.includes(s) ? 1 : 0.6 });
  } else {
    bassSteps.forEach((s, i) => {
      const next = bassSteps[i + 1] ?? TOTAL_STEPS;
      const c = chordAt(s);
      const sameBarIndex = bassSteps.filter((x) => Math.floor(x / 16) === Math.floor(s / 16) && x < s).length;
      let note = c.bass;
      if (styleId === 'funk') note += sameBarIndex % 2 ? 12 : 0; // octave pops
      else if (sameBarIndex % 2) note += 7; // root then fifth
      const dur = styleId === 'funk' ? 1.5 : Math.max(1, Math.min(8, next - s) - 0.3);
      ev.push({ step: s, inst: st.bass, notes: [note], dur, vel: 0.9 });
    });
  }

  // Keys
  if (styleId === 'lofi') {
    for (let b = 0; b < BARS; b++) ev.push({ step: b * 16, inst: 'ep', notes: chords[b].notes, dur: 15, vel: 0.9 });
    for (const s of snares) if (s % 16 !== 0) ev.push({ step: s, inst: 'ep', notes: chordAt(s).notes.slice(1, 3).map((n) => n + 12), dur: 2, vel: 0.45 });
  } else if (styleId === 'funk') {
    const stabs = snares.length ? snares : [4, 12, 20, 28, 36, 44, 52, 60];
    for (const s of stabs) ev.push({ step: s, inst: 'ep', notes: chordAt(s).notes, dur: 1, vel: 1 });
    for (let b = 0; b < BARS; b++) ev.push({ step: b * 16 + 14, inst: 'ep', notes: chords[b].notes.slice(1), dur: 1, vel: 0.6 });
  } else if (styleId === 'synth') {
    for (let b = 0; b < BARS; b++) ev.push({ step: b * 16, inst: 'pad', notes: chords[b].notes, dur: 16, vel: 1 });
    for (let s = 0; s < TOTAL_STEPS; s++) {
      const c = chordAt(s);
      const arp = [...c.notes, c.notes[0] + 12];
      ev.push({ step: s, inst: 'pluck', notes: [arp[s % arp.length] + 12], dur: 0.9, vel: s % 4 === 0 ? 1 : 0.6 });
    }
  }
  return ev.sort((a, b) => a.step - b.step);
}

export function chordNameAt(band, step) {
  const chords = chordsFor(band?.style || 'off', band?.key);
  return chords.length ? chords[Math.floor(step / STEPS_PER_BAR) % BARS].name : '';
}
