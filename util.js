// util.js — DOM helpers, formatting, text repair, MIME lookup, object-URL scopes.
// All archive-derived text is inserted with textContent / createTextNode only (never innerHTML).

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  appendKids(el, kids);
  return el;
}

export function appendKids(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/* ---------- Icons (static, trusted SVG strings) ---------- */
const PATHS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  reels: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M3 9h18M9 3l3 6M15 3l3 6"/><path d="M10.5 12.5v5l4.5-2.5z"/>',
  message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>',
  chevR: '<path d="M9 5l7 7-7 7"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
  grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  heart: '<path d="M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z"/>',
  layers: '<rect x="8" y="3" width="13" height="13" rx="2"/><path d="M16 20H5a2 2 0 0 1-2-2V8"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M8 11h6"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  zip: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v8M10 8h2M12 12h2M10 16h4"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.5 4.3 4.3 0 0 1 17.5 18z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  file: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  google: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
};
const tpl = document.createElement('template');
export function icon(name, cls = '') {
  tpl.innerHTML = `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>`;
  return tpl.content.firstElementChild.cloneNode(true);
}

/* ---------- Text / dates ---------- */
// Instagram exports write UTF-8 bytes as Latin-1 escapes ("Ã©" instead of "é"). Repair when valid.
export function fixText(s) {
  if (typeof s !== 'string' || !/[\u0080-ÿ]/.test(s)) return s;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) return s;
  try {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch { return s; }
}

export function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') {
    if (/^\d+$/.test(v)) v = Number(v); else { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  return v < 1e11 ? v * 1000 : v; // seconds vs milliseconds
}

export function fmtDate(ms, long = false) {
  if (!ms) return 'Date unavailable';
  return new Date(ms).toLocaleDateString(undefined, long ? { year: 'numeric', month: 'long', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}
export function fmtDateTime(ms) {
  if (!ms) return 'Date unavailable';
  return new Date(ms).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function fmtTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
export const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString());

export function safeHref(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

/* ---------- Paths / MIME ---------- */
export function normPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
}
export const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirName = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const extOf = (p) => { const b = baseName(p); const i = b.lastIndexOf('.'); return i < 0 ? '' : b.slice(i + 1).toLowerCase(); };

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', mkv: 'video/x-matroska',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', avi: 'video/x-msvideo', jfif: 'image/jpeg', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', flac: 'audio/flac', amr: 'audio/amr', wma: 'audio/x-ms-wma', mka: 'audio/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg',
  json: 'application/json', html: 'text/html', htm: 'text/html', txt: 'text/plain', zip: 'application/zip',
};
export const mimeFor = (p) => MIME[extOf(p)] || 'application/octet-stream';
export function kindOfPath(p) {
  const m = mimeFor(p);
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'other';
}

/* ---------- Object URLs ---------- */
export class UrlScope {
  constructor() { this.urls = new Set(); }
  make(blob) { const u = URL.createObjectURL(blob); this.urls.add(u); return u; }
  revoke(u) { if (this.urls.delete(u)) URL.revokeObjectURL(u); }
  dispose() { for (const u of this.urls) URL.revokeObjectURL(u); this.urls.clear(); }
}

/* ---------- Concurrency limiter ---------- */
export function createLimiter(max) {
  let active = 0; const q = [];
  const next = () => {
    if (active >= max || !q.length) return;
    active++;
    const { fn, res, rej } = q.shift();
    fn().then(res, rej).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}

export const tick = () => new Promise((r) => setTimeout(r, 0));
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- Per-view context: lazy loading + cleanup ---------- */
export class ViewCtx {
  constructor() {
    this.scope = new UrlScope();
    this.dead = false;
    this.observers = [];
    this.cleanups = [];
  }
  lazy(el, cb, margin = '400px') {
    if (!this.io) {
      this.io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          this.io.unobserve(e.target);
          const fn = this.map.get(e.target);
          this.map.delete(e.target);
          if (fn && !this.dead) fn();
        }
      }, { rootMargin: margin });
      this.map = new WeakMap();
      this.observers.push(this.io);
    }
    this.map.set(el, cb);
    this.io.observe(el);
  }
  onDispose(fn) { this.cleanups.push(fn); }
  dispose() {
    this.dead = true;
    for (const o of this.observers) o.disconnect();
    for (const c of this.cleanups) { try { c(); } catch { /* ignore */ } }
    this.scope.dispose();
  }
}

export class UserError extends Error {
  constructor(code, message) { super(message); this.code = code; this.userMessage = message; }
}
