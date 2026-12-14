// snap-files.js — "Files": browse EVERY file inside the opened ZIP(s) like a file explorer, whatever the export's
// structure. Folders, photo/video thumbnails (tap to view, or Play all), and a text reader for JSON/HTML/TXT
// (shown as plain text only — HTML is never rendered). Works even when the export was not recognised.
import { h, icon, clear, fmtDate, fmtBytes, fmtNum, debounce, kindOfPath, baseName, UserError } from './util.js';
import { app, getBlob } from './state.js';
import { openViewer, viewerItemsFromPosts } from './viewer.js';
import { playButton } from './player.js';
import { tile, pagedGrid, empty, noArchive, connectionBanner } from './snap-views.js';

const TEXT_RX = /\.(json|txt|html?|csv|xml|md|log|js|css)$/i;
const DATE_RX = /^(\d{4})-(\d{2})-(\d{2})[_-]/;
const cache = new WeakMap();   // source -> folder tree (built once per opened archive)

async function tree() {
  const src = app.source;
  let t = cache.get(src);
  if (t) return t;
  const entries = await src.list();
  const dirs = new Map([['', { sub: new Set(), files: [], total: 0 }]]);
  const node = (d) => { let n = dirs.get(d); if (!n) dirs.set(d, (n = { sub: new Set(), files: [], total: 0 })); return n; };
  const all = [];
  for (const e of entries) {
    if (!e.path || e.path.endsWith('/')) continue;
    const parts = e.path.split('/');
    const name = parts.pop();
    const d = parts.join('/');
    const dm = DATE_RX.exec(name);
    const f = { path: e.path, name, dir: d, size: e.usize ?? e.size ?? 0, ts: dm ? Date.UTC(+dm[1], +dm[2] - 1, +dm[3]) : (e.mtime || null), type: kindOfPath(e.path) };
    node(d).files.push(f); all.push(f);
    let cur = '';
    node('').total++;
    for (let i = 0; i < parts.length; i++) {
      const parent = cur; cur = cur ? `${cur}/${parts[i]}` : parts[i];
      node(parent).sub.add(cur); node(cur).total++;
    }
  }
  t = { dirs, all };
  cache.set(src, t);
  return t;
}

const hrefDir = (p) => `#/sc/files${p ? `?p=${encodeURIComponent(p)}` : ''}`;
const hrefFile = (p) => `#/sc/file?p=${encodeURIComponent(p)}`;
const pseudo = (f) => ({ media: [{ path: f.path, name: f.name, type: f.type, ts: f.ts, missing: false }], ts: f.ts, caption: f.name });
const SORTS = { name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }), date: (a, b) => (b.ts || 0) - (a.ts || 0), size: (a, b) => b.size - a.size };

export async function filesView(ctx, query) {
  if (!app.hasArchive) return noArchive();
  const root = h('div', { class: 'page' }, h('h1', { class: 'page-title' }, 'Files'), connectionBanner());
  if (!app.connected) { root.append(empty('Reconnect to browse files', 'Files are read straight from your ZIP(s). Choose the same ZIP file(s) again.', h('a', { class: 'btn primary', href: '#/sc/import' }, 'Reconnect'))); return root; }
  const spin = h('div', { class: 'spinner', role: 'status', 'aria-label': 'Reading file list' });
  root.append(spin);
  let t;
  try { t = await tree(); } catch (e) { spin.remove(); root.append(empty('Could not read the file list', e instanceof UserError ? e.userMessage : 'The archive could not be listed.')); return root; }
  spin.remove();
  if (ctx.dead) return root;

  let p = (query && query.get('p')) || '';
  if (!p) { let n = t.dirs.get(''); while (n.files.length === 0 && n.sub.size === 1) { p = [...n.sub][0]; n = t.dirs.get(p); } }   // skip a lone wrapper folder
  const dir = t.dirs.get(p) || { sub: new Set(), files: [], total: 0 };
  const filter = (query && query.get('t')) || '', sort = (query && query.get('s')) || 'name';
  const link = (np, nt = filter, ns = sort) => `#/sc/files?${new URLSearchParams({ ...(np ? { p: np } : {}), ...(nt ? { t: nt } : {}), ...(ns !== 'name' ? { s: ns } : {}) })}`;

  if (app.index.filesOnly) root.append(h('div', { class: 'banner', role: 'status' }, icon('info'), h('span', null, 'The export’s data files weren’t recognised, so every file in your ZIP is shown here as it is. Photos and videos open in the viewer; JSON/HTML/TXT open as text.')));

  // breadcrumb
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Folder path' }, h('a', { href: link('') }, 'All files'));
  let acc = '';
  for (const part of p.split('/').filter(Boolean)) { acc = acc ? `${acc}/${part}` : part; crumbs.append(h('span', null, ' › '), h('a', { href: link(acc) }, part)); }
  root.append(crumbs);

  // search across every file name
  const results = h('div', { class: 'results' });
  const input = h('input', { type: 'search', class: 'search-input', placeholder: 'Search file names in the whole archive', 'aria-label': 'Search file names', autocomplete: 'off', spellcheck: 'false' });
  const body = h('div');
  root.append(h('div', { class: 'search-box' }, icon('search'), input), results, body);
  input.addEventListener('input', debounce(() => {
    const q = input.value.trim().toLowerCase(); clear(results);
    body.hidden = q.length >= 2;
    if (q.length < 2) return;
    const hits = []; for (const f of t.all) { if (f.path.toLowerCase().includes(q)) { hits.push(f); if (hits.length >= 200) break; } }
    results.append(h('p', { class: 'muted small' }, `${hits.length}${hits.length >= 200 ? '+' : ''} matching files`), h('ul', { class: 'list' }, hits.map((f) => fileRow(f, true))));
  }, 200));

  const chips = [['', 'All'], ['image', 'Photos'], ['video', 'Videos'], ['audio', 'Audio'], ['text', 'Text/JSON/HTML'], ['other', 'Other']];
  body.append(h('div', { class: 'row wrap between' },
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by type' }, chips.map(([k, l]) => h('a', { class: 'chip', href: link(p, k), 'aria-pressed': String(filter === k) }, l))),
    h('div', { class: 'row' }, h('label', { class: 'muted small', for: 'sortsel' }, 'Sort '), h('select', { id: 'sortsel', class: 'search-input', style: { width: 'auto' }, onchange: (e) => { location.hash = link(p, filter, e.target.value); } },
      [['name', 'Name'], ['date', 'Date'], ['size', 'Size']].map(([k, l]) => h('option', { value: k, selected: sort === k ? true : null }, l))))));

  // folders
  const subs = [...dir.sub].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (subs.length && !filter) body.append(h('ul', { class: 'list' }, subs.map((s) => h('li', null, h('a', { class: 'list-row link-row', href: link(s) }, icon('folder'), h('div', { class: 'grow' }, h('strong', null, s.split('/').pop()), h('div', { class: 'muted small' }, `${fmtNum(t.dirs.get(s).total)} files`)))))));

  // files in this folder
  const kindOf = (f) => (f.type === 'image' || f.type === 'video' || f.type === 'audio' ? f.type : TEXT_RX.test(f.name) ? 'text' : 'other');
  const files = dir.files.filter((f) => !filter || kindOf(f) === filter).sort(SORTS[sort] || SORTS.name);
  const isMedia = (f) => f.type === 'image' || f.type === 'video' || f.type === 'audio';
  const media = files.filter(isMedia);
  const others = files.filter((f) => !isMedia(f));
  body.append(h('p', { class: 'muted small' }, `${fmtNum(files.length)} file${files.length === 1 ? '' : 's'} here${dir.total > files.length ? ` · ${fmtNum(dir.total)} including subfolders` : ''}`));
  if (media.length) {
    const posts = media.map(pseudo), flat = viewerItemsFromPosts(posts);
    if (media.some((f) => f.type !== 'audio')) body.append(h('div', { class: 'row wrap' }, playButton(posts.filter((x) => x.media[0].type !== 'audio'), `Play ${fmtNum(media.filter((f) => f.type !== 'audio').length)} here`)));
    body.append(pagedGrid(ctx, posts, (it, i) => tile(ctx, it, () => openViewer(flat.items, flat.starts[i] || 0, { title: 'Files' })), { cls: 'grid' }));
  }
  if (others.length) body.append(pagedGrid(ctx, others, (f) => fileRow(f, false), { page: 100, cls: 'list' }));
  if (!subs.length && !files.length) body.append(empty('This folder is empty', ''));
  return root;
}

function fileRow(f, showPath) {
  const sub = [showPath ? f.dir || '(root)' : '', fmtBytes(f.size), f.ts ? fmtDate(f.ts) : ''].filter(Boolean).join(' · ');
  const row = (children, attrs) => h('li', null, h('a', { class: 'list-row link-row', ...attrs }, ...children));
  const kids = [icon(f.type === 'image' || f.type === 'video' ? 'layers' : f.type === 'audio' ? 'mic' : 'file'), h('div', { class: 'grow' }, h('strong', { class: 'ellipsis' }, f.name), h('div', { class: 'muted small ellipsis' }, sub))];
  if (f.type === 'image' || f.type === 'video') return row(kids, { href: hrefFile(f.path) });
  return row(kids, { href: hrefFile(f.path) });
}

const CHUNK = 256 * 1024;
export async function fileView(ctx, query) {
  const path = (query && query.get('p')) || '';
  const name = baseName(path), dirPath = path.split('/').slice(0, -1).join('/');
  const root = h('div', { class: 'page' },
    h('div', { class: 'row between' }, h('a', { class: 'btn', href: hrefDir(dirPath) }, icon('back'), 'Back'), h('h1', { class: 'page-title ellipsis' }, name || 'File')));
  if (!app.hasArchive || !app.connected) { root.append(empty('Archive not connected', 'Reconnect your ZIP(s) to open files.', h('a', { class: 'btn primary', href: '#/sc/import' }, 'Reconnect'))); return root; }
  const kind = kindOfPath(path);
  let blob;
  try { blob = await getBlob(path); } catch (e) { root.append(empty('Could not open this file', e instanceof UserError ? e.userMessage : 'The file could not be read.')); return root; }
  if (ctx.dead) return root;
  const url = ctx.scope.make(blob);
  const actions = h('div', { class: 'row wrap' }, h('a', { class: 'btn', href: url, download: name }, icon('download'), `Download (${fmtBytes(blob.size)})`));
  root.append(actions);
  if (kind === 'image' || kind === 'video' || kind === 'audio') {
    const tp = { media: [{ path, name, type: kind, missing: false }], caption: name };
    const flat = viewerItemsFromPosts([tp]);
    root.append(h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: () => openViewer(flat.items, 0, { title: name }) }, icon('play'), 'Open')));
    setTimeout(() => { if (!ctx.dead) openViewer(flat.items, 0, { title: name }); }, 0);
    return root;
  }
  if (!TEXT_RX.test(name)) { root.append(empty('No preview for this file type', 'You can download it with the button above.')); return root; }
  // Plain-text reader. Content is always inserted with textContent, so HTML in the file is shown as text, never run.
  const pre = h('pre', { class: 'filetext' });
  const more = h('button', { class: 'btn', hidden: true }, 'Load more');
  let offset = 0;
  const load = async () => {
    const part = blob.slice(offset, offset + CHUNK); offset += CHUNK;
    let txt = await part.text();
    if (offset === CHUNK && /\.json$/i.test(name) && blob.size <= 2 * 1024 * 1024) { try { txt = JSON.stringify(JSON.parse(txt), null, 2); offset = blob.size; } catch { /* show raw */ } }
    pre.append(document.createTextNode(txt));
    more.hidden = offset >= blob.size;
  };
  more.onclick = load;
  await load();
  root.append(pre, more);
  return root;
}
