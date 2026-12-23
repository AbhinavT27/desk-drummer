// share.js: pack a beat into a short URL-safe string so a link can carry it. No server.
// v2 (current): 6 drums, backing band style and key. v1 links still open.
import { KIT_IDS, DRUMS } from './synth.js';
import { BAND_IDS, BAND_STYLES } from './band.js';
import { MAX_LAYERS, TOTAL_STEPS, clampBpm } from './pattern.js';

function toB64Url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64Url(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad characters');
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function encodePattern(p) {
  const band = p.band || { style: 'off' };
  const styleIdx = Math.max(0, BAND_IDS.indexOf(band.style));
  const key = band.key ?? BAND_STYLES[band.style]?.key ?? 0;
  const bytes = [2, clampBpm(p.bpm), Math.max(0, KIT_IDS.indexOf(p.kit)), (styleIdx & 7) | ((key % 12) << 3), Math.min(MAX_LAYERS, p.layers.length)];
  for (const layer of p.layers.slice(0, MAX_LAYERS)) {
    const hits = layer.hits.slice(0, 127);
    bytes.push((layer.muted ? 0x80 : 0) | hits.length);
    for (const h of hits) {
      const v = Math.max(1, Math.min(127, Math.round(h.vel * 127)));
      const word = ((h.step & 63) << 10) | ((h.drum & 7) << 7) | v;
      bytes.push(word >> 8, word & 255);
    }
  }
  return toB64Url(bytes);
}

export function decodePattern(str) {
  const b = fromB64Url(String(str || ''));
  if (b.length < 4 || (b[0] !== 1 && b[0] !== 2)) throw new Error('unknown beat format');
  const version = b[0];
  let i = 1;
  const bpm = clampBpm(b[i++]);
  const kit = KIT_IDS[b[i++]];
  if (!kit) throw new Error('unknown kit');
  let band = { style: 'off' };
  if (version === 2) {
    const bb = b[i++];
    const style = BAND_IDS[bb & 7];
    const key = bb >> 3;
    if (!style || key > 11) throw new Error('unknown band');
    band = { style, key };
  }
  if (i >= b.length) throw new Error('beat is cut short');
  const n = b[i++];
  if (n > MAX_LAYERS) throw new Error('too many layers');
  const layers = [];
  for (let l = 0; l < n; l++) {
    if (i >= b.length) throw new Error('beat is cut short');
    const head = b[i++];
    const count = head & 0x7f;
    const layer = { muted: !!(head & 0x80), hits: [] };
    for (let h = 0; h < count; h++) {
      if (i + 2 > b.length) throw new Error('beat is cut short');
      let step, drum, v;
      if (version === 1) { const a = b[i++]; v = b[i++]; step = a >> 2; drum = a & 3; }
      else { const w = (b[i++] << 8) | b[i++]; step = w >> 10; drum = (w >> 7) & 7; v = w & 127; }
      if (step >= TOTAL_STEPS || drum >= DRUMS.length || v < 1 || v > 127) throw new Error('bad hit');
      layer.hits.push({ step, drum, vel: v / 127 });
    }
    layers.push(layer);
  }
  if (i !== b.length) throw new Error('extra bytes');
  return { bpm, kit, band, layers };
}
