// dsp.js: small, dependency-free signal processing used by the browser and the Node tests.
// Everything here is pure: arrays in, numbers out.

export const FRAME_SIZE = 1024; // samples analysed per tap (about 21-23 ms)
export const PREROLL = 64; // samples kept from just before the onset

const hannCache = new Map();
export function hann(n) {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    hannCache.set(n, w);
  }
  return w;
}

// In-place iterative radix-2 FFT. re/im length must be a power of two.
export function fft(re, im) {
  const n = re.length;
  if (n & (n - 1)) throw new Error('fft size must be a power of two');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

// Power spectrum (n/2+1 bins) of a Hann-windowed frame.
export function powerSpectrum(frame, n = frame.length) {
  const w = hann(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (frame[i] || 0) * w[i];
  fft(re, im);
  const p = new Float64Array(n / 2 + 1);
  for (let i = 0; i <= n / 2; i++) p[i] = re[i] * re[i] + im[i] * im[i];
  return p;
}

const hzToMel = (f) => 2595 * Math.log10(1 + f / 700);
const melToHz = (m) => 700 * (10 ** (m / 2595) - 1);

const melCache = new Map();
export function melFilterbank(n, sampleRate, bands = 20, fmin = 60, fmax = Math.min(12000, sampleRate / 2)) {
  const key = `${n}|${sampleRate}|${bands}|${fmin}|${fmax}`;
  if (melCache.has(key)) return melCache.get(key);
  const bins = n / 2 + 1;
  const mMin = hzToMel(fmin), mMax = hzToMel(fmax);
  const edges = [];
  for (let i = 0; i < bands + 2; i++) edges.push(melToHz(mMin + ((mMax - mMin) * i) / (bands + 1)));
  const binHz = sampleRate / n;
  const filters = [];
  for (let b = 0; b < bands; b++) {
    const lo = edges[b], mid = edges[b + 1], hi = edges[b + 2];
    const f = new Float64Array(bins);
    let sum = 0;
    for (let k = 0; k < bins; k++) {
      const hz = k * binHz;
      let v = 0;
      if (hz > lo && hz <= mid) v = (hz - lo) / (mid - lo);
      else if (hz > mid && hz < hi) v = (hi - hz) / (hi - mid);
      f[k] = v; sum += v;
    }
    if (sum === 0) {
      // Very narrow low band at small FFT sizes: fall back to the nearest bin.
      f[Math.min(bins - 1, Math.round(mid / binHz))] = 1;
    }
    filters.push(f);
  }
  melCache.set(key, filters);
  return filters;
}

function logMel(power, filters) {
  const out = new Float64Array(filters.length);
  for (let b = 0; b < filters.length; b++) {
    const f = filters[b];
    let s = 0;
    for (let k = 0; k < f.length; k++) if (f[k]) s += f[k] * power[k];
    out[b] = Math.log(s + 1e-10);
  }
  return out;
}

export const FEATURE_NAMES = [
  ...Array.from({ length: 20 }, (_, i) => `mel${i}`),
  ...Array.from({ length: 8 }, (_, i) => `late${i}`),
  'centroid', 'rolloff', 'flatness', 'zcr', 'decay',
];

// Feature vector for one tap frame. The values are loudness-invariant: a soft tap
// and a hard tap on the same mug should land close together.
export function extractFeatures(frame, sampleRate) {
  const n = FRAME_SIZE;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = frame[i] || 0;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak < 1e-7) return null; // silence
  for (let i = 0; i < n; i++) x[i] /= peak; // normalise level

  const power = powerSpectrum(x, n);
  const mel = logMel(power, melFilterbank(n, sampleRate, 20));
  const melMean = mel.reduce((a, b) => a + b, 0) / mel.length;
  for (let i = 0; i < mel.length; i++) mel[i] -= melMean; // spectral shape only

  // Second half of the frame, coarse bands: how the tone changes as it rings.
  const half = n / 2;
  const late = powerSpectrum(x.subarray(half), half);
  const lateMel = logMel(late, melFilterbank(half, sampleRate, 8));
  const lateMean = lateMel.reduce((a, b) => a + b, 0) / lateMel.length;
  for (let i = 0; i < lateMel.length; i++) lateMel[i] -= lateMean;

  const binHz = sampleRate / n;
  let total = 0, weighted = 0;
  for (let k = 1; k < power.length; k++) { total += power[k]; weighted += power[k] * k * binHz; }
  const centroid = total > 0 ? weighted / total : 0;
  let acc = 0, rolloffHz = 0;
  for (let k = 1; k < power.length; k++) { acc += power[k]; if (acc >= 0.85 * total) { rolloffHz = k * binHz; break; } }
  let logSum = 0, linSum = 0, cnt = 0;
  for (let k = 1; k < power.length; k++) { logSum += Math.log(power[k] + 1e-12); linSum += power[k]; cnt++; }
  const flatness = Math.exp(logSum / cnt) / (linSum / cnt + 1e-12);
  let zc = 0;
  for (let i = 1; i < n; i++) if ((x[i - 1] >= 0) !== (x[i] >= 0)) zc++;
  let e1 = 0, e2 = 0;
  for (let i = 0; i < half; i++) e1 += x[i] * x[i];
  for (let i = half; i < n; i++) e2 += x[i] * x[i];

  return Float64Array.from([
    ...mel,
    ...lateMel,
    Math.log2(centroid + 1),
    Math.log2(rolloffHz + 1),
    Math.log(flatness + 1e-6),
    zc / n,
    Math.log((e2 + 1e-9) / (e1 + 1e-9)),
  ]);
}

export function peakOf(frame) {
  let p = 0;
  for (let i = 0; i < frame.length; i++) p = Math.max(p, Math.abs(frame[i]));
  return p;
}
