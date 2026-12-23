// app.js: wires the page together. Audio graph, teach mode, live drums, looper, export.
import { extractFeatures } from './dsp.js';
import { teachFromClip } from './train.js';
import { TapClassifier } from './classifier.js';
import { DRUMS, KITS, KIT_IDS, getDrum, getNote, INST_GAIN, velocityGain, renderPattern } from './synth.js';
import { emptyPattern, newLayer, addHit, quantize, timingError, clampBpm, stepSeconds, TOTAL_STEPS, MAX_LAYERS, totalHits } from './pattern.js';
import { patternToMidi } from './midi.js';
import { BAND_STYLES, BAND_IDS, KEYS, bandEvents, chordNameAt } from './band.js';
import { Show, drawFlower, fingerprints, DRUM_COLORS as SHOW_COLORS } from './show.js';
import { encodeWav } from './wav.js';
import { encodePattern, decodePattern } from './share.js';

const TEACH_TAPS = 5;
const STORE_KEY = 'deskDrummer.v1';
const LAYER_COLORS = ['#ff6b57', '#ffa630', '#6cb8ff', '#5ce1b9'];
const DRUM_COLORS = Object.fromEntries(DRUMS.map((d, i) => [d, SHOW_COLORS[i]]));
const DRUM_LABEL = { kick: 'Kick', snare: 'Snare', hat: 'Hi-hat', clap: 'Clap', tom: 'Tom', crash: 'Crash' };
const MAX_OBJECTS = 6;
const EXTRA_OBJECTS = [
  { name: 'Water bottle', drum: 4 },
  { name: 'Desk', drum: 3 },
  { name: 'Keys', drum: 5 },
];
const $ = (id) => document.getElementById(id);

const DEFAULT_OBJECTS = [
  { id: 'mug', name: 'Mug', drum: 0 },
  { id: 'notebook', name: 'Notebook', drum: 1 },
  { id: 'laptop', name: 'Laptop', drum: 2 },
];

const state = {
  ctx: null, detector: null, master: null, inputGain: null,
  mode: null, // 'mic' | 'sample'
  micStream: null, micSource: null, sampleSource: null,
  objects: structuredClone(DEFAULT_OBJECTS),
  clf: new TapClassifier(), // the user's own (mic)
  sampleClf: null,
  peakRef: { mic: 0.2, sample: 0.3 },
  teaching: null,
  headphones: false,
  metronome: true,
  pattern: emptyPattern(96, '808'),
  buffers: {}, // kit -> [AudioBuffer x3]
  latency: [],
  transport: { playing: false, start: 0, abs: 0, timer: null, rec: null },
  rawRec: null, // {chunks, start, taps}
  lastSaved: null,
};

// ---------- persistence ----------
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      objects: state.objects, clf: state.clf.toJSON(), peakRef: state.peakRef.mic,
      headphones: state.headphones, metronome: state.metronome,
      pattern: { bpm: state.pattern.bpm, kit: state.pattern.kit, band: state.pattern.band, layers: state.pattern.layers.map(({ hits, muted }) => ({ hits, muted })) },
    }));
  } catch { /* private mode or full: ignore */ }
}
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (Array.isArray(d.objects) && d.objects.length >= 3 && d.objects.length <= MAX_OBJECTS) {
      state.objects = d.objects.map((o, i) => ({ ...(DEFAULT_OBJECTS[i] || {}), ...o, drum: Math.max(0, Math.min(DRUMS.length - 1, o.drum | 0)) }));
    }
    if (d.clf) state.clf = TapClassifier.fromJSON(d.clf);
    if (d.peakRef) state.peakRef.mic = d.peakRef;
    state.headphones = !!d.headphones;
    state.metronome = d.metronome !== false;
    if (d.pattern && Array.isArray(d.pattern.layers)) {
      state.pattern = {
        bpm: clampBpm(d.pattern.bpm), kit: KITS[d.pattern.kit] ? d.pattern.kit : '808',
        band: d.pattern.band && BAND_STYLES[d.pattern.band.style] ? d.pattern.band : { style: 'lofi', key: null },
        layers: d.pattern.layers.slice(0, MAX_LAYERS),
      };
    }
  } catch { /* corrupt: start fresh */ }
}

const activeClf = () => (state.mode === 'sample' ? state.sampleClf : state.clf);
const SAMPLE_OBJECTS = ['mug', 'notebook', 'laptop'];
const neededObjects = () => (state.mode === 'sample' ? state.objects.filter((o) => SAMPLE_OBJECTS.includes(o.id)) : state.objects);
const isTrained = (clf = activeClf()) => !!clf && neededObjects().every((o) => clf.count(o.id) >= TEACH_TAPS);

// ---------- audio ----------
async function ensureAudio() {
  if (state.ctx) { if (state.ctx.state !== 'running') await state.ctx.resume(); return state.ctx; }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) throw new Error('This browser has no Web Audio support.');
  const ctx = new Ctx({ latencyHint: 'interactive' });
  if (!ctx.audioWorklet) throw new Error('This browser is missing AudioWorklet. Try a current Chrome, Edge, Firefox or Safari.');
  try {
    await ctx.audioWorklet.addModule(new URL('./detector-worklet.js', import.meta.url));
  } catch (e) {
    throw new Error(location.protocol === 'file:'
      ? 'Browsers block audio worklets on files opened from disk. Open the GitHub Pages link, or run "npm run serve" and open http://localhost:5173.'
      : `Could not load the tap detector (${e.message}).`);
  }
  const detector = new AudioWorkletNode(ctx, 'tap-detector', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const sink = ctx.createGain(); sink.gain.value = 0; // keeps the worklet running
  detector.connect(sink).connect(ctx.destination);
  detector.port.onmessage = onDetectorMessage;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -10; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.15;
  const master = ctx.createGain(); master.gain.value = 0.9;
  master.connect(comp).connect(ctx.destination);
  const inputGain = ctx.createGain();
  inputGain.connect(detector);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  inputGain.connect(analyser);
  Object.assign(state, { ctx, detector, master, inputGain, analyser });
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

function kitBuffers(kit) {
  if (!state.buffers[kit]) {
    state.buffers[kit] = DRUMS.map((d) => {
      const data = getDrum(kit, d, state.ctx.sampleRate);
      const b = state.ctx.createBuffer(1, data.length, state.ctx.sampleRate);
      b.copyToChannel(data, 0);
      return b;
    });
  }
  return state.buffers[kit];
}

const outLatency = () => (state.ctx ? (state.ctx.baseLatency || 0) + (state.ctx.outputLatency || 0) : 0);

function guard(when, length = 0.13) {
  // Stop the drum coming out of the speakers from being heard as a new tap.
  if (state.mode !== 'mic' || state.headphones || !state.detector) return;
  const from = when + outLatency() - 0.005;
  state.detector.port.postMessage({ type: 'suppress', from, to: from + length + 0.03 });
}

function playDrum(drum, vel = 0.8, when = 0, info = {}) {
  const ctx = state.ctx;
  if (!ctx) return;
  const t = Math.max(when, ctx.currentTime);
  const src = ctx.createBufferSource();
  src.buffer = kitBuffers(state.pattern.kit)[drum];
  const g = ctx.createGain(); g.gain.value = velocityGain(vel);
  src.connect(g).connect(state.master);
  src.start(t);
  guard(t);
  const delayMs = Math.max(0, (t - ctx.currentTime + outLatency()) * 1000);
  const objectId = info.objectId ?? state.objects.find((o) => o.drum === drum)?.id;
  setTimeout(() => { flashDrum(drum); show.hit(drum, vel, { ...info, objectId }); }, delayMs);
}

const noteBuffers = new Map();
function playBand(ev, when) {
  const ctx = state.ctx;
  const sp = stepSeconds(state.pattern.bpm);
  for (const n of ev.notes) {
    const key = `${ev.inst}|${n}|${ev.dur}|${state.pattern.bpm}`;
    let buf = noteBuffers.get(key);
    if (!buf) {
      const data = getNote(ev.inst, n, ev.dur * sp, ctx.sampleRate);
      buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
      buf.copyToChannel(data, 0);
      if (noteBuffers.size > 300) noteBuffers.clear();
      noteBuffers.set(key, buf);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = (INST_GAIN[ev.inst] || 0.2) * ev.vel;
    src.connect(g).connect(state.master);
    src.start(when);
  }
  if (ev.inst !== 'pad') guard(when, 0.06);
}

let clickBuf = null;
function click(when, accent) {
  const ctx = state.ctx;
  if (!clickBuf) {
    clickBuf = [1760, 1320].map((f) => {
      const n = Math.round(ctx.sampleRate * 0.03);
      const b = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.sin((2 * Math.PI * f * i) / ctx.sampleRate) * Math.exp(-i / (ctx.sampleRate * 0.006)) * 0.5;
      return b;
    });
  }
  const src = ctx.createBufferSource();
  src.buffer = clickBuf[accent ? 0 : 1];
  src.connect(state.master);
  src.start(when);
  guard(when, 0.05);
}

// ---------- input modes ----------
async function startMic() {
  try {
    await ensureAudio();
    stopSample();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This page needs https (or localhost) to use the mic.');
    if (!state.micStream) {
      state.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      state.micSource = state.ctx.createMediaStreamSource(state.micStream);
    }
    state.micSource.connect(state.inputGain);
    state.mode = 'mic';
    state.detector.port.postMessage({ type: 'reset' });
    banner('');
    if (!isTrained(state.clf)) startTeach(true); else setGuide('Ready. Tap your objects. Using the taps you taught last time. <b>Reteach all</b> if you moved somewhere new.');
    renderAll();
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    banner(denied ? 'The mic is blocked. Allow it from the address bar, or press Try the sample.' : e.message, true);
  }
}

let sampleClip = null;
async function loadSampleClip() {
  if (sampleClip) return sampleClip;
  const base = new URL('../samples/', import.meta.url);
  const [wavRes, jsonRes] = await Promise.all([fetch(new URL('desk-taps.wav', base)), fetch(new URL('desk-taps.json', base))]);
  if (!wavRes.ok || !jsonRes.ok) throw new Error('Could not load the sample clip.');
  const labels = await jsonRes.json();
  // decodeAudioData resamples to the context's rate, which is what the live detector sees,
  // so the offline teach taps and the live taps are measured the same way.
  const buffer = await state.ctx.decodeAudioData(await wavRes.arrayBuffer());
  const samples = new Float32Array(buffer.getChannelData(0));
  sampleClip = { buffer, wav: { samples, sampleRate: buffer.sampleRate }, labels };
  return sampleClip;
}

async function startSample() {
  try {
    await ensureAudio();
    if (state.micSource) state.micSource.disconnect();
    const { wav, labels, buffer: buf } = await loadSampleClip();
    if (!state.sampleClf) {
      const t = teachFromClip(wav, labels);
      state.sampleClf = t.clf; state.peakRef.sample = t.peakRef;
    }
    // The clip's objects are mug / notebook / laptop; keep the user's names & drum choices.
    stopSample();
    state.mode = 'sample';
    state.teaching = null;
    state.detector.port.postMessage({ type: 'reset' });
    const ctx = state.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = Math.max(0, labels.playStart - 0.25);
    src.loopEnd = labels.playStart - 0.25 + (60 / labels.bpm) * 16; // 4 bars of 8ths
    const tapsVol = ctx.createGain(); tapsVol.gain.value = 0.35; // you hear the taps quietly
    src.connect(state.inputGain);
    src.connect(tapsVol).connect(ctx.destination);
    const t0 = ctx.currentTime + 0.05;
    src.start(t0, src.loopStart);
    state.sampleSource = src;
    // Lock the looper to the clip's groove so the band and recordings land in time with it.
    if (!state.pattern.layers.length && !state.transport.playing) {
      state.pattern.bpm = labels.bpm;
      startTransport(false, t0 + (labels.playStart - src.loopStart));
    }
    banner('');
    setGuide(`Sample mode: a recorded tap clip is playing (made with sound synthesis, not a real desk). It already learned the clip's 15 teach taps, so every tap now plays a drum. Press <b>Record</b> to loop it, or <b>Use my mic</b> to teach your own desk.`);
    renderAll();
  } catch (e) {
    banner(e.message, true);
  }
}

function stopSample() {
  if (state.sampleSource) { try { state.sampleSource.stop(); } catch { /* already stopped */ } state.sampleSource.disconnect(); state.sampleSource = null; }
}

// ---------- teach mode ----------
function startTeach(all, objectId) {
  if (state.mode !== 'mic') { banner('Teaching uses your mic. Press Use my mic first.'); return; }
  if (all) {
    state.clf.clear();
    state.rawRec = { chunks: [], start: null, taps: [] };
    state.detector.port.postMessage({ type: 'record', on: true });
  } else {
    state.clf.clear(objectId);
    state.rawRec = null;
    state.detector.port.postMessage({ type: 'record', on: false });
  }
  state.teaching = objectId || state.objects[0].id;
  state.peaks = [];
  promptTeach();
  renderAll();
}

function promptTeach() {
  const o = state.objects.find((x) => x.id === state.teaching);
  if (!o) return;
  const left = TEACH_TAPS - state.clf.count(o.id);
  setGuide(`Tap your <b>${esc(o.name)}</b> ${left} more time${left === 1 ? '' : 's'}. Vary it a little: softer, harder, different spots.`);
}

function teachTap(ev, features) {
  const o = state.objects.find((x) => x.id === state.teaching);
  if (!features) return;
  state.clf.add(o.id, features);
  (state.peaks ||= []).push(ev.peak);
  if (state.rawRec) state.rawRec.taps.push({ t: ev.time, object: o.id });
  playDrum(o.drum, 0.7, 0, { objectId: o.id, live: true });
  drawPadFlower(o.id, features);
  if (state.clf.count(o.id) >= TEACH_TAPS) {
    const next = state.objects.find((x) => state.clf.count(x.id) < TEACH_TAPS);
    state.teaching = next ? next.id : null;
  }
  if (state.teaching) promptTeach();
  else finishTeach();
  renderAll();
}

function finishTeach() {
  const peaks = (state.peaks || []).slice().sort((a, b) => a - b);
  if (peaks.length) state.peakRef.mic = peaks[Math.floor(peaks.length / 2)];
  const st = state.clf.selfTest();
  if (st.accuracy >= 0.9) setGuide('Taught. Now play: every tap triggers its drum. Press <b>Record</b> to start a loop.');
  else setGuide(`Taught, but some taps got mixed up (${Object.keys(st.confusions).join(', ')}). Try tapping those on spots that sound more different, then reteach.`);
  if (state.rawRec) setTimeout(() => { state.detector.port.postMessage({ type: 'record', on: false }); state.lastSaved = state.rawRec; state.rawRec = null; renderAll(); }, 800);
  save();
}

// ---------- live taps ----------
function onDetectorMessage(e) {
  const m = e.data;
  if (m.type === 'level') { renderLevel(m.peak, m.noise); return; }
  if (m.type === 'raw') {
    const r = state.rawRec;
    if (r && r.chunks.length < 60 * 400) { if (r.start === null) r.start = m.start; r.chunks.push(m.data); }
    return;
  }
  if (m.type !== 'tap') return;
  const t0 = performance.now();
  const features = extractFeatures(m.frame, state.ctx.sampleRate);
  if (state.mode === 'mic' && state.teaching) { teachTap(m, features); return; }
  const clf = activeClf();
  if (!isTrained(clf) || !features) return;
  const r = clf.classify(features);
  if (!r) return;
  const obj = state.objects.find((o) => o.id === r.label);
  showConfidence(r);
  show.tap(features, r);
  drawPadFlower(r.label, features);
  if (r.unknown || !obj) return;
  const ref = state.peakRef[state.mode] || 0.2;
  const vel = Math.max(0.15, Math.min(1, 0.8 * Math.pow(m.peak / ref, 0.6)));
  playDrum(obj.drum, vel, 0, { objectId: obj.id, live: true });
  recordHit(m.time, obj.drum, vel);
  const page = (performance.now() - t0) / 1000;
  const waited = state.ctx.currentTime - m.time;
  state.latency.push({ total: waited + outLatency(), wait: m.readyTime - m.time, page, out: outLatency() });
  if (state.latency.length > 20) state.latency.shift();
  renderLatency();
}

// ---------- looper ----------
function stepTime(abs) { return state.transport.start + abs * stepSeconds(state.pattern.bpm); }

function startTransport(countIn = false, startAt = null) {
  const tr = state.transport;
  if (tr.playing) return;
  const now = startAt ?? state.ctx.currentTime + 0.08;
  tr.abs = countIn ? -16 : 0;
  tr.start = now - tr.abs * stepSeconds(state.pattern.bpm);
  tr.bandCache = null;
  tr.playing = true;
  tr.timer = setInterval(schedule, 25);
  schedule();
  requestAnimationFrame(drawLoop);
  renderControls();
}

function stopTransport() {
  const tr = state.transport;
  clearInterval(tr.timer);
  tr.playing = false;
  if (tr.rec) finishRecording(true);
  renderControls();
  drawGrid();
}

function schedule() {
  const tr = state.transport;
  const ctx = state.ctx;
  const horizon = ctx.currentTime + 0.12;
  while (stepTime(tr.abs) < horizon) {
    const when = stepTime(tr.abs);
    const s = ((tr.abs % TOTAL_STEPS) + TOTAL_STEPS) % TOTAL_STEPS;
    const pass = Math.floor(tr.abs / TOTAL_STEPS);
    const counting = tr.rec && tr.abs < tr.rec.startAbs;
    const recordingNow = tr.rec && tr.abs >= tr.rec.startAbs && tr.abs < tr.rec.startAbs + TOTAL_STEPS;
    if (s % 4 === 0 && (counting || (recordingNow && state.metronome))) click(when, s % 16 === 0);
    if (tr.abs >= 0 && state.pattern.band?.style !== 'off') {
      if (s === 0 || !tr.bandCache) tr.bandCache = bandEvents(state.pattern, state.pattern.band);
      for (const ev of tr.bandCache) if (ev.step === s) playBand(ev, when);
    }
    if (tr.abs >= 0) {
      for (const layer of state.pattern.layers) {
        if (layer.muted || (layer.livePass !== undefined && pass < layer.livePass)) continue;
        for (const h of layer.hits) if (h.step === s) playDrum(h.drum, h.vel, when);
      }
    }
    tr.abs++;
  }
  if (tr.rec && ctx.currentTime > tr.rec.end + 0.15) finishRecording(false);
  const chord = currentChord();
  if (chord !== tr.lastChord) { tr.lastChord = chord; renderChord(); }
}

function startRecording() {
  if (!state.ctx) { banner('Press Try the sample or Use my mic first.'); return; }
  if (!isTrained()) { banner('Teach it your three objects first, then record.'); return; }
  if (state.pattern.layers.length >= MAX_LAYERS) { banner(`The loop already has ${MAX_LAYERS} layers. Delete one to record another.`); return; }
  const tr = state.transport;
  let startAbs;
  if (!tr.playing) { startTransport(true); startAbs = 0; }
  else {
    // start at the next loop boundary that leaves at least one bar of count-in
    startAbs = Math.ceil((tr.abs + 16) / TOTAL_STEPS) * TOTAL_STEPS;
  }
  const layer = newLayer();
  layer.livePass = startAbs / TOTAL_STEPS + 1;
  layer.recording = true;
  state.pattern.layers.push(layer);
  const sp = stepSeconds(state.pattern.bpm);
  tr.rec = { layer, startAbs, start: stepTime(startAbs), end: stepTime(startAbs + TOTAL_STEPS) + sp / 2, errors: [] };
  renderAll();
}

function recordHit(time, drum, vel) {
  const rec = state.transport.rec;
  if (!rec || time < rec.start - stepSeconds(state.pattern.bpm) / 2 || time >= rec.end) return;
  const step = quantize(time, rec.start, state.pattern.bpm);
  if (step === null) return;
  addHit(rec.layer, step, drum, vel);
  state.transport.bandCache = null;
  rec.errors.push(Math.abs(timingError(time, rec.start, state.pattern.bpm)));
  renderLayers();
}

function finishRecording(stopped) {
  const rec = state.transport.rec;
  if (!rec) return;
  state.transport.rec = null;
  rec.layer.recording = false;
  if (!rec.layer.hits.length) {
    state.pattern.layers = state.pattern.layers.filter((l) => l !== rec.layer);
    $('recStatus').textContent = stopped ? 'Recording stopped. No taps were caught.' : 'No taps were caught in that take.';
  } else {
    const avg = rec.errors.reduce((a, b) => a + b, 0) / rec.errors.length;
    $('recStatus').textContent = `Layer ${state.pattern.layers.indexOf(rec.layer) + 1}: ${rec.layer.hits.length} hits snapped to the beat (you were off by ${avg.toFixed(0)} ms on average).`;
  }
  state.transport.bandCache = null;
  save();
  renderAll();
}

// ---------- export ----------
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportWav() {
  const sr = 44100;
  download(encodeWav(renderPattern(state.pattern, { sampleRate: sr, bandEvents: bandEvents(state.pattern, state.pattern.band) }), sr), `desk-drummer-${state.pattern.kit}-${state.pattern.bpm}bpm.wav`, 'audio/wav');
}
function exportMidi() { download(patternToMidi(state.pattern, { bandEvents: bandEvents(state.pattern, state.pattern.band) }), `desk-drummer-${state.pattern.bpm}bpm.mid`, 'audio/midi'); }
async function shareLink() {
  const url = `${location.origin}${location.pathname}#b=${encodePattern(state.pattern)}`;
  history.replaceState(null, '', url);
  const out = $('shareOut');
  out.value = url; out.hidden = false;
  try { await navigator.clipboard.writeText(url); banner('Share link copied. Anyone who opens it hears this loop.'); }
  catch { out.select(); banner('Copy the link below to share this loop.'); }
}
function saveSampleFiles() {
  const r = state.lastSaved;
  if (!r || !r.chunks.length) return;
  const n = r.chunks.reduce((a, c) => a + c.length, 0);
  const all = new Float32Array(n);
  let o = 0; for (const c of r.chunks) { all.set(c, o); o += c.length; }
  const sr = state.ctx.sampleRate;
  download(encodeWav(all, sr), 'desk-taps.wav', 'audio/wav');
  const labels = {
    synthetic: false,
    note: 'Recorded in the Desk Drummer app (teach taps only).',
    sampleRate: sr,
    objects: state.objects.map((x) => x.id),
    drums: Object.fromEntries(state.objects.map((x) => [x.id, DRUMS[x.drum]])),
    bpm: state.pattern.bpm,
    taps: r.taps.map((t) => ({ t: +(t.t - r.start).toFixed(4), object: t.object, part: 'teach' })),
  };
  setTimeout(() => download(new TextEncoder().encode(JSON.stringify(labels, null, 2)), 'desk-taps.json', 'application/json'), 400);
}

// ---------- rendering ----------
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function setGuide(html) { $('guide').innerHTML = html; }
function banner(text, error = false) {
  const b = $('banner');
  b.hidden = !text; b.textContent = text || ''; b.classList.toggle('error', error);
  if (text && !error) { clearTimeout(banner.t); banner.t = setTimeout(() => { b.hidden = true; }, 5000); }
}

function renderPads() {
  const wrap = $('pads');
  if (wrap.children.length !== state.objects.length || wrap.dataset.ids !== state.objects.map((o) => o.id).join(',')) {
    wrap.dataset.ids = state.objects.map((o) => o.id).join(',');
    wrap.innerHTML = state.objects.map((o, i) => `
      <div class="pad" data-i="${i}">
        <div class="flash"></div>
        <header>
          <input class="name" aria-label="Object name" maxlength="20" />
          <select aria-label="Drum">${DRUMS.map((d, k) => `<option value="${k}">${DRUM_LABEL[d]}</option>`).join('')}</select>
          ${i >= 3 ? '<button class="small ghost remove" title="Remove this object" aria-label="Remove this object">✕</button>' : ''}
        </header>
        <div class="pad-body">
          <button class="drumbtn" title="Play this drum (key ${i + 1})"></button>
          <canvas class="flower" width="72" height="72" title="This object's sound fingerprint"></canvas>
        </div>
        <div class="dots">${'<i></i>'.repeat(TEACH_TAPS)}<button class="small teach">Teach</button></div>
        <div class="conf"><span></span></div>
        <div class="conf-label">&nbsp;</div>
      </div>`).join('');
    wrap.querySelectorAll('.pad').forEach((el) => {
      const i = +el.dataset.i;
      el.querySelector('.name').addEventListener('change', (e) => { state.objects[i].name = e.target.value.trim() || state.objects[i].name; save(); renderAll(); });
      el.querySelector('select').addEventListener('change', (e) => { state.objects[i].drum = +e.target.value; save(); renderAll(); });
      el.querySelector('.drumbtn').addEventListener('click', async () => { await ensureAudio(); playDrum(state.objects[i].drum, 0.85, 0, { objectId: state.objects[i].id, live: true }); });
      el.querySelector('.teach').addEventListener('click', () => startTeach(false, state.objects[i].id));
      el.querySelector('.remove')?.addEventListener('click', () => removeObject(i));
    });
  }
  const clf = activeClf();
  const fps = fingerprints(clf);
  wrap.querySelectorAll('.pad').forEach((el) => {
    const o = state.objects[+el.dataset.i];
    const drum = DRUMS[o.drum];
    el.style.setProperty('--c', DRUM_COLORS[drum]);
    const name = el.querySelector('.name');
    if (document.activeElement !== name) name.value = o.name;
    el.querySelector('select').value = String(o.drum);
    el.querySelector('.drumbtn').textContent = DRUM_LABEL[drum];
    const c = clf ? clf.count(o.id) : 0;
    el.querySelectorAll('.dots i').forEach((d, k) => d.classList.toggle('on', k < c));
    el.classList.toggle('teaching', state.teaching === o.id);
    const tb = el.querySelector('.teach');
    tb.disabled = state.mode !== 'mic';
    tb.textContent = c >= TEACH_TAPS ? 'Reteach' : 'Teach';
    paintFlower(el.querySelector('.flower'), fps[o.id], null, DRUM_COLORS[drum]);
  });
  $('btnAddObject').disabled = state.objects.length >= MAX_OBJECTS || !!state.teaching;
}

function paintFlower(cv, avg, live, color) {
  if (!cv) return;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  if (avg) drawFlower(g, avg, 36, 36, 32, color, { alpha: 0.9 });
  else { g.strokeStyle = color; g.globalAlpha = 0.5; g.setLineDash([3, 5]); g.beginPath(); g.arc(36, 36, 20, 0, Math.PI * 2); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
  if (live) drawFlower(g, live, 36, 36, 32, '#fff4e0', { alpha: 0.9, fill: false, width: 1.5 });
}

function drawPadFlower(objectId, features) {
  const i = state.objects.findIndex((o) => o.id === objectId);
  const el = document.querySelectorAll('.pad')[i];
  if (!el || !features) return;
  const o = state.objects[i];
  paintFlower(el.querySelector('.flower'), fingerprints(activeClf())[o.id], Array.from(features).slice(0, 20), DRUM_COLORS[DRUMS[o.drum]]);
}

function addObject() {
  if (state.objects.length >= MAX_OBJECTS) return;
  const used = new Set(state.objects.map((o) => o.name));
  const pick = EXTRA_OBJECTS.find((x) => !used.has(x.name)) || { name: `Object ${state.objects.length + 1}`, drum: 3 };
  let n = state.objects.length + 1;
  while (state.objects.some((o) => o.id === `obj${n}`)) n++;
  const o = { id: `obj${n}`, name: pick.name, drum: pick.drum };
  state.objects.push(o);
  save();
  renderAll();
  if (state.mode === 'mic') startTeach(false, o.id);
  else setGuide(`Added <b>${esc(o.name)}</b>. Press <b>Use my mic</b> to teach it.`);
}

function removeObject(i) {
  if (i < 3 || state.teaching) return;
  const [o] = state.objects.splice(i, 1);
  state.clf.clear(o.id);
  save();
  renderAll();
}

function flashDrum(drum) {
  document.querySelectorAll('.pad').forEach((el) => {
    if (state.objects[+el.dataset.i].drum !== drum) return;
    el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit');
  });
}

function showConfidence(r) {
  document.querySelectorAll('.pad').forEach((el) => {
    const o = state.objects[+el.dataset.i];
    const s = r.scores[o.id] || 0;
    el.querySelector('.conf span').style.width = `${Math.round(s * 100)}%`;
    el.querySelector('.conf-label').textContent = o.id === r.label
      ? (r.unknown ? `didn't sound like any of them (closest: ${Math.round(s * 100)}%)` : `${Math.round(s * 100)}% sure`) : ' ';
  });
}

function renderSeparation() {
  const el = $('separation');
  const clf = activeClf();
  if (!isTrained(clf)) {
    el.className = 'pill muted';
    el.textContent = state.mode === 'mic' && state.teaching ? 'teaching…' : 'not taught yet';
    return;
  }
  const st = clf.selfTest();
  const pct = Math.round(st.accuracy * 100);
  el.className = `pill ${pct >= 90 ? 'good' : 'warn'}`;
  el.textContent = pct >= 90 ? `tells them apart: ${pct}% of teach taps` : `${pct}% of teach taps told apart; try reteaching`;
}

function renderLevel(peak, noise) {
  const toPct = (v) => Math.max(0, Math.min(100, ((20 * Math.log10(v + 1e-6) + 60) / 60) * 100));
  $('levelBar').style.width = `${toPct(peak)}%`;
  $('noiseMark').style.left = `${toPct(noise)}%`;
}

function renderLatency() {
  const L = state.latency;
  if (!L.length) return;
  const avg = (k) => (L.reduce((a, x) => a + x[k], 0) / L.length) * 1000;
  const total = avg('total'), wait = avg('wait'), out = avg('out');
  const page = Math.max(0, total - wait - out);
  $('latency').innerHTML = `latency ≈ <b>${total.toFixed(0)} ms</b> <span title="listening to the tap + page + speakers; the mic adds a little more that browsers can't report">(${wait.toFixed(0)} listen · ${page < 1 ? '<1' : page.toFixed(0)} page · ${out.toFixed(0)} speakers)</span>`;
}

function renderControls() {
  const tr = state.transport;
  $('btnPlay').textContent = tr.playing ? '■ Stop' : '▶ Play';
  $('btnPlay').disabled = !totalHits(state.pattern) && !tr.playing && !tr.rec && state.pattern.band?.style === 'off';
  const rb = $('btnRecord');
  rb.classList.toggle('on', !!tr.rec);
  rb.textContent = tr.rec ? '● Recording…' : `● Record layer ${Math.min(state.pattern.layers.length + 1, MAX_LAYERS)}`;
  rb.disabled = !tr.rec && state.pattern.layers.length >= MAX_LAYERS;
  const has = totalHits(state.pattern) > 0;
  for (const id of ['btnWav', 'btnMidi', 'btnShare', 'btnClear']) $(id).disabled = !has;
  $('btnReteachAll').disabled = state.mode !== 'mic';
  $('btnSaveSample').disabled = !(state.lastSaved && state.lastSaved.chunks.length);
  $('bpm').value = state.pattern.bpm; $('bpmSlider').value = state.pattern.bpm;
  $('bpm').disabled = $('bpmSlider').disabled = !!tr.rec;
  $('headphones').checked = state.headphones;
  $('metronome').checked = state.metronome;
  document.querySelectorAll('#kits button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.kit === state.pattern.kit)));
  $('stageTitle').textContent = state.mode === 'sample' ? 'Sample mode' : state.mode === 'mic' ? 'Your desk band' : 'Your desk band';
}

function renderLayers() {
  const ol = $('layers');
  ol.innerHTML = state.pattern.layers.map((l, i) => `
    <li class="${l.muted ? 'muted' : ''}">
      <span class="sw" style="background:${LAYER_COLORS[i]}"></span>
      <span class="grow">Layer ${i + 1}: ${l.hits.length} hit${l.hits.length === 1 ? '' : 's'}${l.recording ? ' (recording)' : ''}</span>
      <button class="small" data-act="mute" data-i="${i}">${l.muted ? 'Unmute' : 'Mute'}</button>
      <button class="small ghost" data-act="del" data-i="${i}" ${l.recording ? 'disabled' : ''}>Delete</button>
    </li>`).join('');
  drawGrid();
}

function drawGrid(playStep = -1) {
  const cv = $('grid');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 600, h = cv.clientHeight || 120;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const padL = 50, rowH = (h - 12) / DRUMS.length, cw = (w - padL - 6) / TOTAL_STEPS;
  g.font = '11px system-ui'; g.fillStyle = '#a8b3cf'; g.textBaseline = 'middle';
  DRUMS.forEach((d, r) => g.fillText(DRUM_LABEL[d], 6, 6 + rowH * r + rowH / 2));
  for (let s = 0; s < TOTAL_STEPS; s++) {
    const x = padL + s * cw;
    g.fillStyle = s % 16 === 0 ? '#3a5390' : s % 4 === 0 ? '#2a3f72' : '#1a2850';
    g.fillRect(x, 4, 1, h - 8);
  }
  state.pattern.layers.forEach((l, li) => {
    if (l.muted) g.globalAlpha = 0.25;
    g.fillStyle = LAYER_COLORS[li];
    for (const hit of l.hits) {
      const x = padL + hit.step * cw + 1, y = 6 + rowH * hit.drum + rowH * (0.12 + li * 0.2);
      g.fillRect(x, y, Math.max(2, cw - 2), rowH * 0.18);
    }
    g.globalAlpha = 1;
  });
  if (playStep >= 0) { g.fillStyle = 'rgba(255,244,224,.85)'; g.fillRect(padL + playStep * cw, 2, Math.max(2, cw * 0.3), h - 4); }
}

function drawLoop() {
  const tr = state.transport;
  if (!tr.playing) return;
  const pos = (state.ctx.currentTime - outLatency() - tr.start) / stepSeconds(state.pattern.bpm);
  const step = pos >= 0 ? Math.floor(pos) % TOTAL_STEPS : -1;
  drawGrid(step);
  if (tr.rec) {
    const bar = Math.floor((pos - tr.rec.startAbs) / 16) + 1;
    $('recStatus').textContent = pos < tr.rec.startAbs ? `Count-in… ${Math.ceil((tr.rec.startAbs - pos) / 4)}` : `Recording layer ${state.pattern.layers.indexOf(tr.rec.layer) + 1}: bar ${Math.min(4, bar)} of 4. Tap along!`;
  }
  requestAnimationFrame(drawLoop);
}

function renderKits() {
  $('kits').innerHTML = KIT_IDS.map((k) => `<button role="radio" data-kit="${k}" title="${KITS[k].blurb}">${KITS[k].name}</button>`).join('');
  $('kits').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { state.pattern.kit = b.dataset.kit; save(); renderControls(); }));
}

function currentStepPos() {
  const tr = state.transport;
  if (!tr.playing || !state.ctx) return -1;
  const pos = (state.ctx.currentTime - outLatency() - tr.start) / stepSeconds(state.pattern.bpm);
  return pos >= 0 ? pos : -1;
}
function currentChord() {
  const b = state.pattern.band;
  if (!b || b.style === 'off') return '';
  const pos = currentStepPos();
  return chordNameAt(b, pos >= 0 ? Math.floor(pos) % TOTAL_STEPS : 0);
}
function renderChord() { $('chord').textContent = currentChord() ? `now: ${currentChord()}` : ''; }

function renderBand() {
  const b = state.pattern.band || { style: 'off' };
  $('bandStyle').innerHTML = BAND_IDS.map((id) => `<option value="${id}">${BAND_STYLES[id].name}</option>`).join('');
  $('bandStyle').value = b.style;
  const key = b.key ?? BAND_STYLES[b.style]?.key ?? 0;
  $('bandKey').innerHTML = KEYS.map((k, i) => `<option value="${i}">${k}</option>`).join('');
  $('bandKey').value = String(key);
  $('bandKey').disabled = b.style === 'off';
  renderChord();
}

// ---------- show mode ----------
const show = new Show(document.getElementById('showCanvas'), {
  state: () => state,
  objects: () => (state.mode === 'sample' ? neededObjects() : state.objects),
  clf: () => activeClf(),
  analyser: () => state.analyser,
  chord: () => currentChord(),
  stepPos: () => currentStepPos(),
  kitName: () => KITS[state.pattern.kit].name,
  latency: () => (state.latency.length ? Math.round((state.latency.reduce((a, x) => a + x.total, 0) / state.latency.length) * 1000) : null),
});
function openShow() {
  const ov = $('showMode');
  ov.hidden = false;
  show.start();
  ov.requestFullscreen?.().catch(() => {});
}
function closeShow() {
  $('showMode').hidden = true;
  show.stop();
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function renderAll() { renderPads(); renderSeparation(); renderControls(); renderLayers(); renderBand(); }

// ---------- events ----------
function setBpm(v) {
  const tr = state.transport;
  const bpm = clampBpm(v);
  if (tr.playing && state.ctx) {
    const pos = (state.ctx.currentTime - tr.start) / stepSeconds(state.pattern.bpm);
    tr.start = state.ctx.currentTime - pos * stepSeconds(bpm);
    tr.abs = Math.ceil(pos);
  }
  state.pattern.bpm = bpm;
  save(); renderControls();
}

function wire() {
  $('btnSample').addEventListener('click', startSample);
  $('btnShow').addEventListener('click', openShow);
  $('btnShowExit').addEventListener('click', closeShow);
  $('showCanvas').addEventListener('click', async () => { await ensureAudio(); });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !$('showMode').hidden) closeShow(); });
  $('btnAddObject').addEventListener('click', addObject);
  $('bandStyle').addEventListener('change', (e) => { state.pattern.band = { style: e.target.value, key: null }; state.transport.bandCache = null; save(); renderBand(); });
  $('bandKey').addEventListener('change', (e) => { state.pattern.band = { ...state.pattern.band, key: +e.target.value }; state.transport.bandCache = null; save(); renderBand(); });
  $('btnMic').addEventListener('click', startMic);
  $('btnPlay').addEventListener('click', async () => { await ensureAudio(); state.transport.playing ? stopTransport() : startTransport(false); });
  $('btnRecord').addEventListener('click', async () => { if (state.transport.rec) { finishRecording(true); return; } await ensureAudio(); startRecording(); });
  $('btnReteachAll').addEventListener('click', () => startTeach(true));
  $('btnSaveSample').addEventListener('click', saveSampleFiles);
  $('btnWav').addEventListener('click', exportWav);
  $('btnMidi').addEventListener('click', exportMidi);
  $('btnShare').addEventListener('click', shareLink);
  $('btnClear').addEventListener('click', () => { if (state.transport.rec) return; state.pattern.layers = []; save(); renderAll(); $('recStatus').textContent = ''; });
  $('bpm').addEventListener('change', (e) => setBpm(e.target.value));
  $('bpmSlider').addEventListener('input', (e) => setBpm(e.target.value));
  $('headphones').addEventListener('change', (e) => { state.headphones = e.target.checked; save(); });
  $('metronome').addEventListener('change', (e) => { state.metronome = e.target.checked; save(); });
  $('layers').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const i = +b.dataset.i;
    if (b.dataset.act === 'mute') state.pattern.layers[i].muted = !state.pattern.layers[i].muted;
    if (b.dataset.act === 'del') state.pattern.layers.splice(i, 1);
    state.transport.bandCache = null;
    save(); renderAll();
  });
  window.addEventListener('keydown', async (e) => {
    if (e.target?.matches?.('input, select, textarea')) return;
    const n = +e.key;
    if (n >= 1 && n <= state.objects.length) { await ensureAudio(); const o = state.objects[n - 1]; playDrum(o.drum, 0.85, 0, { objectId: o.id, live: true }); }
    else if (e.key === 'Escape' && !$('showMode').hidden) closeShow();
    else if (e.key.toLowerCase() === 'f') { $('showMode').hidden ? openShow() : closeShow(); }
    else if (e.key === ' ') { e.preventDefault(); $('btnPlay').click(); }
    else if (e.key.toLowerCase() === 'r') $('btnRecord').click();
  });
  window.addEventListener('resize', () => drawGrid());
}

function loadSharedBeat() {
  const m = location.hash.match(/[#&]b=([A-Za-z0-9_-]+)/);
  if (!m) return;
  try {
    const p = decodePattern(m[1]);
    state.pattern = { ...p, band: p.band || { style: 'off', key: null }, layers: p.layers };
    banner(`Shared beat loaded (${totalHits(p)} hits, ${p.bpm} BPM, ${KITS[p.kit].name} kit). Press Play.`);
  } catch {
    banner('That share link is broken or from a newer version, so it was ignored.', true);
  }
}

load();
loadSharedBeat();
renderKits();
wire();
renderAll();
window.__deskDrummer = state; // handy for poking around in the console
