// views.js — all screens. Every piece of archive text is rendered through h()/textContent (no innerHTML).

import { h, icon, clear, fmtDate, fmtDateTime, fmtTime, fmtNum, fmtBytes, safeHref, debounce, UserError } from './util.js';
import { app, getThumb } from './state.js';
import { openViewer, viewerItemsFromPosts } from './viewer.js';
import { eachThread, getThread } from './db.js';
import { deflateSupported } from './zip.js';
import { driveConfigured, getFolders } from './drive.js';
import { playButton } from './player.js';
import { markString, has, keyOf } from './marks.js';

/* ---------------- shared pieces ---------------- */
const empty = (title, text, ...actions) => h('div', { class: 'empty' }, icon('lock', 'big'), h('h2', null, title), text ? h('p', null, text) : null, actions.length ? h('div', { class: 'row center' }, ...actions) : null);

const noArchive = () => empty('No archive imported yet', 'Import your downloaded Snapchat “My Data” export to browse it here. Everything stays on this device.',
  h('a', { class: 'btn primary', href: '#/sc/import' }, 'Import archive'));

function connectionBanner() {
  if (!app.hasArchive || app.connected) return null;
  return h('div', { class: 'banner warn', role: 'status' }, icon('alert'),
    h('span', null, 'Original photos and videos are not connected. Chats, friends and dates are available; reconnect to see photos and videos.'),
    h('a', { class: 'btn small', href: '#/sc/import' }, 'Reconnect'));
}

function loadThumbInto(ctx, host, img, m, size) {
  ctx.lazy(host, async () => {
    const blob = await getThumb(m.path, m.type, size);
    if (ctx.dead) return;
    if (blob) { img.src = ctx.scope.make(blob); img.onload = () => host.classList.add('loaded'); }
    else { host.classList.add('ph'); host.append(icon(m.type === 'video' ? 'play' : app.connected ? 'file' : 'cloud', 'ph-ic')); host.title = app.connected ? 'Preview unavailable' : 'Original files not connected'; }
  });
}

const tileLabel = (it) => `${it.media[0] && it.media[0].type === 'video' ? 'Video' : it.media[0] && it.media[0].type === 'audio' ? 'Audio' : 'Photo'}${it.media.length > 1 ? ` (${it.media.length} items)` : ''}, ${it.ts ? fmtDate(it.ts) : 'date unavailable'}`;

const MARK_ICON = { r: 'check', s: 'star', f: 'flag' };
const MARK_NAME = { r: 'Reviewed', s: 'Starred', f: 'Flagged' };
export function applyMarks(el, key) {
  const old = el.querySelector(':scope > .mk');
  if (old) old.remove();
  const s = markString(key);
  if (!s) return;
  el.append(h('span', { class: 'mk', role: 'img', 'aria-label': [...s].map((f) => MARK_NAME[f]).join(', ') }, [...s].map((f) => icon(MARK_ICON[f]))));
}

// Snapchat media is portrait (9:16), so tiles are tall, not square.
function tile(ctx, item, onOpen, cls = 'tall') {
  const m = item.media[0];
  const btn = h('button', { class: `tile ${cls}`, 'aria-label': tileLabel(item), onclick: onOpen });
  const mkKey = keyOf(item);
  if (mkKey) { btn.dataset.key = mkKey; applyMarks(btn, mkKey); }
  if (!m || m.missing || !m.path) { btn.classList.add('ph'); btn.append(icon('alert', 'ph-ic')); btn.title = 'File missing from export'; return btn; }
  if (m.type === 'audio') { btn.classList.add('ph', 'aud'); btn.append(icon('mic', 'ph-ic'), h('span', { class: 'aud-name' }, m.name || 'Audio'), h('span', { class: 'badge' }, icon('play'))); return btn; }
  const img = h('img', { alt: '', decoding: 'async' });
  btn.append(img);
  if (m.type === 'video') btn.append(h('span', { class: 'badge' }, icon('play')));
  else if (item.media.length > 1) btn.append(h('span', { class: 'badge' }, icon('layers')));
  loadThumbInto(ctx, btn, img, m, 320);
  return btn;
}

function pagedGrid(ctx, items, render, { page = 60, cls = 'grid' } = {}) {
  const el = h(/(^|\s)list(\s|$)/.test(cls) ? 'ul' : 'div', { class: cls });
  const sentinel = h('div', { class: 'sentinel', 'aria-hidden': 'true' });
  let n = 0;
  const more = () => {
    const end = Math.min(items.length, n + page);
    for (; n < end; n++) el.append(render(items[n], n));
    if (n >= items.length) sentinel.remove();
    else ctx.lazy(sentinel, more, '700px');
  };
  const wrap = h('div', null, el, sentinel);
  more();
  return wrap;
}

function avatar(ctx, size = 'md') {
  const p = app.index.profile || {};
  const initial = (p.username || p.name || '?').trim().charAt(0).toUpperCase();
  const el = h('div', { class: `avatar ${size}`, 'aria-hidden': 'true' }, h('span', null, initial));
  if (p.photo) {
    const img = h('img', { alt: '' });
    el.append(img);
    ctx.lazy(el, async () => { const b = await getThumb(p.photo, 'image'); if (b && !ctx.dead) { img.src = ctx.scope.make(b); img.onload = () => el.classList.add('has-img'); } });
  }
  return el;
}


/* ---------------- Memories (home) ---------------- */
function openMemories(list, idx, flat) {
  openViewer(flat.items, flat.starts[idx] || 0, { title: 'Memories viewer' });
}

export function homeView(ctx, query) {
  if (!app.hasArchive) return noArchive();
  const { memories, stats } = app.index;
  const f = (query && query.get('f')) || '';
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Memories'), connectionBanner());
  const pass = (it) => {
    const k = keyOf(it);
    switch (f) {
      case 'photos': return it.media[0].type === 'image';
      case 'videos': return it.media[0].type === 'video';
      case 'unreviewed': return !has(k, 'r');
      case 'starred': return has(k, 's');
      case 'flagged': return has(k, 'f');
      default: return true;
    }
  };
  root.append(h('p', { class: 'archive-note muted small' }, `${fmtNum(stats.memories)} memories with files (${fmtNum(stats.photos)} photos, ${fmtNum(stats.videos)} videos)${stats.linkOnly ? ` · ${fmtNum(stats.linkOnly)} more are listed by Snapchat without a file` : ''}`));
  if (stats.linkOnly && !stats.memories) {
    root.append(empty('Memories listed, but no files were selected', 'Snapchat exports Memories as separate download parts. Download those ZIP files too, then import them together with the main export.', h('a', { class: 'btn primary', href: '#/sc/import' }, 'Import more files')));
    return root;
  }
  if (!memories.length) { root.append(empty('No memories in this archive', 'The export contains no memories/ folder or none could be read.')); return root; }
  root.append(h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter memories' },
    [['', 'All'], ['photos', 'Photos'], ['videos', 'Videos'], ['unreviewed', 'Unreviewed'], ['starred', 'Starred'], ['flagged', 'Flagged']].map(([k, l]) => h('a', { class: 'chip', href: `#/sc/home${k ? '?f=' + k : ''}`, 'aria-pressed': String(f === k) }, l))));
  const list = memories.filter(pass);
  if (!list.length) { root.append(empty('No memories match this filter', 'Mark memories as Reviewed, Starred or Flagged in the viewer (buttons or R / S / F keys).')); return root; }
  const flat = viewerItemsFromPosts(list);
  root.append(h('div', { class: 'row wrap' }, playButton(list, `Play ${fmtNum(list.length)} memories`)));
  root.append(pagedGrid(ctx, list, (p, i) => tile(ctx, p, () => openMemories(list, i, flat)), { cls: 'grid' }));
  return root;
}

/* ---------------- Friends ---------------- */
export function friendsView(ctx) {
  if (!app.hasArchive) return noArchive();
  const groups = app.index.friends;
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Friends'));
  if (!groups.length) { root.append(empty('No friends data', 'friends.json was not found in this archive.')); return root; }
  const body = h('div');
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Friend lists' });
  const render = (i) => {
    for (const c of chips.children) c.setAttribute('aria-pressed', String(Number(c.dataset.i) === i));
    clear(body);
    const g = groups[i];
    body.append(pagedGrid(ctx, g.items, (x) => h('li', { class: 'list-row' }, icon('user'),
      h('div', { class: 'grow' }, h('strong', null, x.name), h('div', { class: 'muted small' }, [x.username && x.username !== x.name ? '@' + x.username : '', x.ts ? fmtDate(x.ts) : '', x.source].filter(Boolean).join(' · ')))), { page: 80, cls: 'list' }));
  };
  groups.forEach((g, i) => chips.append(h('button', { class: 'chip', 'data-i': i, onclick: () => render(i) }, `${g.label} (${fmtNum(g.items.length)})`)));
  root.append(chips, body);
  render(Math.max(0, groups.findIndex((g) => /^friends$/i.test(g.label))));
  return root;
}

/* ---------------- You (profile summary) ---------------- */
export function profileView(ctx) {
  if (!app.hasArchive) return noArchive();
  const { profile, stats, snaps } = app.index;
  const stat = (n, label) => h('div', { class: 'stat' }, h('strong', null, n ? fmtNum(n) : '—'), h('span', null, label));
  const initial = (profile.username || profile.name || '?').trim().charAt(0).toUpperCase();
  const root = h('div', { class: 'page' },
    h('header', { class: 'profile-head' },
      h('div', { class: 'avatar xl', 'aria-hidden': 'true' }, h('span', null, initial)),
      h('div', { class: 'profile-main' },
        h('div', { class: 'row between' }, h('h1', { class: 'username' }, profile.username || 'Your archive'), h('a', { class: 'icon-btn', href: '#/sc/import', 'aria-label': 'Archive settings and import' }, icon('settings'))),
        h('div', { class: 'stats' }, stat(stats.memories, 'memories'), stat(stats.threads, 'chats'), stat(stats.friends, 'friends'))),
      h('div', { class: 'profile-bio' }, profile.name ? h('strong', null, profile.name) : null, profile.created ? h('p', { class: 'muted small' }, 'Account created ' + fmtDate(profile.created, true)) : null)),
    h('p', { class: 'archive-note muted small' }, `Archive: ${fmtNum(stats.messages)} messages in ${fmtNum(stats.threads)} chats · ${fmtNum(stats.mediaFiles)} media files`),
    connectionBanner());
  if (snaps) {
    const side = (title, s) => h('div', { class: 'panel-sub' }, h('h3', null, `${title}: ${fmtNum(s.total)}`),
      Object.keys(s.byType).length ? h('p', { class: 'muted small' }, Object.entries(s.byType).map(([t, n]) => `${t.toLowerCase()} ${fmtNum(n)}`).join(' · ')) : null,
      s.first ? h('p', { class: 'muted small' }, `${fmtDate(s.first)} – ${fmtDate(s.last)}`) : null,
      s.top.length ? h('p', { class: 'small' }, 'Most: ', s.top.slice(0, 5).map(([n, c]) => `${n} (${fmtNum(c)})`).join(', ')) : null);
    root.append(h('section', { class: 'panel' }, h('h2', null, 'Snap history'),
      h('p', { class: 'muted small' }, 'Snapchat’s export lists when snaps were sent and received, but not their pictures (snaps disappear after viewing).'),
      side('Received', snaps.received), side('Sent', snaps.sent)));
  }
  root.append(h('section', { class: 'panel' }, h('h2', null, 'Quick links'),
    h('div', { class: 'row wrap' }, h('a', { class: 'btn', href: '#/sc/home' }, icon('grid'), 'Memories'), h('a', { class: 'btn', href: '#/sc/messages' }, icon('message'), 'Chats'), h('a', { class: 'btn', href: '#/sc/friends' }, icon('user'), 'Friends'), h('a', { class: 'btn', href: '#/sc/import' }, icon('settings'), 'Archive & import'))));
  return root;
}

/* ---------------- Chats ---------------- */
export function messagesView(ctx) {
  if (!app.hasArchive) return noArchive();
  const list = app.index.threadList;
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Chats'), connectionBanner());
  if (!list.length) { root.append(empty('No chats in this archive', 'chat_history.json was not found, or it was empty.')); return root; }
  const folderLabel = (f) => (f && f !== 'inbox' ? ` · ${f.replace(/_/g, ' ')}` : '');
  root.append(pagedGrid(ctx, list, (t) => h('li', null, h('a', { class: 'thread-row', href: `#/sc/messages/${t.id}` },
    h('div', { class: 'avatar md', 'aria-hidden': 'true' }, h('span', null, (t.title || '?').trim().charAt(0).toUpperCase())),
    h('div', { class: 'grow' }, h('strong', { class: 'ellipsis' }, t.title), h('div', { class: 'muted small ellipsis' }, t.preview || 'No text', folderLabel(t.folder))),
    h('div', { class: 'muted small right' }, t.last ? fmtDate(t.last) : '', h('div', null, `${fmtNum(t.count)} msg`)))), { cls: 'list', page: 50 }));
  return root;
}

const MSG_PAGE = 150;

export async function threadView(ctx, id, query) {
  if (!app.hasArchive) return noArchive();
  const t = await getThread(id);
  if (ctx.dead) return h('div');
  if (!t) return empty('Conversation not found', 'It may have been removed. Go back to the list.', h('a', { class: 'btn', href: '#/sc/messages' }, 'All messages'));
  const msgs = t.messages, me = app.index.me;
  const group = t.participants.length > 2 || (app.index.threadList.find((x) => x.id === t.id) || {}).group;
  const jump = query && query.get('m') != null ? Number(query.get('m')) : null;

  // Collect media for the viewer.
  const media = [], mediaStart = new Map();
  msgs.forEach((m, i) => { if (m.media.length) { mediaStart.set(i, media.length); for (const r of m.media) if (r.path && !r.missing && (r.type === 'image' || r.type === 'video' || r.type === 'audio')) media.push({ ...r, caption: `${m.sender}${m.text ? ': ' + m.text : ''}`, ts: m.ts || r.ts }); } });
  const viewerIndexOf = (mi, ref) => media.findIndex((x) => x.path === ref.path && (x.ts === (msgs[mi].ts || ref.ts)));

  let lo, hi;
  if (jump != null && Number.isFinite(jump)) { lo = Math.max(0, jump - 75); hi = Math.min(msgs.length, jump + 75); } else { hi = msgs.length; lo = Math.max(0, hi - MSG_PAGE); }

  const list = h('div', { class: 'msgs', role: 'log', 'aria-label': 'Conversation' });
  const topBtn = h('button', { class: 'btn small center-btn', onclick: () => { const prevH = document.documentElement.scrollHeight; const nlo = Math.max(0, lo - MSG_PAGE); list.prepend(renderRange(nlo, lo)); lo = nlo; syncBtns(); window.scrollBy(0, document.documentElement.scrollHeight - prevH); } }, 'Load earlier messages');
  const botBtn = h('button', { class: 'btn small center-btn', onclick: () => { const nhi = Math.min(msgs.length, hi + MSG_PAGE); list.append(renderRange(hi, nhi)); hi = nhi; syncBtns(); } }, 'Load later messages');
  const syncBtns = () => { topBtn.hidden = lo <= 0; botBtn.hidden = hi >= msgs.length; };

  function renderRange(a, b) {
    const frag = document.createDocumentFragment();
    let lastDay = '';
    for (let i = a; i < b; i++) {
      const m = msgs[i];
      const day = m.ts ? new Date(m.ts).toDateString() : '';
      if (day && day !== lastDay) { frag.append(h('div', { class: 'day-sep' }, fmtDate(m.ts, true))); lastDay = day; }
      frag.append(messageEl(m, i));
    }
    return frag;
  }

  function messageEl(m, i) {
    const mine = m.mine != null ? !!m.mine : !!(me && m.sender === me);
    const el = h('div', { class: `msg ${mine ? 'me' : 'them'}`, id: `m${i}` });
    if (!mine && (group || !me)) el.append(h('div', { class: 'msg-sender' }, m.sender || 'Unknown'));
    const bubble = h('div', { class: 'bubble' });
    for (const r of m.media) bubble.append(msgMedia(r, i));
    if (m.text) bubble.append(h('p', { class: 'pre' }, m.text));
    if (m.share) {
      const href = m.share.link && safeHref(m.share.link);
      bubble.append(h('div', { class: 'share' }, m.share.text ? h('p', { class: 'pre' }, m.share.text) : null, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Shared link ', icon('external', 'inline')) : null));
    }
    if (!m.text && !m.media.length && m.label) bubble.append(h('p', { class: 'muted small' }, m.label));
    if (!bubble.firstChild) bubble.append(h('p', { class: 'muted small' }, 'No content in archive'));
    el.append(bubble);
    if (m.reactions && m.reactions.length) el.append(h('div', { class: 'reacts' }, m.reactions.map((r) => h('span', { title: r.actor }, r.emoji))));
    el.append(h('div', { class: 'msg-time muted small' }, fmtTime(m.ts)));
    return el;
  }

  function msgMedia(r, mi) {
    if (r.missing || !r.path) return h('div', { class: 'media-missing' }, icon('alert'), h('span', null, `Media not in export: ${r.name}`));
    if (r.type === 'audio' || r.type === 'other') {
      return h('button', { class: 'media-file', onclick: () => r.type === 'audio' && openViewer(media, Math.max(0, viewerIndexOf(mi, r))) }, icon(r.type === 'audio' ? 'mic' : 'file'), h('span', null, r.type === 'audio' ? 'Voice message' : r.name));
    }
    const img = h('img', { alt: '', decoding: 'async' });
    const b = h('button', { class: 'msg-media tall', 'aria-label': r.type === 'video' ? 'Open video' : 'Open photo', onclick: () => openViewer(media, Math.max(0, viewerIndexOf(mi, r))) }, img, r.type === 'video' ? h('span', { class: 'badge' }, icon('play')) : null);
    loadThumbInto(ctx, b, img, r, 320);
    return b;
  }

  const root = h('div', { class: 'page thread' },
    h('div', { class: 'thread-head' }, h('a', { class: 'icon-btn', href: '#/sc/messages', 'aria-label': 'Back to messages' }, icon('back')),
      h('div', { class: 'grow' }, h('strong', { class: 'ellipsis' }, t.title), h('div', { class: 'muted small ellipsis' }, `${t.participants.join(', ')} · ${fmtNum(msgs.length)} messages`))),
    connectionBanner(), topBtn, list, botBtn);
  list.append(renderRange(lo, hi));
  syncBtns();
  if (!msgs.length) list.append(empty('No messages', 'This conversation has no messages in the archive.'));
  requestAnimationFrame(() => {
    if (jump != null) { const el = document.getElementById(`m${jump}`); if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'center' }); } }
    else window.scrollTo(0, document.documentElement.scrollHeight);
  });
  return root;
}

/* ---------------- Search ---------------- */
export function searchView(ctx) {
  if (!app.hasArchive) return noArchive();
  let scope = 'all', runId = 0;
  const input = h('input', { type: 'search', class: 'search-input', placeholder: 'Search chats, friends, memory dates (e.g. “June 2023”)', 'aria-label': 'Search your archive', autocomplete: 'off', spellcheck: 'false' });
  const results = h('div', { class: 'results', 'aria-live': 'polite' });
  const scopes = [['all', 'All'], ['memories', 'Memories'], ['messages', 'Chats'], ['people', 'Friends']];
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Search scope' },
    scopes.map(([k, l]) => h('button', { class: 'chip', 'data-k': k, 'aria-pressed': String(k === scope), onclick: () => { scope = k; for (const c of chips.children) c.setAttribute('aria-pressed', String(c.dataset.k === k)); run(); } }, l)));

  const snippet = (text, needle) => {
    const i = text.toLowerCase().indexOf(needle);
    if (i < 0) return h('span', null, text.slice(0, 140));
    const s = Math.max(0, i - 40), e = Math.min(text.length, i + needle.length + 80);
    return h('span', null, (s > 0 ? '…' : '') + text.slice(s, i), h('mark', null, text.slice(i, i + needle.length)), text.slice(i + needle.length, e) + (e < text.length ? '…' : ''));
  };
  const section = (title, count, ...nodes) => h('section', { class: 'res-sec' }, h('h2', null, title, h('span', { class: 'muted small' }, ` ${count}${count >= 100 ? '+' : ''}`)), ...nodes);

  async function run() {
    const my = ++runId;
    const q = input.value.trim().toLowerCase();
    clear(results);
    if (q.length < 2) { results.append(h('p', { class: 'muted center-text' }, 'Type at least 2 characters. Searching happens on this device only.')); return; }
    const want = (k) => scope === 'all' || scope === k;
    const ix = app.index;
    let any = false;
    if (want('memories')) {
      const hits = ix.memories.filter((m) => ((m.ts ? fmtDate(m.ts, true) + ' ' + fmtDate(m.ts) + ' ' + new Date(m.ts).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '') + ' ' + (m.caption || '') + ' ' + (m.media[0].type === 'video' ? 'video' : 'photo')).toLowerCase().includes(q)).slice(0, 100);
      if (hits.length) {
        any = true;
        const flat = viewerItemsFromPosts(hits);
        results.append(section('Memories', hits.length, pagedGrid(ctx, hits, (p, i) => tile(ctx, p, () => openMemories(hits, i, flat)), { cls: 'grid' })));
      }
    }
    if (want('people')) {
      const hits = [];
      for (const g of ix.friends) for (const x of g.items) if ((x.name + ' ' + x.username).toLowerCase().includes(q)) { hits.push({ ...x, rel: g.label }); if (hits.length >= 100) break; }
      if (hits.length) { any = true; results.append(section('Friends', hits.length, h('ul', { class: 'list' }, hits.map((x) => h('li', { class: 'list-row' }, icon('user'), h('div', { class: 'grow' }, h('strong', null, x.name), h('div', { class: 'muted small' }, [x.username && x.username !== x.name ? '@' + x.username : '', x.rel].filter(Boolean).join(' · ')))))))); }
    }
    if (want('messages')) {
      const hits = [];
      try {
        await eachThread((t) => {
          if (my !== runId) return false;
          for (let i = 0; i < t.messages.length && hits.length < 100; i++) {
            const m = t.messages[i];
            if (m.text && m.text.toLowerCase().includes(q)) hits.push({ id: t.id, title: t.title, i, sender: m.sender, ts: m.ts, text: m.text });
          }
          return hits.length < 100;
        });
      } catch { /* storage error: show nothing for messages */ }
      if (my !== runId || ctx.dead) return;
      if (hits.length) { any = true; results.append(section('Chats', hits.length, h('ul', { class: 'list' }, hits.map((m) => h('li', null, h('a', { class: 'list-row col link-row', href: `#/sc/messages/${m.id}?m=${m.i}` }, h('div', { class: 'row between' }, h('strong', null, m.title), h('span', { class: 'muted small' }, fmtDate(m.ts))), h('p', { class: 'pre' }, h('span', { class: 'muted' }, m.sender + ': '), snippet(m.text, q)))))))); }
    }
    if (my !== runId) return;
    if (!any) results.append(empty('No matches', `Nothing in your archive matches “${input.value.trim()}”.`));
  }
  input.addEventListener('input', debounce(run, 220));
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Search'), h('div', { class: 'search-box' }, icon('search'), input), chips, results);
  run();
  setTimeout(() => input.focus(), 50);
  return root;
}

/* ---------------- Import / settings ---------------- */
export function importView(ctx, actions) {
  const ix = app.index, meta = app.meta;
  const caps = { dir: 'showDirectoryPicker' in window, file: 'showOpenFilePicker' in window, deflate: deflateSupported() };
  const root = h('div', { class: 'page narrow' }, h('h1', { class: 'page-title' }, 'Archive & import'));

  /* status */
  const status = h('section', { class: 'panel' });
  if (ix) {
    const s = ix.stats;
    status.append(
      h('div', { class: 'row between' }, h('h2', null, 'Current archive'),
        h('span', { class: `pill ${app.connected ? 'ok' : 'warn'}` }, app.connected ? 'Originals connected' : 'Index only')),
      h('p', null, `${ix.profile.username ? '@' + ix.profile.username + ' · ' : ''}imported ${fmtDateTime(meta.importedAt)} from ${meta.sourceInfo.label || meta.sourceInfo.type}.`),
      h('p', { class: 'muted' }, `${fmtNum(s.memories)} memories (${fmtNum(s.photos)} photos, ${fmtNum(s.videos)} videos) · ${fmtNum(s.threads)} chats (${fmtNum(s.messages)} messages) · ${fmtNum(s.friends)} friends · ${fmtNum(s.snapsSent)} snaps sent · ${fmtNum(s.snapsReceived)} received`),
      h('p', { class: 'muted small' }, app.connected ? `Reading photos and videos directly from: ${app.source.label}.` : 'The searchable index is stored in this browser, but your original photos and videos are not currently accessible. Reconnect them below.'),
      h('div', { class: 'row wrap' },
        !app.connected ? h('button', { class: 'btn primary', onclick: actions.reconnect }, icon('refresh'), 'Reconnect original files') : null,
        h('button', { class: 'btn danger', onclick: actions.clear }, icon('trash'), 'Clear archive from this device')));
    if (meta.report && (meta.report.warnings.length || meta.report.orphanMedia)) {
      const r = meta.report;
      status.append(h('details', { class: 'report' }, h('summary', null, `Import notes (${r.warnings.length + (r.orphanMedia ? 1 : 0)})`),
        h('ul', null, r.warnings.map((w) => h('li', null, h('code', null, w.file), ' — ', w.problem)),
          r.orphanMedia ? h('li', null, `${r.orphanMedia} chat media file(s) are not referenced by any message and are listed under “Unmatched chat media” in Chats.`) : null)));
    }
    if (meta.report && meta.report.structure && meta.report.structure.length) {
      status.append(h('details', { class: 'report' }, h('summary', null, `Detected files (${meta.report.structure.length})`),
        h('p', { class: 'muted small' }, 'File names and top-level JSON key names only (no content). Useful if something looks missing.'),
        h('ul', null, meta.report.structure.map((x) => h('li', null, h('code', null, x))))));
    }
  } else {
    status.append(h('div', { class: 'row between' }, h('h2', null, 'No archive on this device'), h('span', { class: 'pill' }, 'Empty')),
      h('p', { class: 'muted' }, 'Choose how to load the Snapchat “My Data” export you previously downloaded. This app never connects to Snapchat.'));
  }
  root.append(status);

  /* import methods */
  const methods = h('section', { class: 'panel' }, h('h2', null, ix ? 'Replace with a different archive' : 'Import your archive'));
  const method = (ic, title, text, btnLabel, onclick, primary, extra) => h('div', { class: 'method' }, icon(ic, 'big'), h('div', { class: 'grow' }, h('h3', null, title), h('p', { class: 'muted small' }, text), extra), h('button', { class: `btn ${primary ? 'primary' : ''}`, onclick }, btnLabel));
  methods.append(
    method('zip', 'ZIP file (recommended)', 'Pick the ZIP file(s) from Snapchat. Memories and chat media often come as several ZIP parts: select all of them at once. Parsed locally; nothing is uploaded and the ZIP is not copied.', 'Choose ZIP file(s)', actions.zip, true,
      caps.deflate ? null : h('p', { class: 'warn-text small' }, 'This browser cannot decompress ZIP files. Update Chrome.')),
    method('folder', 'Archive folder', caps.dir ? 'Pick the extracted export folder. Chrome/Edge on desktop can remember it so you only need to re-grant permission later.' : 'Your browser has no folder picker (Android Chrome does not). Use the ZIP option, or try the fallback — it only works if your browser really supports selecting folders.', 'Choose archive folder', actions.folder, false),
    method('file', 'Individual files (partial)', 'Select extracted JSON files and media files together. Folder structure is unavailable, so this is a partial import matched by file name.', 'Choose files', actions.files, false),
    method('cloud', 'Linked Drive folder', getFolders()[app.p] ? 'A Drive folder is linked. Loads every ZIP in it with no file picker (new ZIPs are included each time).' : 'Link a Drive folder once. Then every ZIP inside loads with one tap, no file picker. Asks Google for read-only Drive access.', getFolders()[app.p] ? 'Load ZIPs from folder' : 'Link Drive folder', actions.driveFolder, false,
      getFolders()[app.p] ? h('button', { class: 'btn small', onclick: actions.unlinkDriveFolder }, 'Unlink folder') : null),
    method('cloud', 'Google Drive (optional)', driveConfigured() ? 'Select your ZIP file(s) with the official Google Picker. Read-only, only after you approve it.' : 'Needs a free Google Cloud project that you set up once (see README). Everything else works without it.', 'Import from Drive', actions.drive, false,
      driveConfigured() ? null : h('details', { class: 'small' }, h('summary', null, 'How to enable Drive'), h('ol', null,
        h('li', null, 'Create a Google Cloud project; enable “Google Picker API” and “Google Drive API”.'),
        h('li', null, 'Create an OAuth Web client ID and a browser API key; add your GitHub Pages origin (https://USER.github.io) as an authorized JavaScript origin.'),
        h('li', null, 'Paste the client ID, API key and project number into config.js, then redeploy. Never use a client secret.')))));
  root.append(methods);


  /* privacy & storage */
  root.append(h('section', { class: 'panel' }, h('h2', null, icon('lock'), ' Privacy & storage'),
    h('ul', { class: 'plain' },
      h('li', null, h('strong', null, 'Indexed in this app: '), 'parsed metadata (dates, file names, chat text, friend names) and small preview thumbnails, stored in this browser’s IndexedDB.'),
      h('li', null, h('strong', null, 'Not copied: '), 'your original photos, videos and ZIP stay in the file/folder you selected and are read on demand.'),
      h('li', null, h('strong', null, 'No servers: '), 'no analytics, no uploads, no message content in logs. The service worker caches only the app’s own code, never your archive.'),
      h('li', null, h('strong', null, 'Can be lost: '), 'browsers or Android may clear site data, and a ZIP chosen via a basic file picker must be selected again after you close the app. Your original files are never affected.'))));

  root.append(h('p', { class: 'muted small' }, h('a', { href: '#/settings' }, 'Google account, tracking and install options are in Settings')));
  return root;
}

// Shared pieces reused by the file explorer (snap-files.js).
export { tile, pagedGrid, empty, noArchive, connectionBanner };
