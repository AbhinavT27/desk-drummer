// wav.js: 16-bit PCM WAV encode/decode (decode also reads 32-bit float).

export function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

// Returns {sampleRate, channels, samples: Float32Array (first channel mixed with others)}.
export function decodeWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (bytes.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let off = 12, fmt = null;
  while (off + 8 <= bytes.byteLength) {
    const id = tag(off), size = v.getUint32(off + 4, true);
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(off + 8, true), channels: v.getUint16(off + 10, true), sampleRate: v.getUint32(off + 12, true), bits: v.getUint16(off + 22, true) };
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data before fmt');
      const { channels, bits, format } = fmt;
      const bps = bits / 8;
      const frames = Math.floor(size / (bps * channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) {
          const p = off + 8 + (i * channels + c) * bps;
          if (format === 3 && bits === 32) s += v.getFloat32(p, true);
          else if (bits === 16) s += v.getInt16(p, true) / 32768;
          else if (bits === 24) { const b = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16); s += b / 8388608; }
          else throw new Error(`unsupported WAV: ${bits}-bit format ${format}`);
        }
        out[i] = s / channels;
      }
      return { sampleRate: fmt.sampleRate, channels, samples: out };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}
