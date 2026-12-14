// views.js — all screens. Every piece of archive text is rendered through h()/textContent (no innerHTML).

import { h, icon, clear, fmtDate, fmtDateTime, fmtTime, fmtNum, fmtBytes, safeHref, debounce, UserError } from './util.js';
import { app, getThumb } from './state.js';
import { openViewer, viewerItemsFromPosts } from './viewer.js';
import { eachThread, getThread } from './db.js';
import { deflateSupported } from './zip.js';
import { driveConfigured, getFolders } from './drive.js';
import { playButton } from './player.js';
import { markString, has, keyOf, counts } from './marks.js';
import { clientConfigured, getPrefs } from './google.js';

/* ---------------- shared pieces ---------------- */
const empty = (title, text, ...actions) => h('div', { class: 'empty' }, icon('lock', 'big'), h('h2', null, title), text ? h('p', null, text) : null, actions.length ? h('div', { class: 'row center' }, ...actions) : null);

const noArchive = () => empty('No archive imported yet', 'Import your downloaded Instagram export to browse it here. Everything stays on this device.',
  h('a', { class: 'btn primary', href: '#/ig/import' }, 'Import archive'));

function connectionBanner() {
  if (!app.hasArchive || app.connected) return null;
  return h('div', { class: 'banner warn', role: 'status' }, icon('alert'),
    h('span', null, 'Original photos and videos are not connected. Text, captions and messages are available; reconnect to see media.'),
    h('a', { class: 'btn small', href: '#/ig/import' }, 'Reconnect'));
}

function loadThumbInto(ctx, host, img, m, size) {
  ctx.lazy(host, async () => {
    const blob = await getThumb(m.path, m.type, size);
    if (ctx.dead) return;
    if (blob) { img.src = ctx.scope.make(blob); img.onload = () => host.classList.add('loaded'); }
    else { host.classList.add('ph'); host.append(icon(m.type === 'video' ? 'play' : app.connected ? 'file' : 'cloud', 'ph-ic')); host.title = app.connected ? 'Preview unavailable' : 'Original files not connected'; }
  });
}

const tileLabel = (it) => `${it.media[0] && it.media[0].type === 'video' ? 'Video' : 'Photo'}${it.media.length > 1 ? ` (${it.media.length} items)` : ''}, ${it.ts ? fmtDate(it.ts) : 'date unavailable'}${it.caption ? '. ' + it.caption.slice(0, 80) : ''}`;

const MARK_ICON = { r: 'check', s: 'star', f: 'flag' };
const MARK_NAME = { r: 'Reviewed', s: 'Starred', f: 'Flagged' };
export function applyMarks(el, key) {
  const old = el.querySelector(':scope > .mk');
  if (old) old.remove();
  const s = markString(key);
  if (!s) return;
  el.append(h('span', { class: 'mk', role: 'img', 'aria-label': [...s].map((f) => MARK_NAME[f]).join(', ') }, [...s].map((f) => icon(MARK_ICON[f]))));
}

function tile(ctx, item, onOpen, cls = '') {
  const m = item.media[0];
  const btn = h('button', { class: `tile ${cls}`, 'aria-label': tileLabel(item), onclick: onOpen });
  const mkKey = keyOf(item);
  if (mkKey) { btn.dataset.key = mkKey; applyMarks(btn, mkKey); }
  if (!m || m.missing || !m.path) { btn.classList.add('ph'); btn.append(icon('alert', 'ph-ic')); btn.title = 'File missing from export'; return btn; }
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

const handle = () => (app.index.profile.username ? app.index.profile.username : 'your_archive');

function openPosts(list, idx, flat) {
  openViewer(flat.items, flat.starts[idx] || 0, { title: 'Media viewer' });
}

/* ---------------- Home ---------------- */
export function homeView(ctx) {
  if (!app.hasArchive) return noArchive();
  const { posts, stories } = app.index;
  const root = h('div', { class: 'page feed' }, connectionBanner());

  if (stories.length) {
    const flat = viewerItemsFromPosts(stories);
    const row = h('div', { class: 'stories-row', role: 'list', 'aria-label': 'Stories archive' });
    stories.slice(0, 24).forEach((s, i) => {
      const m = s.media[0];
      const ring = h('div', { class: 'ring' });
      const img = h('img', { alt: '' });
      const inner = h('div', { class: 'ring-in' }, img);
      ring.append(inner);
      if (m && m.path) loadThumbInto(ctx, inner, img, m, 320); else inner.classList.add('ph');
      row.append(h('button', { class: 'story', role: 'listitem', 'aria-label': `Story from ${fmtDate(s.ts)}`, onclick: () => openPosts(stories, i, flat) }, ring, h('span', { class: 'story-date' }, s.ts ? new Date(s.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—')));
    });
    if (stories.length > 24) row.append(h('a', { class: 'story more', href: '#/ig/profile/stories' }, h('div', { class: 'ring more-ring' }, '+' + (stories.length - 24)), h('span', { class: 'story-date' }, 'All')));
    root.append(row);
  }

  if (!posts.length) {
    root.append(empty('No posts found in this archive', 'The export did not include posts. Try the Profile, Reels or Messages tabs.'));
    return root;
  }
  const flat = viewerItemsFromPosts(posts);
  root.append(h('div', { class: 'row wrap' }, playButton(posts, `Play all ${fmtNum(posts.length)} posts`), stories.length ? playButton(stories, 'Play stories') : null));
  root.append(pagedGrid(ctx, posts, (p, i) => feedCard(ctx, p, i, flat), { page: 8, cls: 'feed-list' }));
  return root;
}

function feedCard(ctx, post, idx, flat) {
  const m = post.media[0];
  const mediaHost = h('button', { class: 'feed-media', 'aria-label': `Open ${post.media.length > 1 ? post.media.length + ' items' : m && m.type === 'video' ? 'video' : 'photo'}${post.ts ? ' from ' + fmtDate(post.ts) : ''}`, onclick: () => openPosts(null, idx, flat) });
  if (!m || m.missing || !m.path) { mediaHost.classList.add('ph', 'short'); mediaHost.append(icon('alert', 'ph-ic'), h('span', null, 'File missing from export')); }
  else {
    const img = h('img', { alt: post.caption ? post.caption.slice(0, 120) : 'Archive photo', decoding: 'async' });
    mediaHost.append(img);
    if (m.type === 'video') mediaHost.append(h('span', { class: 'badge big' }, icon('play')));
    else if (post.media.length > 1) mediaHost.append(h('span', { class: 'count-badge' }, `1/${post.media.length}`));
    loadThumbInto(ctx, mediaHost, img, m, 720);
  }
  const cap = h('p', { class: 'caption' });
  if (post.caption) {
    cap.append(h('strong', null, handle() + ' '), post.caption);
    if (post.caption.length > 160 || post.caption.split('\n').length > 3) {
      cap.classList.add('clamp');
      const more = h('button', { class: 'link-btn', onclick: () => { cap.classList.remove('clamp'); more.remove(); } }, 'more');
      cap.append(' ', more);
    }
  }
  return h('article', { class: 'card' },
    h('header', { class: 'card-head' }, avatar(ctx, 'sm'), h('div', null, h('strong', null, handle()), post.archived ? h('span', { class: 'muted small' }, ' · archived') : null)),
    mediaHost, cap.firstChild ? cap : null,
    h('time', { class: 'muted small card-date' }, post.ts ? fmtDate(post.ts, true) : 'No date in archive'));
}

/* ---------------- Reels ---------------- */
export function reelsView(ctx) {
  if (!app.hasArchive) return noArchive();
  const reels = app.index.reels;
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Reels & videos'), connectionBanner());
  if (!reels.length) { root.append(empty('No reels in this archive', 'This export contains no reels or none were recognised.')); return root; }
  const flat = viewerItemsFromPosts(reels);
  root.append(h('div', { class: 'row wrap' }, playButton(reels, 'Play all reels')));
  root.append(pagedGrid(ctx, reels, (r, i) => tile(ctx, r, () => openPosts(reels, i, flat), 'tall'), { cls: 'grid reels-grid' }));
  return root;
}

/* ---------------- Profile ---------------- */
const TABS = [['', 'Posts', 'grid'], ['reels', 'Reels', 'reels'], ['stories', 'Stories', 'layers'], ['saved', 'Saved', 'bookmark'], ['activity', 'Activity', 'heart']];

export function profileView(ctx, sub, query) {
  if (!app.hasArchive) return noArchive();
  const { profile, stats } = app.index;
  const stat = (n, label) => h('div', { class: 'stat' }, h('strong', null, n ? fmtNum(n) : '—'), h('span', null, label));
  const head = h('header', { class: 'profile-head' },
    avatar(ctx, 'xl'),
    h('div', { class: 'profile-main' },
      h('div', { class: 'row between' }, h('h1', { class: 'username' }, profile.username || 'Archive'), h('a', { class: 'icon-btn', href: '#/ig/import', 'aria-label': 'Archive settings and import' }, icon('settings'))),
      h('div', { class: 'stats' }, stat(stats.posts, 'posts'), stat(stats.followers, 'followers'), stat(stats.following, 'following'))),
    h('div', { class: 'profile-bio' }, profile.name ? h('strong', null, profile.name) : null, profile.bio ? h('p', null, profile.bio) : null,
      profile.website && safeHref(profile.website) ? h('a', { href: safeHref(profile.website), target: '_blank', rel: 'noopener noreferrer' }, profile.website) : null));

  const arch = h('p', { class: 'archive-note muted small' },
    `Archive: ${fmtNum(stats.messages)} messages in ${fmtNum(stats.threads)} chats · ${fmtNum(stats.stories)} stories · ${fmtNum(stats.reels)} reels · ${fmtNum(stats.mediaFiles)} media files`);

  const tabs = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Profile sections' },
    TABS.map(([key, label, ic]) => h('a', { class: 'tab', role: 'tab', href: key ? `#/ig/profile/${key}` : '#/ig/profile', 'aria-selected': String((sub || '') === key), 'aria-label': label, title: label }, icon(ic), h('span', null, label))));

  const body = h('div', { class: 'tab-body' });
  const root = h('div', { class: 'page' }, head, arch, connectionBanner(), tabs, body);
  const f = (query && query.get('f')) || '';
  const pass = (it) => !f || (f === 'unreviewed' ? !has(keyOf(it), 'r') : f === 'starred' ? has(keyOf(it), 's') : f === 'flagged' ? has(keyOf(it), 'f') : true);
  const filterBar = () => h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by your review marks' },
    [['', 'All'], ['unreviewed', 'Unreviewed'], ['starred', 'Starred'], ['flagged', 'Flagged']].map(([k, l]) => h('a', { class: 'chip', href: `#/ig/profile${sub ? '/' + sub : ''}${k ? '?f=' + k : ''}`, 'aria-pressed': String(f === k) }, l)));
  const grid = (all, tall) => {
    if (!all.length) return empty('Nothing here', 'This archive has no items in this section.');
    const list = all.filter(pass);
    const flat = viewerItemsFromPosts(list);
    return h('div', null, filterBar(), list.length ? h('div', { class: 'row wrap' }, playButton(list, `Play all ${fmtNum(list.length)}`)) : null, list.length ? pagedGrid(ctx, list, (p, i) => tile(ctx, p, () => openPosts(list, i, flat), tall ? 'tall' : ''), { cls: tall ? 'grid reels-grid' : 'grid' }) : empty('No items match this filter', 'Mark items as Reviewed, Starred or Flagged in the viewer (buttons or R / S / F keys).'));
  };
  switch (sub || '') {
    case '': body.append(grid(app.index.posts)); break;
    case 'reels': body.append(grid(app.index.reels, true)); break;
    case 'stories': body.append(grid(app.index.stories, true)); break;
    case 'saved': body.append(savedList()); break;
    case 'activity': body.append(activityPanel(ctx)); break;
    default: body.append(grid(app.index.posts));
  }
  return root;
}

function extLink(url, text) {
  const href = safeHref(url);
  return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text || 'Open on Instagram', ' ', icon('external', 'inline')) : null;
}

function savedList() {
  const list = app.index.saved;
  const wrap = h('div');
  wrap.append(h('p', { class: 'muted small note' }, 'Instagram exports saved items as links only (owner, date, URL) — the saved photos and videos themselves are not part of the export.'));
  if (!list.length) { wrap.append(empty('No saved items', 'saved_posts.json was not found in this archive.')); return wrap; }
  const ul = h('ul', { class: 'list' });
  for (const s of list) ul.append(h('li', { class: 'list-row' }, icon('bookmark'), h('div', { class: 'grow' }, h('strong', null, s.owner || 'Saved item'), h('div', { class: 'muted small' }, s.ts ? 'Saved ' + fmtDate(s.ts) : 'Saved (date unavailable)')), extLink(s.url)));
  wrap.append(ul);
  return wrap;
}

function activityPanel(ctx) {
  const wrap = h('div');
  const body = h('div');
  const sets = [['followers', 'Followers'], ['following', 'Following'], ['likes', 'Likes'], ['comments', 'Comments']];
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Activity type' });
  const render = (key) => {
    for (const c of chips.children) c.setAttribute('aria-pressed', String(c.dataset.k === key));
    clear(body);
    const list = app.index[key];
    if (!list.length) { body.append(empty(`No ${key} data`, 'This section was not found in the archive.')); return; }
    body.append(pagedGrid(ctx, list, (x) => {
      if (key === 'comments') return h('li', { class: 'list-row col' }, h('p', { class: 'pre' }, x.text), h('div', { class: 'muted small' }, [x.owner ? `On ${x.owner}'s post` : '', x.ts ? fmtDateTime(x.ts) : ''].filter(Boolean).join(' · ')));
      if (key === 'likes') return h('li', { class: 'list-row' }, icon('heart'), h('div', { class: 'grow' }, h('strong', null, x.owner || 'Liked post'), h('div', { class: 'muted small' }, x.ts ? fmtDateTime(x.ts) : 'Date unavailable')), extLink(x.url));
      return h('li', { class: 'list-row' }, icon('user'), h('div', { class: 'grow' }, h('strong', null, x.name), h('div', { class: 'muted small' }, x.ts ? 'Since ' + fmtDate(x.ts) : '')), extLink(x.url, 'Profile'));
    }, { page: 80, cls: 'list' }));
  };
  for (const [k, label] of sets) chips.append(h('button', { class: 'chip', 'data-k': k, onclick: () => render(k) }, `${label} (${fmtNum(app.index.stats[k])})`));
  wrap.append(chips, body);
  render('followers');
  return wrap;
}

/* ---------------- Messages ---------------- */
export function messagesView(ctx) {
  if (!app.hasArchive) return noArchive();
  const list = app.index.threadList;
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Messages'), connectionBanner());
  if (!list.length) { root.append(empty('No messages in this archive', 'The export does not include a messages folder, or it was empty.')); return root; }
  const folderLabel = (f) => (f && f !== 'inbox' ? ` · ${f.replace(/_/g, ' ')}` : '');
  root.append(pagedGrid(ctx, list, (t) => h('li', null, h('a', { class: 'thread-row', href: `#/ig/messages/${t.id}` },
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
  if (!t) return empty('Conversation not found', 'It may have been removed. Go back to the list.', h('a', { class: 'btn', href: '#/ig/messages' }, 'All messages'));
  const msgs = t.messages, me = app.index.me;
  const group = t.participants.length > 2;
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
    const mine = me && m.sender === me;
    const el = h('div', { class: `msg ${mine ? 'me' : 'them'}`, id: `m${i}` });
    if (!mine && (group || !me)) el.append(h('div', { class: 'msg-sender' }, m.sender || 'Unknown'));
    const bubble = h('div', { class: 'bubble' });
    for (const r of m.media) bubble.append(msgMedia(r, i));
    if (m.text) bubble.append(h('p', { class: 'pre' }, m.text));
    if (m.share) {
      const href = m.share.link && safeHref(m.share.link);
      bubble.append(h('div', { class: 'share' }, m.share.text ? h('p', { class: 'pre' }, m.share.text) : null, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Shared link ', icon('external', 'inline')) : null));
    }
    if (m.unsent) bubble.append(h('p', { class: 'muted small' }, 'Message was unsent'));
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
    const b = h('button', { class: 'msg-media', 'aria-label': r.type === 'video' ? 'Open video' : 'Open photo', onclick: () => openViewer(media, Math.max(0, viewerIndexOf(mi, r))) }, img, r.type === 'video' ? h('span', { class: 'badge' }, icon('play')) : null);
    loadThumbInto(ctx, b, img, r, 320);
    return b;
  }

  const root = h('div', { class: 'page thread' },
    h('div', { class: 'thread-head' }, h('a', { class: 'icon-btn', href: '#/ig/messages', 'aria-label': 'Back to messages' }, icon('back')),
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
  const input = h('input', { type: 'search', class: 'search-input', placeholder: 'Search captions, messages, saved, comments, people', 'aria-label': 'Search your archive', autocomplete: 'off', spellcheck: 'false' });
  const results = h('div', { class: 'results', 'aria-live': 'polite' });
  const scopes = [['all', 'All'], ['posts', 'Posts'], ['messages', 'Messages'], ['saved', 'Saved'], ['comments', 'Comments'], ['people', 'People']];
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
    if (want('posts')) {
      const hits = [...ix.posts, ...ix.reels, ...ix.stories].filter((p) => p.caption && p.caption.toLowerCase().includes(q)).slice(0, 100);
      if (hits.length) {
        any = true;
        const flat = viewerItemsFromPosts(hits);
        results.append(section('Posts & reels', hits.length, pagedGrid(ctx, hits, (p, i) => tile(ctx, p, () => openPosts(hits, i, flat)), { cls: 'grid' })));
      }
    }
    if (want('saved')) {
      const hits = ix.saved.filter((s) => (s.owner + ' ' + s.url).toLowerCase().includes(q)).slice(0, 100);
      if (hits.length) { any = true; results.append(section('Saved', hits.length, h('ul', { class: 'list' }, hits.map((s) => h('li', { class: 'list-row' }, icon('bookmark'), h('div', { class: 'grow' }, h('strong', null, s.owner), h('div', { class: 'muted small' }, fmtDate(s.ts))), extLink(s.url)))))); }
    }
    if (want('comments')) {
      const hits = ix.comments.filter((c) => (c.text + ' ' + c.owner).toLowerCase().includes(q)).slice(0, 100);
      if (hits.length) { any = true; results.append(section('Comments', hits.length, h('ul', { class: 'list' }, hits.map((c) => h('li', { class: 'list-row col' }, h('p', { class: 'pre' }, snippet(c.text, q)), h('div', { class: 'muted small' }, [c.owner ? `On ${c.owner}'s post` : '', fmtDate(c.ts)].filter(Boolean).join(' · '))))))); }
    }
    if (want('people')) {
      const hits = [...ix.followers.map((x) => ({ ...x, rel: 'Follower' })), ...ix.following.map((x) => ({ ...x, rel: 'Following' }))].filter((x) => x.name.toLowerCase().includes(q)).slice(0, 100);
      if (hits.length) { any = true; results.append(section('People', hits.length, h('ul', { class: 'list' }, hits.map((x) => h('li', { class: 'list-row' }, icon('user'), h('div', { class: 'grow' }, h('strong', null, x.name), h('div', { class: 'muted small' }, x.rel)), extLink(x.url, 'Profile')))))); }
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
      if (hits.length) { any = true; results.append(section('Messages', hits.length, h('ul', { class: 'list' }, hits.map((m) => h('li', null, h('a', { class: 'list-row col link-row', href: `#/ig/messages/${m.id}?m=${m.i}` }, h('div', { class: 'row between' }, h('strong', null, m.title), h('span', { class: 'muted small' }, fmtDate(m.ts))), h('p', { class: 'pre' }, h('span', { class: 'muted' }, m.sender + ': '), snippet(m.text, q)))))))); }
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
      h('p', { class: 'muted' }, `${fmtNum(s.posts)} posts · ${fmtNum(s.reels)} reels · ${fmtNum(s.stories)} stories · ${fmtNum(s.threads)} chats (${fmtNum(s.messages)} messages) · ${fmtNum(s.saved)} saved · ${fmtNum(s.followers)} followers · ${fmtNum(s.following)} following`),
      h('p', { class: 'muted small' }, app.connected ? `Reading photos and videos directly from: ${app.source.label}.` : 'The searchable index is stored in this browser, but your original photos and videos are not currently accessible. Reconnect them below.'),
      h('div', { class: 'row wrap' },
        !app.connected ? h('button', { class: 'btn primary', onclick: actions.reconnect }, icon('refresh'), 'Reconnect original files') : null,
        h('button', { class: 'btn danger', onclick: actions.clear }, icon('trash'), 'Clear archive from this device')));
    if (meta.report && (meta.report.warnings.length || meta.report.orphanMedia)) {
      const r = meta.report;
      status.append(h('details', { class: 'report' }, h('summary', null, `Import notes (${r.warnings.length + (r.orphanMedia ? 1 : 0)})`),
        h('ul', null, r.warnings.map((w) => h('li', null, h('code', null, w.file), ' — ', w.problem)),
          r.orphanMedia ? h('li', null, `${r.orphanMedia} media file(s) had no metadata entry and are shown without date or caption.`) : null)));
    }
  } else {
    status.append(h('div', { class: 'row between' }, h('h2', null, 'No archive on this device'), h('span', { class: 'pill' }, 'Empty')),
      h('p', { class: 'muted' }, 'Choose how to load the Instagram data export you previously downloaded. This app never connects to Instagram.'));
  }
  root.append(status);

  /* import methods */
  const methods = h('section', { class: 'panel' }, h('h2', null, ix ? 'Replace with a different archive' : 'Import your archive'));
  const method = (ic, title, text, btnLabel, onclick, primary, extra) => h('div', { class: 'method' }, icon(ic, 'big'), h('div', { class: 'grow' }, h('h3', null, title), h('p', { class: 'muted small' }, text), extra), h('button', { class: `btn ${primary ? 'primary' : ''}`, onclick }, btnLabel));
  methods.append(
    method('zip', 'ZIP file (recommended)', 'Pick the original ZIP from Instagram. If your export came in several parts, select all of them at once. Parsed locally; nothing is uploaded and the ZIP is not copied.', 'Choose ZIP file(s)', actions.zip, true,
      caps.deflate ? null : h('p', { class: 'warn-text small' }, 'This browser cannot decompress ZIP files. Update Chrome.')),
    method('folder', 'Archive folder', caps.dir ? 'Pick the extracted export folder. Chrome/Edge on desktop can remember it so you only need to re-grant permission later.' : 'Your browser has no folder picker (Android Chrome does not). Use the ZIP option, or try the fallback — it only works if your browser really supports selecting folders.', 'Choose archive folder', actions.folder, false),
    method('file', 'Individual files (partial)', 'Select extracted JSON/HTML files and media files together. Folder structure is unavailable, so this is a partial import matched by file name.', 'Choose files', actions.files, false),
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
      h('li', null, h('strong', null, 'Indexed in this app: '), 'parsed metadata (captions, dates, file names, message text, follower names) and small preview thumbnails, stored in this browser’s IndexedDB.'),
      h('li', null, h('strong', null, 'Not copied: '), 'your original photos, videos and ZIP stay in the file/folder you selected and are read on demand.'),
      h('li', null, h('strong', null, 'No servers: '), 'no analytics, no uploads, no message content in logs. The service worker caches only the app’s own code, never your archive.'),
      h('li', null, h('strong', null, 'Can be lost: '), 'browsers or Android may clear site data, and a ZIP chosen via a basic file picker must be selected again after you close the app. Your original files are never affected.'))));

  root.append(h('p', { class: 'muted small' }, h('a', { href: '#/settings' }, 'Google account, tracking and install options are in Settings')));
  return root;
}

export function googlePanel(actions) {
  const gp = getPrefs();
  const panel = h('section', { class: 'panel' }, h('h2', null, icon('google'), ' Google account & tracking'));
  if (!clientConfigured()) {
    panel.append(h('p', { class: 'muted small' }, 'Optional. Add your GOOGLE_CLIENT_ID to config.js to enable one-time Google sign-in per device and a Google Sheet that tracks your imports and review marks (README, section 5). The rest of the app works without it.'));
    return panel;
  }
  const signed = !!gp.email;
  panel.append(
    h('div', { class: 'row between wrap' },
      h('span', null, signed ? h('span', null, 'Signed in as ', h('strong', null, gp.email)) : 'Not signed in'),
      signed ? h('button', { class: 'btn small', onclick: actions.google.signOut }, 'Sign out of this device') : h('button', { class: 'btn primary small', onclick: actions.google.signIn }, 'Sign in with Google')));
  panel.append(h('p', { class: 'muted small' }, signed ? 'This device is registered. You will not be asked to sign in again here unless you sign out or clear this site’s data.' : 'Sign in once per device. Tracking options below are on by default.'));
  const cb = (key, label, help) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: gp[key] ? true : null, disabled: signed ? null : true, onchange: (e) => actions.google.setPref(key, e.target.checked, e.target) }),
    h('span', null, h('strong', null, label), h('span', { class: 'muted small block' }, help)));
  panel.append(
    cb('logImports', 'Log each import to a Google Sheet', 'Adds a row with the date, source name and COUNTS (posts/memories, chats, messages, people, missing media).'),
    cb('syncItems', 'Sync my item list to the Sheet', 'One row per Instagram post/reel/story or Snapchat memory: type, date, file name, media count and your review marks.'),
    cb('captions', 'Include Instagram captions in the item list', 'Sends Instagram caption text to a Sheet in your own Google account. On by default; switch off if captions contain details you do not want copied.'));
  const c = counts();
  panel.append(h('p', { class: 'muted small' }, `Your marks on this device: ${c.r} reviewed · ${c.s} starred · ${c.f} flagged. Mark items in the viewer (buttons, or R / S / F keys).`));
  const safe = gp.sheetUrl && safeHref(gp.sheetUrl);
  panel.append(h('div', { class: 'row wrap' },
    h('button', { class: 'btn', disabled: signed && (gp.logImports || gp.syncItems) ? null : true, onclick: actions.google.sync }, icon('refresh'), 'Sync to Sheet now'),
    safe ? h('a', { class: 'btn', href: safe, target: '_blank', rel: 'noopener noreferrer' }, 'Open tracker sheet ', icon('external', 'inline')) : null),
    h('p', { class: 'muted small' }, gp.lastSync ? `Last sync: ${fmtDateTime(gp.lastSync)}.` : 'Not synced yet.', gp.pending.length ? ` ${gp.pending.length} import log row(s) waiting to be sent.` : '', ' Syncs automatically after imports and mark changes while Google’s sign-in token is valid (about an hour); otherwise tap “Sync to Sheet” at the top. The Sheet lives in your own Drive; edits you make in it are overwritten by the next sync. Never sent: messages, chats, photos, videos, people names, comments, likes or locations.'));
  return panel;
}

export function usagePanel() {
  const T = window.InstaVaultTrack;
  if (!T || !T.active) return null;
  return h('section', { class: 'panel' }, h('h2', null, icon('info'), ' Usage sharing'),
    h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: T.getConsent() === 'yes' ? true : null, onchange: (e) => T.setConsent(e.target.checked) }),
      h('span', null, h('strong', null, 'Share basic usage with the app admin'), h('span', { class: 'muted small block' }, T.describe()))));
}
