// player.js — simple story-style player ("Play all"): full-screen, auto-advances through photos (5 s) and videos
// (until they end). Tap the right side = next, left side = previous, hold = pause. Works for every platform.
import { h, icon, clear, UrlScope, fmtDateTime } from './util.js';
import { getBlob } from './state.js';

let active = null;
const PHOTO_MS = 5000;

export function openPlayer(items, start = 0) {
  if (active) active.close(true);
  const playable = items.filter((x) => x && x.path && !x.missing && (x.type === 'image' || x.type === 'video'));
  if (!playable.length) return false;
  const startItem = items[start];
  const idx = Math.max(0, playable.indexOf(startItem));
  active = new Player(playable, idx);
  return true;
}

// A "Play all" button for a list of posts/memories (each has .media[]).
export function playButton(posts, label = 'Play all') {
  return h('button', { type: 'button', class: 'btn primary', onclick: () => {
    const items = [];
    for (const p of posts) for (const m of p.media) { if (/\(overlay\)$/.test(m.name || '')) continue; items.push({ ...m, caption: p.caption, ts: p.ts || m.ts }); }
    if (!openPlayer(items, 0)) alert('No playable photos or videos are available in this list.');
  } }, icon('play'), label);
}

class Player {
  constructor(items, i) {
    this.items = items; this.i = i; this.scope = new UrlScope(); this.token = 0; this.paused = false; this.muted = true;
    this.elapsed = 0; this.last = 0; this.holdTimer = null; this.held = false; this.raf = 0;
    this.bar = h('div', { class: 'pl-bar-fill' });
    this.count = h('span', { class: 'pl-count' });
    this.when = h('span', { class: 'pl-when' });
    this.pauseBtn = h('button', { class: 'icon-btn', 'aria-label': 'Pause', onclick: (e) => { e.stopPropagation(); this.setPaused(!this.paused); } }, icon('play'));
    this.muteBtn = h('button', { class: 'icon-btn', 'aria-label': 'Sound off (tap to turn on)', onclick: (e) => { e.stopPropagation(); this.setMuted(!this.muted); } }, h('span', null, '🔇'));
    this.closeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Close player', onclick: (e) => { e.stopPropagation(); this.close(); } }, icon('close'));
    this.stage = h('div', { class: 'pl-stage' });
    this.cap = h('p', { class: 'pl-cap' });
    this.root = h('div', { class: 'player', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Story player' },
      h('div', { class: 'pl-top' }, h('div', { class: 'pl-bar' }, this.bar), h('div', { class: 'pl-row' }, this.count, this.when, h('span', { class: 'spacer' }), this.pauseBtn, this.muteBtn, this.closeBtn)),
      this.stage, h('div', { class: 'pl-bottom' }, this.cap));
    document.body.append(this.root); document.body.classList.add('no-scroll');
    history.pushState({ player: true }, '');
    this.onPop = () => this.close(true); window.addEventListener('popstate', this.onPop);
    this.onKey = (e) => { if (e.key === 'Escape') this.close(); else if (e.key === 'ArrowRight') this.go(1); else if (e.key === 'ArrowLeft') this.go(-1); else if (e.key === ' ') { e.preventDefault(); this.setPaused(!this.paused); } };
    document.addEventListener('keydown', this.onKey, true);
    this.stage.addEventListener('pointerdown', (e) => { this.held = false; this.holdTimer = setTimeout(() => { this.held = true; this.setPaused(true, true); }, 250); this.downX = e.clientX; });
    const up = (e) => {
      clearTimeout(this.holdTimer);
      if (this.held) { this.setPaused(false, true); this.held = false; return; }
      if (e.type === 'pointerup') { const r = this.stage.getBoundingClientRect(); this.go(e.clientX - r.left < r.width / 3 ? -1 : 1); }
    };
    this.stage.addEventListener('pointerup', up); this.stage.addEventListener('pointercancel', up);
    this.show(i);
    this.loop = this.loop.bind(this); this.raf = requestAnimationFrame(this.loop);
  }

  setPaused(p, soft) {
    this.paused = p; if (!soft) this.pauseBtn.setAttribute('aria-label', p ? 'Play' : 'Pause');
    if (this.el && this.el.tagName === 'VIDEO') { if (p) this.el.pause(); else this.el.play().catch(() => {}); }
  }
  setMuted(m) { this.muted = m; if (this.el && this.el.tagName === 'VIDEO') this.el.muted = m; this.muteBtn.firstChild.textContent = m ? '🔇' : '🔊'; this.muteBtn.setAttribute('aria-label', m ? 'Sound off (tap to turn on)' : 'Sound on'); }

  go(d) {
    const n = this.i + d;
    if (n < 0) { this.show(0); return; }
    if (n >= this.items.length) { this.close(); return; }
    this.show(n);
  }

  loop(t) {
    this.raf = requestAnimationFrame(this.loop);
    const dt = this.last ? t - this.last : 0; this.last = t;
    const it = this.items[this.i];
    if (!it || this.loading) return;
    if (it.type === 'video' && this.el && this.el.tagName === 'VIDEO') {
      const d = this.el.duration; this.bar.style.width = d && isFinite(d) ? `${(this.el.currentTime / d) * 100}%` : '0%';
      return;
    }
    if (this.paused || this.held) return;
    this.elapsed += dt; this.bar.style.width = `${Math.min(100, (this.elapsed / PHOTO_MS) * 100)}%`;
    if (this.elapsed >= PHOTO_MS) this.go(1);
  }

  async show(n) {
    this.i = n; const my = ++this.token; this.elapsed = 0; this.loading = true; this.bar.style.width = '0%';
    this.scope.dispose();
    const it = this.items[n];
    this.count.textContent = `${n + 1} / ${this.items.length}`;
    this.when.textContent = it.ts ? fmtDateTime(it.ts) : '';
    this.cap.textContent = it.caption || ''; this.cap.hidden = !it.caption;
    clear(this.stage); this.stage.append(h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' }));
    try {
      const blob = await getBlob(it.path);
      if (my !== this.token) return;
      const url = this.scope.make(blob);
      let el;
      if (it.type === 'video') {
        el = h('video', { class: 'pl-media', playsinline: true, autoplay: true, muted: this.muted, preload: 'auto' });
        el.muted = this.muted;
        el.onended = () => { if (my === this.token) this.go(1); };
        el.onerror = () => { if (my === this.token) this.go(1); };
      } else {
        el = h('img', { class: 'pl-media', alt: '', draggable: 'false' });
        el.onerror = () => { if (my === this.token) this.go(1); };
      }
      el.src = url; this.el = el; clear(this.stage); this.stage.append(el);
      this.loading = false;
      if (this.paused && it.type === 'video') el.pause();
    } catch { if (my === this.token) { this.loading = false; this.go(1); } }
  }

  close(fromPop) {
    cancelAnimationFrame(this.raf); clearTimeout(this.holdTimer); this.token++;
    document.removeEventListener('keydown', this.onKey, true); window.removeEventListener('popstate', this.onPop);
    this.root.remove(); this.scope.dispose(); document.body.classList.remove('no-scroll');
    if (!fromPop && history.state && history.state.player) history.back();
    active = null;
  }
}
