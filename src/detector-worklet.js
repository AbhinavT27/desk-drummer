// detector-worklet.js: runs on the audio thread. Finds taps in the mic (or sample)
// signal and posts each tap's audio frame to the page. Optionally streams raw audio
// so the page can save a recording of your teach taps.
import { OnsetDetector } from './onset.js';

class DetectorProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.det = new OnsetDetector({ sampleRate, ...(options.processorOptions || {}) });
    this.recording = false;
    this.meterEvery = Math.round(sampleRate / 30);
    this.meterCount = 0;
    this.meterPeak = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'suppress') this.det.suppress(Math.round(m.from * sampleRate), Math.round(m.to * sampleRate));
      else if (m.type === 'params') this.det.setParams(m.params);
      else if (m.type === 'record') this.recording = !!m.on;
      else if (m.type === 'reset') this.det.reset();
    };
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const events = this.det.process(ch, currentFrame);
    for (const ev of events) {
      this.port.postMessage({
        type: 'tap',
        time: ev.index / sampleRate,
        readyTime: ev.readyIndex / sampleRate,
        peak: ev.peak,
        frame: ev.frame,
        noise: this.det.noiseFloor,
      }, [ev.frame.buffer]);
    }
    if (this.recording) {
      const copy = new Float32Array(ch);
      this.port.postMessage({ type: 'raw', start: currentFrame / sampleRate, data: copy }, [copy.buffer]);
    }
    for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > this.meterPeak) this.meterPeak = a; }
    this.meterCount += ch.length;
    if (this.meterCount >= this.meterEvery) {
      this.port.postMessage({ type: 'level', peak: this.meterPeak, noise: this.det.noiseFloor });
      this.meterCount = 0; this.meterPeak = 0;
    }
    return true;
  }
}

registerProcessor('tap-detector', DetectorProcessor);
