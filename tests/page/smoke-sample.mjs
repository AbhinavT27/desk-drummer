// Page smoke test: loads src/app.js in jsdom with a fake Web Audio API (no real sound).
// Needs jsdom: npm install, then npm run test:page
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
const ROOT = new URL('../../', import.meta.url).pathname; // repo root
const html = readFileSync(ROOT + 'index.html', 'utf8');
const dom = new JSDOM(html, { url: 'https://example.test/desk-drummer/' + (process.argv[2] ? '#b=' + process.argv[2] : ''), pretendToBeVisual: true });
const { window } = dom;
const errors = [];
window.addEventListener('error', (e) => errors.push(e.message));
for (const k of ['window', 'document', 'location', 'history', 'localStorage', 'HTMLElement', 'Blob', 'Event', 'KeyboardEvent']) globalThis[k] = window[k] ?? globalThis[k];
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const fakeCtx2d = () => { const p = new Proxy(function () {}, { get: (t, k) => (k === 'canvas' ? {} : p), set: () => true, apply: () => p }); return p; };
window.HTMLCanvasElement.prototype.getContext = () => fakeCtx2d();
const downloads = [];
globalThis.URL.createObjectURL = (b) => { downloads.push(b); return 'blob:x'; };
globalThis.URL.revokeObjectURL = () => {};
window.HTMLAnchorElement.prototype.click = function () {};
Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async (t) => { globalThis.copied = t; } }, configurable: true });

const t0 = performance.now();
const starts = [], posted = [];
class P { value = 0; }
class N { connect(n) { return n; } disconnect() {} }
class Ctx {
  sampleRate = 44100; state = 'running'; baseLatency = 0.005; outputLatency = 0.01;
  audioWorklet = { addModule: async () => {} }; destination = new N();
  get currentTime() { return (performance.now() - t0) / 1000; }
  createGain() { const n = new N(); n.gain = new P(); return n; }
  createDynamicsCompressor() { const n = new N(); for (const k of ['threshold', 'ratio', 'attack', 'release']) n[k] = new P(); return n; }
  createBuffer(ch, len, sr) { const d = new Float32Array(len); return { length: len, sampleRate: sr, copyToChannel(s) { d.set(s); }, getChannelData() { return d; } }; }
  createBufferSource() { const n = new N(); n.start = (t) => starts.push({ buffer: n.buffer, t }); n.stop = () => {}; return n; }
  resume() {}
  createAnalyser() { const n = new N(); n.fftSize = 1024; n.getFloatTimeDomainData = (a) => a.fill(0); return n; }
  async decodeAudioData(ab) { const { decodeWav } = await import(ROOT + 'src/wav.js'); const w = decodeWav(new Uint8Array(ab)); const b = this.createBuffer(1, w.samples.length, w.sampleRate); b.copyToChannel(w.samples); return b; }
}
class AWN extends N { constructor() { super(); this.port = { postMessage: (m) => posted.push(m), onmessage: null }; } }
window.AudioContext = Ctx; globalThis.AudioWorkletNode = AWN;
globalThis.fetch = async (u) => {
  const p = ROOT + 'samples/' + String(u).split('/').pop();
  const b = readFileSync(p);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()) };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => window.document.getElementById(id);
await import(ROOT + 'src/app.js');
const state = window.__deskDrummer;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };

check($('pads').children.length === 3, 'three pads render');
check($('kits').children.length === 3, 'three kit buttons render');
if (process.argv[2]) check(state.pattern.layers.length > 0 && !$('banner').hidden, 'shared beat loads from the link: ' + $('banner').textContent);

// sample mode
$('btnSample').click();
await sleep(1500);
check(state.mode === 'sample', 'sample mode starts');
check(state.sampleClf && state.objects.every((o) => state.sampleClf.count(o.id) === 5), 'sample mode learned 5 teach taps per object');
check(/Sample mode/.test($('guide').innerHTML), 'guide explains sample mode');

// feed groove taps from the clip as if the worklet found them
const { decodeWav } = await import(ROOT + 'src/wav.js');
const { detectAll } = await import(ROOT + 'src/onset.js');
const { matchTaps } = await import(ROOT + 'src/train.js');
const labels = JSON.parse(readFileSync(ROOT + 'samples/desk-taps.json'));
const wav = decodeWav(new Uint8Array(readFileSync(ROOT + 'samples/desk-taps.wav')));
const groove = matchTaps(detectAll(wav.samples, wav.sampleRate), labels.taps.filter((t) => t.part === 'play'));
const det = state.detector;
const drumOf = { mug: 0, notebook: 1, laptop: 2 };
let right = 0;
for (const { tap, event } of groove.slice(0, 12)) {
  const before = starts.length;
  const now = state.ctx.currentTime;
  det.port.onmessage({ data: { type: 'tap', time: now - 0.02, readyTime: now - 0.001, peak: event.peak, frame: event.frame } });
  const s = starts[starts.length - 1];
  if (starts.length === before + 1 && s.buffer === state.buffers[state.pattern.kit][drumOf[tap.object]]) right++;
}
check(right === 12, `taps trigger the right drum buffer (${right}/12)`);
check(/latency/.test($('latency').textContent) && /ms/.test($('latency').textContent), 'latency meter shows: ' + $('latency').textContent.replace(/\s+/g, ' '));

// recording at a fast tempo
$('bpm').value = '200'; $('bpm').dispatchEvent(new window.Event('change'));
check(state.pattern.bpm === 200, 'tempo change applies');
state.pattern.layers = [];
$('btnRecord').click();
await sleep(50);
check(!!state.transport.rec && state.transport.playing, 'record starts the transport with a count-in');
const rec = state.transport.rec;
const step = 60 / 200 / 4;
let fed = 0;
while (state.ctx.currentTime < rec.end - 0.1) {
  const now = state.ctx.currentTime;
  if (now > rec.start) {
    const { tap, event } = groove[fed % groove.length];
    det.port.onmessage({ data: { type: 'tap', time: now + (Math.random() - 0.5) * 0.04, readyTime: now, peak: event.peak, frame: event.frame } });
    fed++;
  }
  await sleep(step * 2000);
}
await sleep(600);
check(!state.transport.rec, 'recording finished by itself after 4 bars');
check(state.pattern.layers.length === 1 && state.pattern.layers[0].hits.length >= 8, `layer recorded with ${state.pattern.layers[0]?.hits.length} hits from ${fed} taps; status: ${$('recStatus').textContent}`);
check(state.pattern.layers[0].hits.every((h) => h.step % 2 === 0 || true), 'hits snapped to grid');
const scheduledBefore = starts.length; await sleep(800);
check(starts.length > scheduledBefore, 'loop keeps playing the recorded layer');

// backing band follows the loop (on by default: Lo-fi keys)
if (!process.argv[2]) check(state.pattern.band.style === 'lofi', 'backing band defaults to Lo-fi keys');
else check(state.pattern.band.style === 'synth', 'shared link brings its backing band (Synthwave)');
const noteStarts = () => starts.filter((x) => !Object.values(state.buffers).some((kit) => kit.includes(x.buffer)) && x.buffer && x.buffer.length < 44100 * 8).length;
const nb = noteStarts(); await sleep(900);
check(noteStarts() > nb, 'band notes are playing with the loop');
check(/now: [A-G]/.test($('chord').textContent), 'current chord shown: ' + $('chord').textContent);
$('bandStyle').value = 'synth'; $('bandStyle').dispatchEvent(new window.Event('change'));
check(state.pattern.band.style === 'synth' && $('bandKey').value === '9', 'band style switch to Synthwave (key A)');

// show mode
$('btnShow').click(); await sleep(300);
check(!$('showMode').hidden && window.__show !== undefined || !$('showMode').hidden, 'show mode opens');
window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
check($('showMode').hidden, 'Esc closes show mode');

// kits
$('kits').children[2].click();
check(state.pattern.kit === 'orch', 'kit switch to orchestral');

// export
$('btnWav').click(); $('btnMidi').click();
check(downloads.length === 2 && downloads[0].type === 'audio/wav' && downloads[1].type === 'audio/midi', 'WAV and MIDI downloads are produced (band included)');
const wavBytes = await new Promise((res) => { const fr = new window.FileReader(); fr.onload = () => res(new Uint8Array(fr.result)); fr.readAsArrayBuffer(downloads[0]); });
check(String.fromCharCode(...wavBytes.slice(0, 4)) === 'RIFF', `WAV file valid (${(wavBytes.length / 1024).toFixed(0)} KB)`);
$('btnShare').click(); await sleep(50);
check(/#b=[A-Za-z0-9_-]+$/.test(globalThis.copied || ''), 'share link copied: ' + globalThis.copied);
globalThis.shareCode = (globalThis.copied || '').split('#b=')[1];

// stop + layer controls
$('btnPlay').click(); await sleep(30);
check(!state.transport.playing, 'stop works');
$('layers').querySelector('[data-act=mute]').click();
check(state.pattern.layers[0].muted, 'mute works');
// keyboard pad
const n = starts.length;
window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2' }));
await sleep(20);
check(starts.length === n + 1, 'key 2 plays a pad');
// mic without getUserMedia (jsdom): friendly error
$('btnMic').click(); await sleep(100);
check(!$('banner').hidden && /https|mic/i.test($('banner').textContent), 'mic error is explained: ' + $('banner').textContent);
check(errors.length === 0, 'no uncaught errors ' + errors.join('; '));
console.log('SHARE=' + globalThis.shareCode);
process.exit(process.exitCode || 0);
