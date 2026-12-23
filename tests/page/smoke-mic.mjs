// Page smoke test: loads src/app.js in jsdom with a fake Web Audio API (no real sound).
// Needs jsdom: npm install, then npm run test:page
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
const ROOT = new URL('../../', import.meta.url).pathname; // repo root
const html = readFileSync(ROOT + 'index.html', 'utf8');
const dom = new JSDOM(html, { url: 'https://example.test/desk-drummer/', pretendToBeVisual: true });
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
Object.defineProperty(window.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({}) }, configurable: true });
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
  createMediaStreamSource() { return new N(); }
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
$('btnMic').click(); await sleep(100);
check(state.mode === 'mic' && state.teaching === 'mug', 'mic mode starts in teach mode on the mug');
check(/Tap your <b>Mug<\/b> 5 more times/.test($('guide').innerHTML), 'guide asks for 5 mug taps');
const { decodeWav } = await import(ROOT + 'src/wav.js');
const { detectAll } = await import(ROOT + 'src/onset.js');
const { matchTaps } = await import(ROOT + 'src/train.js');
const labels = JSON.parse(readFileSync(ROOT + 'samples/desk-taps.json'));
const wav = decodeWav(new Uint8Array(readFileSync(ROOT + 'samples/desk-taps.wav')));
const pairs = matchTaps(detectAll(wav.samples, wav.sampleRate), labels.taps);
const det = state.detector;
// raw audio while teaching
det.port.onmessage({ data: { type: 'raw', start: 1.0, data: wav.samples.slice(0, 44100 * 2) } });
for (const { tap, event } of pairs.filter((p) => p.tap.part === 'teach')) {
  const now = state.ctx.currentTime;
  det.port.onmessage({ data: { type: 'tap', time: now - 0.02, readyTime: now, peak: event.peak, frame: event.frame } });
}
check(state.teaching === null && state.objects.every((o) => state.clf.count(o.id) === 5), 'all three objects taught with 5 taps');
check(/tells them apart: 100%/.test($('separation').textContent), 'separation pill: ' + $('separation').textContent);
check(posted.some((m) => m.type === 'record' && m.on), 'raw recording switched on during teach');
check(posted.some((m) => m.type === 'suppress'), 'speaker guard sends suppress windows without headphones');
await sleep(1000);
check(!$('btnSaveSample').disabled, 'Save my taps as the sample is enabled');
$('btnSaveSample').click(); await sleep(600);
check(downloads.length === 2 && downloads[1].type === 'application/json', 'save sample downloads a WAV and labels');
const before = posted.filter((m) => m.type === 'suppress').length;
$('headphones').checked = true; $('headphones').dispatchEvent(new window.Event('change'));
const { event } = pairs.find((p) => p.tap.part === 'play');
det.port.onmessage({ data: { type: 'tap', time: state.ctx.currentTime, readyTime: state.ctx.currentTime, peak: event.peak, frame: event.frame } });
check(posted.filter((m) => m.type === 'suppress').length === before, 'no speaker guard with headphones on');
check(JSON.parse(localStorage.getItem('deskDrummer.v1')).clf.examples.length === 15, 'teach taps saved in this browser');
// a 4th object: the app asks for 5 taps on it, and pads go up to 6
$('btnAddObject').click(); await sleep(50);
check(state.objects.length === 4 && state.teaching === state.objects[3].id, 'adding an object starts teaching it: ' + state.objects[3].name);
const teachFive = (obj) => { for (const { event } of pairs.filter((p) => p.tap.part === 'play' && p.tap.object === obj).slice(0, 5)) det.port.onmessage({ data: { type: 'tap', time: state.ctx.currentTime, readyTime: state.ctx.currentTime, peak: event.peak, frame: event.frame } }); };
teachFive('mug');
check(state.clf.count(state.objects[3].id) === 5 && state.teaching === null, 'fourth object taught');
$('btnAddObject').click(); await sleep(20); teachFive('notebook');
$('btnAddObject').click(); await sleep(20); teachFive('laptop');
check(state.objects.length === 6 && $('btnAddObject').disabled === true, 'up to 6 objects, then the add button turns off');
document.querySelectorAll('.pad .remove')[2].click();
check(state.objects.length === 5, 'an added object can be removed');
check(document.querySelectorAll('.pad').length === 5 && document.querySelectorAll('.pad .flower').length === 5, 'pads and fingerprint drawings rebuild');
check(errors.length === 0, 'no uncaught errors ' + errors.join('; '));
process.exit(process.exitCode || 0);
