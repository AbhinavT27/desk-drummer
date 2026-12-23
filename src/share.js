// share.js: pack a beat into a short URL-safe string so a link can carry it. No server.
import { KIT_IDS } from './synth.js';
import { MAX_LAYERS, TOTAL_STEPS, clampBpm } from './pattern.js';

const VERSION = 1;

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
  const bytes = [VERSION, clampBpm(p.bpm), Math.max(0, KIT_IDS.indexOf(p.kit)), Math.min(MAX_LAYERS, p.layers.length)];
  for (const layer of p.layers.slice(0, MAX_LAYERS)) {
    const hits = layer.hits.slice(0, 127);
    bytes.push((layer.muted ? 0x80 : 0) | hits.length);
    for (const h of hits) bytes.push(((h.step & 63) << 2) | (h.drum & 3), Math.max(1, Math.min(127, Math.round(h.vel * 127))));
  }
  return toB64Url(bytes);
}

export function decodePattern(str) {
  const b = fromB64Url(String(str || ''));
  if (b.length < 4 || b[0] !== VERSION) throw new Error('unknown beat format');
  let i = 1;
  const bpm = clampBpm(b[i++]);
  const kit = KIT_IDS[b[i++]];
  if (!kit) throw new Error('unknown kit');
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
      const a = b[i++], v = b[i++];
      const step = a >> 2, drum = a & 3;
      if (step >= TOTAL_STEPS || drum > 2 || v < 1 || v > 127) throw new Error('bad hit');
      layer.hits.push({ step, drum, vel: v / 127 });
    }
    layers.push(layer);
  }
  if (i !== b.length) throw new Error('extra bytes');
  return { bpm, kit, layers };
}
