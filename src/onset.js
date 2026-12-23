// onset.js: streaming tap detector. Runs inside the AudioWorklet (audio thread)
// and in Node tests. Feed it blocks of samples; it returns finished tap events.
import { FRAME_SIZE, PREROLL } from './dsp.js';

export const DEFAULTS = {
  ratio: 3.2,          // fast envelope must jump this many times above the slow one
  minGate: 0.004,      // absolute floor (about -48 dBFS)
  noiseMult: 4,        // ...and this many times the measured noise floor
  refractoryMs: 70,    // no second tap within this time (about 14 taps/second max)
};

export class OnsetDetector {
  constructor({ sampleRate, frameSize = FRAME_SIZE, preroll = PREROLL, ...opts } = {}) {
    if (!sampleRate) throw new Error('OnsetDetector needs a sampleRate');
    this.sr = sampleRate;
    this.frameSize = frameSize;
    this.preroll = preroll;
    this.opts = { ...DEFAULTS, ...opts };
    this.fastDecay = Math.exp(-1 / (0.003 * sampleRate));
    this.slowCoef = 1 - Math.exp(-1 / (0.035 * sampleRate));
    this.nfUp = 1 - Math.exp(-1 / (2.0 * sampleRate));
    this.hpCoef = Math.exp((-2 * Math.PI * 60) / sampleRate); // 60 Hz one-pole high-pass
    this.refractory = Math.round((this.opts.refractoryMs / 1000) * sampleRate);
    this.warmup = Math.round(0.05 * sampleRate);
    this.ringSize = 512;
    this.ring = new Float32Array(this.ringSize);
    this.reset();
  }

  reset() {
    this.n = 0; // absolute sample counter
    this.seen = 0; // samples since reset; the envelopes need a moment to settle
    this.envF = 0; this.envS = 0; this.noise = 0.001;
    this.hpX = 0; this.hpY = 0;
    this.lastOnset = -Infinity;
    this.pending = []; // taps waiting for the rest of their frame
    this.windows = []; // [from, to) absolute sample ranges where taps are ignored
    this.ring.fill(0);
  }

  setParams(p) { Object.assign(this.opts, p); this.refractory = Math.round((this.opts.refractoryMs / 1000) * this.sr); }

  // Ignore taps that start inside [from, to) (absolute sample indices). Used to stop the
  // drums coming out of the speakers from being heard as new taps.
  suppress(from, to) {
    if (to > from) this.windows.push([from, to]);
    if (this.windows.length > 64) this.windows.splice(0, this.windows.length - 64);
  }

  _suppressed(n) {
    let hit = false;
    this.windows = this.windows.filter(([, to]) => to > n);
    for (const [from, to] of this.windows) if (n >= from && n < to) { hit = true; break; }
    return hit;
  }

  get noiseFloor() { return this.noise; }

  // Process one block. `startIndex` lets the caller pin the absolute sample clock
  // (the worklet passes currentFrame). Returns an array of tap events.
  process(block, startIndex = this.n) {
    this.n = startIndex;
    const out = [];
    const { ratio, minGate, noiseMult } = this.opts;
    for (let i = 0; i < block.length; i++) {
      const raw = block[i];
      // DC / rumble removal
      const y = this.hpCoef * (this.hpY + raw - this.hpX);
      this.hpX = raw; this.hpY = y;
      this.ring[this.n % this.ringSize] = y;

      for (const p of this.pending) { if (p.fill < p.frame.length) p.frame[p.fill++] = y; }

      const a = Math.abs(y);
      const prevS = this.envS;
      this.envF = a > this.envF ? a : this.envF * this.fastDecay;
      this.envS += (this.envF - this.envS) * this.slowCoef;
      if (this.envS < this.noise) this.noise = this.envS; else this.noise += (this.envS - this.noise) * this.nfUp;
      if (this.noise < 1e-5) this.noise = 1e-5;

      const gate = Math.max(minGate, this.noise * noiseMult);
      if (
        this.envF > gate &&
        this.envF > ratio * (prevS + 1e-6) &&
        this.n - this.lastOnset > this.refractory &&
        this.seen > this.warmup
      ) {
        this.lastOnset = this.n;
        if (!this.windows.length || !this._suppressed(this.n)) {
          const frame = new Float32Array(this.frameSize);
          // copy pre-roll from the ring buffer (including this sample)
          for (let k = 0; k < this.preroll; k++) {
            frame[k] = this.ring[(this.n - this.preroll + 1 + k + this.ringSize * 4) % this.ringSize];
          }
          this.pending.push({ index: this.n, frame, fill: this.preroll });
        }
      }

      if (this.pending.length && this.pending[0].fill >= this.frameSize) {
        const p = this.pending.shift();
        let peak = 0;
        for (let k = 0; k < p.frame.length; k++) peak = Math.max(peak, Math.abs(p.frame[k]));
        // readyIndex = the last sample the frame needed: the "listening" part of the latency
        out.push({ index: p.index, time: p.index / this.sr, readyIndex: this.n, frame: p.frame, peak });
      }
      this.n++;
      this.seen++;
    }
    return out;
  }
}

// Convenience for tests and offline tools: run the detector over a whole clip.
export function detectAll(samples, sampleRate, opts = {}, blockSize = 128) {
  const det = new OnsetDetector({ sampleRate, ...opts });
  const events = [];
  for (let i = 0; i < samples.length; i += blockSize) {
    events.push(...det.process(samples.subarray(i, Math.min(samples.length, i + blockSize)), i));
  }
  // flush: pad with silence so the last frame completes
  events.push(...det.process(new Float32Array(FRAME_SIZE), samples.length));
  return events;
}
