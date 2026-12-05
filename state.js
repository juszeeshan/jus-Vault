// state.js — shared application state and archive access (blobs + thumbnails), one slot per platform.
import { getThumbBlob, putThumbBlob } from './db.js';
import { createLimiter, UserError } from './util.js';

// One slot per platform: { meta, index, source }. `app` is a view of the *current* platform's slot, so the
// screens of a platform can keep reading app.index / app.source / app.meta.
export const states = {};
export const PLATFORM_IDS = ['ig', 'sc', 'wa'];
for (const id of PLATFORM_IDS) states[id] = { meta: null, index: null, source: null };

export const app = {
  p: 'ig',                // current platform id
  listeners: new Set(),
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  emit() { for (const fn of this.listeners) fn(); },
  get slot() { return states[this.p]; },
  get meta() { return states[this.p].meta; }, set meta(v) { states[this.p].meta = v; },
  get index() { return states[this.p].index; }, set index(v) { states[this.p].index = v; },
  get source() { return states[this.p].source; }, set source(v) { states[this.p].source = v; },
  get connected() { return !!states[this.p].source; },
  get hasArchive() { return !!states[this.p].index; },
};

export async function getBlob(path, p = app.p) {
  const st = states[p];
  if (!st.source) throw new UserError('not-connected', 'The original files are not connected. Reconnect your archive from the Import screen.');
  try { return await st.source.getBlob(path); }
  catch (e) {
    if (e instanceof UserError) throw e;
    if (e && (e.name === 'NotFoundError' || e.name === 'NotAllowedError')) throw new UserError('not-connected', 'The original file is no longer accessible. Reconnect your archive from the Import screen.');
    throw new UserError('read-failed', 'This file could not be read from the archive.');
  }
}

/* ---------- Thumbnails (small JPEG previews cached in this browser) ---------- */
const limit = createLimiter(3);
const inflight = new Map();
const THUMB = 320;

export function getThumb(path, type, size = THUMB) {
  const p = app.p, st = states[p];
  if (!st.meta) return Promise.resolve(null);
  const key = `${p}|${st.meta.archiveId}|${path}${size === THUMB ? '' : '|' + size}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    let cached = null;
    try { cached = await getThumbBlob(key, p); } catch { /* storage unavailable */ }
    if (cached) return cached;
    if (!st.source) return null;
    return limit(async () => {
      let blob;
      try {
        const src = await getBlob(path, p);
        blob = type === 'video' ? await videoThumb(src, size) : type === 'image' ? await imageThumb(src, size) : null;
      } catch { return null; }
      if (blob) { try { await putThumbBlob(key, blob, p); } catch { /* quota */ } }
      return blob;
    });
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

async function toJpeg(drawable, w, h, size) {
  const s = Math.min(1, size / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(cw, ch); c.getContext('2d').drawImage(drawable, 0, 0, cw, ch);
    return c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
  }
  const c = document.createElement('canvas'); c.width = cw; c.height = ch; c.getContext('2d').drawImage(drawable, 0, 0, cw, ch);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.72));
}

async function imageThumb(blob, size) {
  const bmp = await createImageBitmap(blob);
  try { return await toJpeg(bmp, bmp.width, bmp.height, size); } finally { bmp.close(); }
}

function videoThumb(blob, size) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata'; v.playsInline = true;
    const finish = (r) => { clearTimeout(timer); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); resolve(r); };
    const timer = setTimeout(() => finish(null), 10000);
    v.onerror = () => finish(null);
    v.onloadeddata = () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); };
    v.onseeked = async () => { try { finish(await toJpeg(v, v.videoWidth || 320, v.videoHeight || 320, size)); } catch { finish(null); } };
    v.src = url;
  });
}
