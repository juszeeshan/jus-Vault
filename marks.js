// marks.js — your own review marks (reviewed / starred / flagged) per item, kept separately for each platform.
// Stored locally in IndexedDB; optionally mirrored to your Google Sheet. "Flagged" is only a label for
// your own clean-up: the app never deletes anything.
import { kvGet, kvSet } from './db.js';
import { app, PLATFORM_IDS } from './state.js';

export const FIELDS = { r: 'Reviewed', s: 'Starred', f: 'Flagged' };
const store = Object.fromEntries(PLATFORM_IDS.map((p) => [p, {}]));   // platform -> { key -> string of r/s/f }
const timers = {};

export const keyOf = (item) => { const m = item && item.media && item.media[0]; return m ? (m.path || m.name || null) : null; };
export async function loadMarks(p = app.p) { try { store[p] = (await kvGet('marks', p)) || {}; } catch { store[p] = {}; } }
export function resetMarks(p = app.p) { store[p] = {}; }
export const markString = (key, p = app.p) => (key && store[p][key]) || '';
export const has = (key, f, p = app.p) => markString(key, p).includes(f);
export function counts(p = app.p) { const c = { r: 0, s: 0, f: 0 }; for (const v of Object.values(store[p])) for (const f of 'rsf') if (v.includes(f)) c[f]++; return c; }

export function toggle(key, f) {
  if (!key) return false;
  const p = app.p, marks = store[p];
  const cur = markString(key, p);
  const next = cur.includes(f) ? cur.replace(f, '') : cur + f;
  if (next) marks[key] = next; else delete marks[key];
  clearTimeout(timers[p]);
  timers[p] = setTimeout(() => { kvSet('marks', marks, p).catch(() => {}); }, 300);
  document.dispatchEvent(new CustomEvent('iv-mark', { detail: key }));
  return next.includes(f);
}
