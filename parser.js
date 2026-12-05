// parser.js — discovers and parses an Instagram data export (JSON, with best-effort HTML).
// It never assumes a folder exists, tolerates nested root folders / multi-part exports, repairs
// Instagram's mojibake text, and only reports data that is actually present in the archive.
// It never logs archive content (only counts and file names appear in the returned report).

import { fixText, toMs, normPath, baseName, dirName, kindOfPath, tick, UserError } from './util.js';

/* ---------------- File lookup ---------------- */
function cleanRel(p) {
  const out = [];
  for (const seg of normPath(p).split('/')) {
    if (seg === '..') out.pop(); else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
}

class FileMap {
  constructor(entries) {
    this.byPath = new Map(); this.byBase = new Map(); this.entries = entries;
    for (const e of entries) {
      const lp = e.path.toLowerCase();
      if (!this.byPath.has(lp)) this.byPath.set(lp, e);
      const b = lp.slice(lp.lastIndexOf('/') + 1);
      let l = this.byBase.get(b); if (!l) this.byBase.set(b, (l = []));
      l.push(e);
    }
  }
  // Resolve a (possibly relative, possibly prefixed) URI from metadata to an archive entry.
  resolve(uri, baseDir = '') {
    if (!uri || typeof uri !== 'string' || /^[a-z][a-z0-9+.-]*:/i.test(uri)) return null;
    const variants = new Set([uri, fixText(uri)]);
    try { variants.add(decodeURIComponent(uri)); } catch { /* not percent-encoded */ }
    for (const v of variants) {
      const n = cleanRel(v);
      for (const cand of [n, cleanRel(`${baseDir}/${v}`)]) {
        const hit = this.byPath.get(cand.toLowerCase());
        if (hit) return hit;
      }
      const ln = n.toLowerCase();
      const list = this.byBase.get(ln.slice(ln.lastIndexOf('/') + 1));
      if (list) {
        const hit = list.find((e) => { const lp = e.path.toLowerCase(); return lp === ln || lp.endsWith('/' + ln); });
        if (hit) return hit;
        if (list.length === 1) return list[0];
      }
    }
    return null;
  }
}

/* ---------------- Helpers ---------------- */
const SKIP_DIRS = /(^|\/)(ads_information|security_and_login_information|logged_information|preferences|apps_and_websites_off_of_instagram|information_about_you|monetization|your_topics|shopping)(\/|$)/i;
const DIR_OK = /(^|\/)(media|messages|your_instagram_activity|your_activity_across_instagram|connections|followers_and_following|saved|likes|comments|personal_information|account_information|content|photos_and_videos|activity|inbox)(\/|$)/i;
const NAME_OK = /(^|\/)(profile|media|photos|messages|connections|saved|stories|comments|likes|posts?_\d+|followers(_\d+)?|following|reels|stories|archived_posts|personal_information)\.(json|html?)$/i;

function isCandidate(p, loose) {
  if (!/\.(json|html?)$/i.test(p)) return false;
  if (SKIP_DIRS.test(p)) return false;
  return loose || DIR_OK.test(p) || NAME_OK.test(p);
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function makeRef(fs, uri, baseDir, ts, forceType) {
  const hit = fs.resolve(uri, baseDir);
  const name = fixText(baseName(String(uri || '')));
  return { path: hit ? hit.path : null, name, type: forceType || kindOfPath(hit ? hit.path : String(uri || '')), ts: toMs(ts), missing: !hit };
}

function exifTs(m) {
  const md = m && m.media_metadata;
  const ex = md && ((md.photo_metadata && md.photo_metadata.exif_data) || (md.video_metadata && md.video_metadata.exif_data));
  const t = Array.isArray(ex) && ex[0] && (ex[0].taken_timestamp || ex[0].date_time_original);
  return t || null;
}

// Convert a list of Instagram media entries (posts/stories/reels) into items.
function entriesToItems(list, kind, fs, base, used, archived) {
  const items = [];
  for (const el of list) {
    if (!el || typeof el !== 'object') continue;
    let media = [];
    let caption = '', ts = null;
    if (Array.isArray(el.media)) {
      for (const m of el.media) {
        if (!m || !m.uri) continue;
        media.push(makeRef(fs, m.uri, base, m.creation_timestamp || exifTs(m)));
      }
      const first = el.media[0] || {};
      caption = fixText(el.title || first.title || '');
      ts = toMs(el.creation_timestamp || first.creation_timestamp || exifTs(first));
    } else if (el.uri || el.path) {
      const m = makeRef(fs, el.uri || el.path, base, el.creation_timestamp || el.taken_at || exifTs(el));
      media.push(m);
      caption = fixText(el.title || el.caption || '');
      ts = toMs(el.creation_timestamp || el.taken_at || exifTs(el));
    } else continue;
    if (!media.length) continue;
    for (const m of media) if (m.path) used.add(m.path.toLowerCase());
    items.push({ kind, caption, ts: ts || media[0].ts || null, media, archived: !!archived });
  }
  return items;
}

function postCategory(path, hint) {
  const b = baseName(path).toLowerCase();
  if (hint === 'stories' || /^stories/.test(b) || /\/stories\//.test(path.toLowerCase()) && !/posts/.test(b)) return 'stories';
  if (hint === 'reels' || /^reels(?!_comments)/.test(b)) return 'reels';
  return 'posts';
}

/* ---------------- JSON classification ---------------- */
function classify(path, data) {
  const base = baseName(path).toLowerCase();
  if (Array.isArray(data)) {
    if (data.some((x) => x && Array.isArray(x.conversation))) return 'oldMessages';
    if (/^followers/.test(base)) return 'followers';
    if (/comments/.test(base)) return 'comments';
    if (/^following/.test(base)) return 'following';
    if (data.length && data.every((x) => x && typeof x === 'object') && data.some((x) => Array.isArray(x.media) || x.uri)) return postCategory(path);
    if (/^saved/.test(base)) return 'saved';
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data.participants) && Array.isArray(data.messages)) return 'thread';
  if (data.ig_stories) return 'stories';
  if (data.ig_reels_media) return 'reels';
  if (data.ig_archived_post_media) return 'archivedPosts';
  if (data.ig_profile_picture) return 'profilePhotos';
  if (data.profile_user) return 'profile';
  if (data.saved_saved_media) return 'saved';
  if (data.likes_media_likes) return 'likes';
  if (data.comments_media_comments || data.comments_reels_comments) return 'comments';
  if (data.relationships_following) return 'following';
  if (data.relationships_followers) return 'followers';
  if (Array.isArray(data.photos) || Array.isArray(data.videos)) return 'oldMedia';
  if (data.profile && typeof data.profile === 'object' && (data.profile.username || data.profile.name)) return 'oldProfile';
  if (data.followers && typeof data.followers === 'object' && !Array.isArray(data.followers)) return 'oldConnections';
  return null;
}

function smd(item) { return (item && item.string_map_data) || {}; }
function firstHref(item) {
  for (const v of Object.values(smd(item))) if (v && v.href) return v;
  const l = item.string_list_data && item.string_list_data[0];
  return l || {};
}

/* ---------------- Main ---------------- */
export async function buildIndex(source, { onProgress = () => {}, hint = {} } = {}) {
  const warnings = [];
  onProgress('Scanning files…', 0, 0);
  const raw = await source.list((n) => onProgress('Scanning files…', n, 0));
  const entries = raw.map((e) => ({ ...e, path: normPath(e.path) })).filter((e) => e.path);
  if (!entries.length) throw new UserError('empty', 'The selected source contains no files.');
  const fs = new FileMap(entries);
  const loose = source.kind === 'files' || source.kind === 'drive-file' || !!source.hasLoose;
  const used = new Set();

  const out = { posts: [], reels: [], stories: [], saved: [], likes: [], comments: [], followers: [], following: [], threads: new Map(), profile: {} };
  const report = { files: entries.length, parsedFiles: 0, skippedFiles: 0, htmlFiles: 0, duplicates: source.duplicates || 0, warnings };

  const candidates = entries.filter((e) => isCandidate(e.path, loose));
  const jsonFiles = candidates.filter((e) => /\.json$/i.test(e.path));
  const htmlFiles = candidates.filter((e) => /\.html?$/i.test(e.path));
  const readText = async (e) => (await source.getBlob(e.path)).text();

  /* ---- JSON pass ---- */
  let done = 0;
  for (const e of jsonFiles) {
    onProgress('Reading metadata…', ++done, jsonFiles.length);
    if (done % 8 === 0) await tick();
    let data;
    try { data = JSON.parse(await readText(e)); } catch (err) {
      warnings.push({ file: e.path, problem: 'Could not be parsed as JSON (file skipped).' }); report.skippedFiles++; continue;
    }
    const kind = classify(e.path, data);
    if (!kind) { report.skippedFiles++; continue; }
    report.parsedFiles++;
    const base = dirName(e.path);
    try { handleJson(kind, e.path, base, data, fs, used, out); }
    catch (err) { warnings.push({ file: e.path, problem: 'Unexpected structure (file skipped).' }); }
  }

  /* ---- HTML pass (best effort, only for kinds missing from JSON) ---- */
  const needPosts = !out.posts.length && !out.reels.length && !out.stories.length;
  const needThreads = !out.threads.size;
  const needPeople = !out.followers.length && !out.following.length;
  if (htmlFiles.length && (needPosts || needThreads || needPeople)) {
    let hd = 0;
    for (const e of htmlFiles) {
      const b = baseName(e.path).toLowerCase();
      const isMsg = /^message_\d+\.html?$/.test(b) && /(^|\/)messages\//i.test(e.path);
      const isPost = /^(posts?_\d+|stories|reels|archived_posts|media)\.html?$/.test(b);
      const isPeople = /^(followers(_\d+)?|following)\.html?$/.test(b);
      if (!((isMsg && needThreads) || (isPost && needPosts) || (isPeople && needPeople))) continue;
      onProgress('Reading HTML metadata…', ++hd, htmlFiles.length);
      if (hd % 6 === 0) await tick();
      try {
        const doc = new DOMParser().parseFromString(await readText(e), 'text/html');
        report.htmlFiles++;
        if (isMsg) handleHtmlThread(e.path, doc, fs, used, out);
        else if (isPost) handleHtmlPosts(e.path, doc, fs, used, out);
        else handleHtmlPeople(e.path, doc, out);
      } catch { warnings.push({ file: e.path, problem: 'HTML file could not be read (skipped).' }); }
    }
  }

  /* ---- Orphan media: files present but without metadata ---- */
  const orphanRx = [[/(^|\/)media\/(archived_)?posts\//i, 'posts'], [/(^|\/)media\/stories\//i, 'stories'], [/(^|\/)media\/reels\//i, 'reels']];
  let orphans = 0;
  for (const e of entries) {
    const lp = e.path.toLowerCase();
    if (used.has(lp)) continue;
    const t = kindOfPath(e.path);
    if (t !== 'image' && t !== 'video') continue;
    const cat = orphanRx.find(([rx]) => rx.test(e.path));
    if (!cat) continue;
    out[cat[1]].push({ kind: cat[1], caption: '', ts: null, noMeta: true, sortKey: e.path, media: [{ path: e.path, name: baseName(e.path), type: t, ts: null, missing: false }] });
    used.add(lp); orphans++;
  }
  report.orphanMedia = orphans;

  /* ---- Profile fallbacks ---- */
  const prof = out.profile;
  if (!prof.username) {
    const m = entries.map((e) => /(?:^|\/)instagram-([A-Za-z0-9._]+)-\d{4}-\d{2}-\d{2}/.exec(e.path)).find(Boolean) || /instagram-([A-Za-z0-9._]+)-\d{4}-\d{2}-\d{2}/.exec(hint.name || '');
    if (m) prof.username = m[1];
  }
  if (!prof.photo && out.profilePhotos && out.profilePhotos.length) {
    const p = out.profilePhotos.filter((x) => !x.missing).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0];
    if (p) prof.photo = p.path;
  }
  delete out.profilePhotos;

  /* ---- Sort ---- */
  const byTs = (a, b) => (b.ts || 0) - (a.ts || 0) || String(a.sortKey || '').localeCompare(String(b.sortKey || ''));
  for (const k of ['posts', 'reels', 'stories']) {
    // De-duplicate identical media sets (same file listed twice)
    const seen = new Set();
    out[k] = out[k].filter((it) => { const key = it.media.map((m) => m.path || m.name).join('|'); if (seen.has(key)) return false; seen.add(key); return true; });
    out[k].sort(byTs);
    out[k].forEach((it, i) => { it.id = `${k[0]}${i}`; });
  }
  for (const k of ['saved', 'likes', 'comments', 'followers', 'following']) out[k].sort(byTs);

  /* ---- Threads ---- */
  onProgress('Organising messages…', 0, 0);
  await tick();
  const threads = [...out.threads.values()];
  const sendersCount = new Map();
  for (const t of threads) {
    t.messages.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    for (const m of t.messages) if (m.sender) sendersCount.set(m.sender, (sendersCount.get(m.sender) || 0) + 1);
  }
  let me = null;
  if (prof.name && sendersCount.has(prof.name)) me = prof.name;
  else if (threads.length) {
    // The account owner appears in every thread; pick the name present in the most threads.
    const inThreads = new Map();
    for (const t of threads) for (const s of new Set(t.messages.map((m) => m.sender).filter(Boolean))) inThreads.set(s, (inThreads.get(s) || 0) + 1);
    const best = [...inThreads].sort((a, b) => b[1] - a[1])[0];
    if (best && (threads.length < 2 || best[1] >= Math.ceil(threads.length * 0.6))) me = best[0];
  }
  threads.sort((a, b) => (b.last || 0) - (a.last || 0));
  threads.forEach((t, i) => {
    t.id = `t${i}`; t.count = t.messages.length;
    t.first = t.messages[0] ? t.messages[0].ts : null; t.last = t.messages.length ? t.messages[t.messages.length - 1].ts : null;
    const lm = t.messages[t.messages.length - 1];
    t.preview = lm ? (lm.text ? lm.text.slice(0, 120) : lm.media.length ? '[media]' : lm.share ? '[shared link]' : '') : '';
    if (!t.title) t.title = t.participants.filter((p) => p !== me).join(', ') || t.participants.join(', ') || 'Conversation';
  });

  /* ---- Stats & missing media ---- */
  let mediaRefs = 0, missing = 0;
  const countRefs = (arr) => { for (const m of arr) { mediaRefs++; if (m.missing) missing++; } };
  for (const k of ['posts', 'reels', 'stories']) for (const it of out[k]) countRefs(it.media);
  let msgCount = 0;
  for (const t of threads) { msgCount += t.count; for (const m of t.messages) countRefs(m.media); }
  report.mediaRefs = mediaRefs; report.missingMedia = missing;
  if (missing) warnings.push({ file: '(media)', problem: `${missing} media file${missing === 1 ? ' is' : 's are'} referenced in metadata but not present in the selected files.` });
  if (report.duplicates) warnings.push({ file: '(archive)', problem: `${report.duplicates} duplicate file path${report.duplicates === 1 ? '' : 's'} ignored (first copy kept).` });
  if (htmlFiles.length && !jsonFiles.length) warnings.push({ file: '(format)', problem: 'This export is in HTML format. Posts, messages and followers are read on a best-effort basis; saved/likes/comments are only parsed from JSON exports. Re-request your data as JSON for the most complete result.' });

  const stats = {
    posts: out.posts.length, reels: out.reels.length, stories: out.stories.length,
    threads: threads.length, messages: msgCount, saved: out.saved.length, likes: out.likes.length,
    comments: out.comments.length, followers: out.followers.length, following: out.following.length,
    files: entries.length, mediaFiles: entries.filter((e) => ['image', 'video'].includes(kindOfPath(e.path))).length,
  };
  const total = stats.posts + stats.reels + stats.stories + stats.threads + stats.saved + stats.likes + stats.comments + stats.followers + stats.following;
  if (!total) {
    throw new UserError('no-data', 'No Instagram data was recognised in this selection. Make sure you chose the Instagram export (ZIP or folder, JSON or HTML format) — not a folder of unrelated files.');
  }

  const index = {
    profile: prof, posts: out.posts, reels: out.reels, stories: out.stories,
    saved: out.saved, likes: out.likes, comments: out.comments, followers: out.followers, following: out.following,
    threadList: threads.map(({ messages, ...meta }) => meta), me, stats,
  };
  return { index, threads, report };
}

/* ---------------- JSON handlers ---------------- */
function handleJson(kind, path, base, data, fs, used, out) {
  switch (kind) {
    case 'posts': case 'stories': case 'reels': {
      const list = Array.isArray(data) ? data : (data.ig_stories || data.ig_reels_media || []);
      out[kind].push(...entriesToItems(list, kind, fs, base, used, false));
      break;
    }
    case 'archivedPosts':
      out.posts.push(...entriesToItems(data.ig_archived_post_media, 'posts', fs, base, used, true));
      break;
    case 'profilePhotos':
      out.profilePhotos = [...(out.profilePhotos || []), ...data.ig_profile_picture.filter((x) => x && x.uri).map((x) => makeRef(fs, x.uri, base, x.creation_timestamp))];
      break;
    case 'profile': {
      const p = (data.profile_user && data.profile_user[0]) || {};
      const s = p.string_map_data || {};
      const val = (k) => fixText((s[k] && s[k].value) || '');
      if (val('Username')) out.profile.username = val('Username');
      if (val('Name')) out.profile.name = val('Name');
      if (val('Bio')) out.profile.bio = val('Bio');
      if (val('Website')) out.profile.website = val('Website');
      const pp = p.media_map_data && (p.media_map_data['Profile Photo'] || Object.values(p.media_map_data)[0]);
      if (pp && pp.uri) { const r = makeRef(fs, pp.uri, base, pp.creation_timestamp); if (r.path) out.profile.photo = r.path; }
      break;
    }
    case 'oldProfile': {
      const p = data.profile;
      if (p.username) out.profile.username = fixText(p.username);
      if (p.name) out.profile.name = fixText(p.name);
      if (p.biography) out.profile.bio = fixText(p.biography);
      if (p.profile_pic_url && !/^https?:/i.test(p.profile_pic_url)) { const r = makeRef(fs, p.profile_pic_url, base); if (r.path) out.profile.photo = r.path; }
      break;
    }
    case 'oldMedia': {
      const conv = (arr, k) => arr.filter((x) => x && x.path).map((x) => {
        const m = makeRef(fs, x.path, base, x.taken_at); if (m.path) used.add(m.path.toLowerCase());
        return { kind: k, caption: fixText(x.caption || ''), ts: m.ts, media: [m] };
      });
      out.posts.push(...conv([...(data.photos || []), ...(data.videos || [])], 'posts'));
      out.stories.push(...conv(data.stories || [], 'stories'));
      if (Array.isArray(data.profile) && data.profile[0] && data.profile[0].path) { const r = makeRef(fs, data.profile[0].path, base); if (r.path) out.profile.photo = r.path; }
      break;
    }
    case 'thread': addThread(out, path, data, fs, used); break;
    case 'oldMessages': {
      data.forEach((c, i) => {
        if (!c || !Array.isArray(c.conversation)) return;
        const participants = (c.participants || []).map(fixText);
        const t = getThread(out, `old:${path}:${i}`, '', participants, 'inbox');
        for (const m of c.conversation) {
          t.messages.push({ sender: fixText(m.sender || ''), ts: toMs(m.created_at), text: fixText(m.text || ''), media: [], share: null, reactions: [] });
        }
      });
      break;
    }
    case 'saved':
      for (const it of data.saved_saved_media || data) {
        const v = firstHref(it);
        out.saved.push({ owner: fixText(it.title || ''), url: v.href || '', ts: toMs(v.timestamp) });
      }
      break;
    case 'likes':
      for (const it of data.likes_media_likes) {
        const v = firstHref(it);
        out.likes.push({ owner: fixText(it.title || ''), url: v.href || '', ts: toMs(v.timestamp) });
      }
      break;
    case 'comments': {
      const list = Array.isArray(data) ? data : (data.comments_media_comments || data.comments_reels_comments);
      for (const it of list) {
        let text = '', owner = '', ts = null;
        for (const [k, v] of Object.entries(smd(it))) {
          if (/comment/i.test(k) && v.value) text = fixText(v.value);
          else if (/owner/i.test(k) && v.value) owner = fixText(v.value);
          if (v.timestamp && !ts) ts = toMs(v.timestamp);
        }
        if (text) out.comments.push({ text, owner, ts });
      }
      break;
    }
    case 'followers': case 'following': {
      const list = Array.isArray(data) ? data : (data.relationships_followers || data.relationships_following);
      for (const it of list) {
        const sd = (it.string_list_data && it.string_list_data[0]) || {};
        const name = fixText(sd.value || it.title || '');
        if (name) out[kind].push({ name, url: sd.href || '', ts: toMs(sd.timestamp) });
      }
      break;
    }
    case 'oldConnections':
      for (const k of ['followers', 'following']) {
        if (data[k] && typeof data[k] === 'object') for (const [name, when] of Object.entries(data[k])) out[k].push({ name: fixText(name), url: '', ts: toMs(when) });
      }
      break;
    default: break;
  }
}

/* ---------------- Threads ---------------- */
function getThread(out, key, title, participants, folder) {
  let t = out.threads.get(key);
  if (!t) { t = { key, folder, title, participants, messages: [] }; out.threads.set(key, t); }
  return t;
}

function addThread(out, path, data, fs, used) {
  const dir = dirName(path);
  const mm = /(^|\/)messages\/([^/]+)\//i.exec(path);
  const folder = mm ? mm[2] : 'inbox';
  const participants = data.participants.map((p) => fixText(p && p.name ? p.name : String(p)));
  const key = mm ? dir : (data.thread_path || path);
  const t = getThread(out, key, fixText(data.title || ''), participants, folder);
  for (const m of data.messages) {
    const media = [];
    for (const [k, forced] of [['photos'], ['videos'], ['audio_files', 'audio'], ['gifs'], ['files']]) {
      for (const it of m[k] || []) if (it && it.uri) { const r = makeRef(fs, it.uri, dir, it.creation_timestamp, forced); if (r.path) used.add(r.path.toLowerCase()); media.push(r); }
    }
    if (m.sticker && m.sticker.uri) { const r = makeRef(fs, m.sticker.uri, dir, null, 'image'); if (r.path) used.add(r.path.toLowerCase()); media.push(r); }
    t.messages.push({
      sender: fixText(m.sender_name || ''),
      ts: toMs(m.timestamp_ms || m.timestamp),
      text: typeof m.content === 'string' ? fixText(m.content) : '',
      media,
      share: m.share && (m.share.link || m.share.share_text) ? { link: m.share.link || '', text: fixText(m.share.share_text || '') } : null,
      reactions: (m.reactions || []).map((r) => ({ emoji: fixText(r.reaction || ''), actor: fixText(r.actor || '') })),
      unsent: m.is_unsent === true,
    });
  }
}

/* ---------------- HTML handlers (best effort) ---------------- */
const parseHtmlDate = (s) => { if (!s) return null; const t = Date.parse(String(s).trim().replace(/\s+/g, ' ')); return Number.isFinite(t) ? t : null; };

function htmlMedia(block, base, fs, used) {
  const media = [];
  for (const el of block.querySelectorAll('img[src], video[src], video source[src], audio[src], audio source[src], a[href]')) {
    const uri = el.getAttribute('src') || el.getAttribute('href');
    if (!uri || /^[a-z]+:/i.test(uri) || kindOfPath(uri) === 'other') continue;
    const r = makeRef(fs, uri, base, null);
    if (r.path) used.add(r.path.toLowerCase());
    if (!media.some((m) => (m.path || m.name) === (r.path || r.name))) media.push(r);
  }
  return media;
}

function handleHtmlThread(path, doc, fs, used, out) {
  const dir = dirName(path);
  const title = fixText((doc.querySelector('title') || doc.querySelector('h1') || {}).textContent || '').trim();
  const t = getThread(out, dir, title, [], 'inbox');
  const blocks = [...doc.querySelectorAll('div._a6-g')];
  for (const b of blocks) {
    const sender = ((b.querySelector('._a6-h') || {}).textContent || '').trim();
    const dateEl = b.querySelector('._a6-o');
    const body = b.querySelector('._a6-p');
    let text = '';
    if (body) { const c = body.cloneNode(true); c.querySelectorAll('img,video,audio,a,script,style').forEach((x) => x.remove()); text = c.textContent.replace(/\s+/g, ' ').trim(); }
    if (sender && !t.participants.includes(sender)) t.participants.push(sender);
    t.messages.push({ sender, ts: parseHtmlDate(dateEl && dateEl.textContent), text, media: htmlMedia(b, dir, fs, used), share: null, reactions: [] });
  }
}

function handleHtmlPosts(path, doc, fs, used, out) {
  const dir = dirName(path);
  const b = baseName(path).toLowerCase();
  const kind = /stories/.test(b) ? 'stories' : /reels/.test(b) ? 'reels' : 'posts';
  const blocks = [...doc.querySelectorAll('div._a6-g')];
  for (const blk of blocks) {
    const media = htmlMedia(blk, dir, fs, used);
    if (!media.length) continue;
    const capEl = blk.querySelector('._2let') || blk.querySelector('._3-95._2pim');
    const dateEl = blk.querySelector('._a6-o');
    out[kind].push({ kind, caption: fixText(capEl ? capEl.textContent.trim() : ''), ts: parseHtmlDate(dateEl && dateEl.textContent) || media[0].ts, media, archived: false });
  }
}

function handleHtmlPeople(path, doc, out) {
  const kind = /following/i.test(baseName(path)) ? 'following' : 'followers';
  for (const a of doc.querySelectorAll('a[href*="instagram.com"]')) {
    const name = fixText(a.textContent.trim());
    if (name) out[kind].push({ name, url: a.getAttribute('href') || '', ts: null });
  }
}
