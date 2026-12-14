// viewer.js — full-screen media viewer: swipe / arrow-key navigation, pinch / wheel / double-tap zoom,
// video controls, caption + timestamp, download and open-original. Object URLs are revoked on every
// slide change and on close.

import { h, icon, clear, UrlScope, fmtDateTime, fmtDate, UserError } from './util.js';
import { getBlob, app } from './state.js';
import { toggle, has, keyOf } from './marks.js';

let active = null;

export function openViewer(items, start = 0, { title = '' } = {}) {
  if (active) active.close(true);
  if (!items.length) return;
  active = new Viewer(items, Math.min(Math.max(start, 0), items.length - 1), title);
}

class Viewer {
  constructor(items, index, title) {
    this.items = items; this.i = index; this.title = title;
    this.scope = new UrlScope(); this.token = 0;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.pointers = new Map();
    this.prevFocus = document.activeElement;
    this.build();
    history.pushState({ viewer: true }, '');
    this.onPop = () => this.close(true);
    window.addEventListener('popstate', this.onPop);
    this.onKey = (e) => this.key(e);
    document.addEventListener('keydown', this.onKey, true);
    document.body.classList.add('no-scroll');
    this.show(this.i);
    this.closeBtn.focus();
  }

  build() {
    this.counter = h('span', { class: 'v-counter', 'aria-live': 'polite' });
    this.closeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Close viewer', onclick: () => this.close() }, icon('close'));
    this.dl = h('a', { class: 'icon-btn', 'aria-label': 'Download file', role: 'button', hidden: true }, icon('download'));
    this.open = h('a', { class: 'icon-btn', 'aria-label': 'Open original in new tab', target: '_blank', rel: 'noopener', hidden: true }, icon('external'));
    this.zin = h('button', { class: 'icon-btn zoom-btn', 'aria-label': 'Zoom in', onclick: () => this.zoomBy(1.5) }, icon('zoomIn'));
    this.zout = h('button', { class: 'icon-btn zoom-btn', 'aria-label': 'Zoom out', onclick: () => this.zoomBy(1 / 1.5) }, icon('zoomOut'));
    this.markBtns = {};
    for (const [f, label, ic] of [['r', 'Reviewed', 'check'], ['s', 'Starred', 'star'], ['f', 'Flagged (your own label; nothing is deleted)', 'flag']]) {
      this.markBtns[f] = h('button', { class: 'icon-btn mark-btn', 'aria-label': label, title: `${label} (${f.toUpperCase()})`, 'aria-pressed': 'false', onclick: () => this.mark(f) }, icon(ic));
    }
    this.stage = h('div', { class: 'v-stage' });
    this.prev = h('button', { class: 'v-nav v-prev', 'aria-label': 'Previous', onclick: () => this.go(-1) }, icon('chevL'));
    this.next = h('button', { class: 'v-nav v-next', 'aria-label': 'Next', onclick: () => this.go(1) }, icon('chevR'));
    this.cap = h('p', { class: 'v-caption' });
    this.date = h('p', { class: 'v-date' });
    this.root = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': this.title || 'Media viewer' },
      h('div', { class: 'v-top' }, this.closeBtn, this.counter, h('span', { class: 'spacer' }), this.markBtns.r, this.markBtns.s, this.markBtns.f, this.zout, this.zin, this.dl, this.open),
      this.stage, this.prev, this.next,
      h('div', { class: 'v-bottom' }, this.cap, this.date));
    document.body.append(this.root);
    this.bindGestures();
  }

  bindGestures() {
    const st = this.stage;
    st.addEventListener('pointerdown', (e) => {
      if (e.target.closest('video') && e.offsetY > e.target.clientHeight - 70) return; // let video controls work
      st.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.gesture = { x: e.clientX, y: e.clientY, t: Date.now(), tx: this.tx, ty: this.ty, dist: this.pinchDist(), scale: this.scale, moved: false };
    });
    st.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = this.gesture; if (!g) return;
      if (this.pointers.size === 2 && this.isImage()) {
        const d = this.pinchDist();
        if (g.dist) { this.scale = Math.min(6, Math.max(1, g.scale * d / g.dist)); this.applyTransform(); }
        g.moved = true;
      } else if (this.pointers.size === 1) {
        const dx = e.clientX - g.x, dy = e.clientY - g.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) g.moved = true;
        if (this.scale > 1) { this.tx = g.tx + dx; this.ty = g.ty + dy; this.applyTransform(); }
      }
    });
    const end = (e) => {
      const g = this.gesture;
      this.pointers.delete(e.pointerId);
      if (!g || this.pointers.size) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (this.scale <= 1.01) {
        this.scale = 1; this.tx = this.ty = 0; this.applyTransform();
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) this.go(dx < 0 ? 1 : -1);
        else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5) this.close();
        else if (!g.moved && this.isImage()) { // double tap
          const now = Date.now();
          if (this.lastTap && now - this.lastTap < 300) { this.scale = 2.5; this.applyTransform(); this.lastTap = 0; } else this.lastTap = now;
        }
      } else if (!g.moved && this.isImage()) {
        const now = Date.now();
        if (this.lastTap && now - this.lastTap < 300) { this.resetZoom(); this.lastTap = 0; } else this.lastTap = now;
      }
      this.gesture = null;
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', end);
    st.addEventListener('wheel', (e) => {
      if (!this.isImage()) return;
      e.preventDefault();
      this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
  }

  pinchDist() {
    if (this.pointers.size < 2) return 0;
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  isImage() { return this.items[this.i].type === 'image' && !!this.el; }
  zoomBy(f) { if (!this.isImage()) return; this.scale = Math.min(6, Math.max(1, this.scale * f)); if (this.scale === 1) this.tx = this.ty = 0; this.applyTransform(); }
  resetZoom() { this.scale = 1; this.tx = this.ty = 0; this.applyTransform(); }
  applyTransform() { if (this.el) { this.el.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`; this.el.classList.toggle('zoomed', this.scale > 1); } }

  key(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); this.go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); this.go(-1); }
    else if (['r', 's', 'f'].includes(e.key.toLowerCase()) && !e.ctrlKey && !e.metaKey && !e.altKey) this.mark(e.key.toLowerCase());
    else if (e.key === '+' || e.key === '=') this.zoomBy(1.5);
    else if (e.key === '-') this.zoomBy(1 / 1.5);
    else if (e.key === '0') this.resetZoom();
    else if (e.key === 'Tab') { // keep focus inside the dialog
      const f = [...this.root.querySelectorAll('button:not([hidden]), a[href]:not([hidden])')].filter((x) => !x.hidden && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!this.root.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    }
  }

  mark(f) {
    const key = this.items[this.i].key;
    if (!key) return;
    toggle(key, f);
    this.syncMarks();
  }
  syncMarks() {
    const key = this.items[this.i].key;
    for (const [f, b] of Object.entries(this.markBtns)) { b.hidden = !key; b.setAttribute('aria-pressed', String(!!key && has(key, f))); }
  }

  go(d) {
    const n = this.i + d;
    if (n < 0 || n >= this.items.length) return;
    this.show(n);
  }

  async show(n) {
    this.i = n;
    const my = ++this.token;
    this.cleanupMedia();
    this.scale = 1; this.tx = this.ty = 0;
    const it = this.items[n];
    this.counter.textContent = `${n + 1} / ${this.items.length}`;
    this.prev.hidden = n === 0; this.next.hidden = n === this.items.length - 1;
    this.cap.textContent = it.caption || '';
    this.cap.hidden = !it.caption;
    this.date.textContent = it.ts ? fmtDateTime(it.ts) : (it.sourceNote || 'Date unavailable');
    this.dl.hidden = this.open.hidden = true;
    this.zin.hidden = this.zout.hidden = it.type !== 'image';
    this.syncMarks();
    clear(this.stage);
    this.stage.append(h('div', { class: 'v-msg' }, h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' })));
    if (it.missing || !it.path) return this.message(my, 'This file is listed in your archive’s metadata but was not included in the export.', it.name);
    if (it.type !== 'image' && it.type !== 'video' && it.type !== 'audio') return this.message(my, 'This file type can’t be previewed here.', it.name);
    try {
      const blob = await getBlob(it.path);
      if (my !== this.token) return;
      const url = this.scope.make(blob);
      this.url = url;
      let el;
      if (it.type === 'image') {
        el = h('img', { class: 'v-media', alt: it.caption || it.name || 'Archive image', draggable: 'false' });
        el.onerror = () => { if (my === this.token) this.message(my, 'This image format can’t be displayed by your browser (for example HEIC). You can still download it.', it.name, true); };
      } else if (it.type === 'video') {
        el = h('video', { class: 'v-media', controls: true, playsinline: true, autoplay: true, preload: 'metadata' });
        el.onerror = () => { if (my === this.token) this.message(my, 'This video format can’t be played by your browser. You can still download it.', it.name, true); };
      } else {
        el = h('audio', { class: 'v-audio', controls: true, autoplay: true });
      }
      el.src = url;
      this.el = el;
      clear(this.stage);
      if (it.type === 'audio') this.stage.append(h('div', { class: 'v-audio-card' }, icon('mic', 'big'), h('div', { class: 'v-audio-name' }, it.name || 'Audio'), el));
      else this.stage.append(el);
      const fname = it.name || 'instavault-file';
      this.dl.href = url; this.dl.setAttribute('download', fname); this.open.href = url;
      this.dl.hidden = this.open.hidden = false;
    } catch (e) {
      this.message(my, e instanceof UserError ? e.userMessage : 'This file could not be loaded.', it.name, false, e instanceof UserError && e.code === 'not-connected');
    }
  }

  message(my, text, name, keepDownload, needReconnect) {
    if (my !== this.token) return;
    clear(this.stage);
    this.el = null;
    this.stage.append(h('div', { class: 'v-msg' },
      icon('alert', 'big'), h('p', null, text), name ? h('p', { class: 'muted small' }, name) : null,
      needReconnect ? h('a', { class: 'btn', href: `#/${app.p}/import`, onclick: () => this.close(true) }, 'Go to Import') : null));
    if (keepDownload && this.url) { this.dl.hidden = this.open.hidden = false; }
  }

  cleanupMedia() {
    if (this.el && this.el.tagName === 'VIDEO') { try { this.el.pause(); } catch { /* ignore */ } }
    if (this.el) { this.el.removeAttribute('src'); if (this.el.load) this.el.load(); }
    this.scope.dispose(); this.url = null; this.el = null;
  }

  close(fromPop = false) {
    if (this.closed) return;
    this.closed = true;
    this.token++;
    this.cleanupMedia();
    window.removeEventListener('popstate', this.onPop);
    document.removeEventListener('keydown', this.onKey, true);
    this.root.remove();
    document.body.classList.remove('no-scroll');
    if (!fromPop && history.state && history.state.viewer) history.back();
    if (this.prevFocus && this.prevFocus.isConnected) this.prevFocus.focus();
    if (active === this) active = null;
  }
}

export function viewerItemsFromPosts(posts) {
  const items = [], starts = [];
  for (const p of posts) {
    starts.push(items.length);
    for (const m of p.media) items.push({ ...m, caption: p.caption, ts: p.ts || m.ts, key: keyOf(p), sourceNote: p.noMeta ? 'No metadata in archive' : null });
  }
  return { items, starts };
}
