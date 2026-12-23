// classifier.js: k-nearest-neighbour classifier over standardised feature vectors.
// Trains in a few microseconds from the 5 teach taps per object.

export class TapClassifier {
  constructor({ k = 3, unknownFactor = 6 } = {}) {
    this.k = k;
    this.unknownFactor = unknownFactor;
    this.examples = []; // {label, f}
    this.mean = null; this.std = null; this.scale = 1;
  }

  get labels() { return [...new Set(this.examples.map((e) => e.label))]; }
  count(label) { return this.examples.filter((e) => e.label === label).length; }

  add(label, features) {
    if (!features) return false;
    this.examples.push({ label, f: Float64Array.from(features) });
    this._fit();
    return true;
  }

  clear(label) {
    this.examples = label == null ? [] : this.examples.filter((e) => e.label !== label);
    this._fit();
  }

  toJSON() { return { k: this.k, examples: this.examples.map((e) => ({ label: e.label, f: Array.from(e.f) })) }; }
  static fromJSON(obj) {
    const c = new TapClassifier({ k: obj.k || 3 });
    for (const e of obj.examples || []) if (Array.isArray(e.f)) c.examples.push({ label: e.label, f: Float64Array.from(e.f) });
    c._fit();
    return c;
  }

  _fit() {
    const ex = this.examples;
    if (!ex.length) { this.mean = this.std = null; return; }
    const d = ex[0].f.length;
    const mean = new Float64Array(d), std = new Float64Array(d);
    for (const e of ex) for (let i = 0; i < d; i++) mean[i] += e.f[i] / ex.length;
    for (const e of ex) for (let i = 0; i < d; i++) std[i] += (e.f[i] - mean[i]) ** 2 / ex.length;
    for (let i = 0; i < d; i++) std[i] = Math.sqrt(std[i]) || 1;
    // Floor the spread so one perfectly-consistent feature can't dominate the distance.
    const med = [...std].sort((a, b) => a - b)[Math.floor(d / 2)];
    for (let i = 0; i < d; i++) std[i] = Math.max(std[i], med * 0.25, 1e-6);
    this.mean = mean; this.std = std;
    this.z = ex.map((e) => this._norm(e.f));
    // Typical distance from a tap to its nearest same-object neighbour.
    const nn = [];
    for (let i = 0; i < ex.length; i++) {
      let best = Infinity;
      for (let j = 0; j < ex.length; j++) if (i !== j && ex[j].label === ex[i].label) best = Math.min(best, dist(this.z[i], this.z[j]));
      if (isFinite(best)) nn.push(best);
    }
    nn.sort((a, b) => a - b);
    this.scale = nn.length ? Math.max(nn[Math.floor(nn.length / 2)], 0.5) : 1;
  }

  _norm(f) {
    const z = new Float64Array(f.length);
    for (let i = 0; i < f.length; i++) z[i] = (f[i] - this.mean[i]) / this.std[i];
    return z;
  }

  // Returns {label, confidence (0..1), scores {label: 0..1}, distance, unknown}
  classify(features, { exclude = -1 } = {}) {
    const labels = this.labels;
    if (!features || labels.length === 0) return null;
    const z = this._norm(features);
    const byLabel = {};
    for (let i = 0; i < this.examples.length; i++) {
      if (i === exclude) continue;
      const lab = this.examples[i].label;
      (byLabel[lab] ||= []).push(dist(z, this.z[i]));
    }
    const classDist = {};
    for (const lab of labels) {
      const ds = (byLabel[lab] || []).sort((a, b) => a - b).slice(0, this.k);
      classDist[lab] = ds.length ? ds.reduce((a, b) => a + b, 0) / ds.length : Infinity;
    }
    const raw = {};
    let sum = 0;
    for (const lab of labels) { raw[lab] = Math.exp(-((classDist[lab] / this.scale) ** 2) / 2); sum += raw[lab]; }
    const scores = {};
    let best = null;
    for (const lab of labels) {
      scores[lab] = sum > 0 ? raw[lab] / sum : 1 / labels.length;
      if (best === null || classDist[lab] < classDist[best]) best = lab;
    }
    const distance = classDist[best];
    const unknown = distance > this.unknownFactor * this.scale;
    return { label: best, confidence: scores[best], scores, distance, unknown };
  }

  // Leave-one-out accuracy over the teach taps: a quick "can it tell them apart?" check.
  selfTest() {
    let ok = 0, n = 0;
    const confusions = {};
    for (let i = 0; i < this.examples.length; i++) {
      if (this.count(this.examples[i].label) < 2) continue;
      const r = this.classify(this.examples[i].f, { exclude: i });
      n++;
      if (r && r.label === this.examples[i].label) ok++;
      else if (r) { const key = [this.examples[i].label, r.label].sort().join(' + '); confusions[key] = (confusions[key] || 0) + 1; }
    }
    return { accuracy: n ? ok / n : 0, tested: n, confusions };
  }
}

function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}
