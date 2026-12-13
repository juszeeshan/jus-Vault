// parser.js — discovers and parses a Snapchat "My Data" export (JSON; media is matched from the memories/
// and chat_media/ folders). It never assumes a folder or file exists, tolerates nested root folders and
// multi-part exports, matches key names case-insensitively, and only reports data that is really present.
// It never logs archive content: the returned report holds only counts, file names and top-level JSON key names.

import { toMs, normPath, baseName, dirName, kindOfPath, tick, UserError } from './util.js';

/* ---------------- File lookup ---------------- */
class FileMap {
  constructor(entries) { this.entries = entries; }
}

/* ---------------- Helpers ---------------- */
const num = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'number' ? String(v) : '');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// Snapchat writes dates as "2023-04-01 12:34:56 UTC". Parse by hand: Date.parse() of that form differs between browsers.
export function snapDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return toMs(v);
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(UTC|GMT|Z)?$/i.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d) return Date.UTC(+d[1], +d[2] - 1, +d[3]);
  return toMs(s);
}

// Case-insensitive, punctuation-insensitive key lookup: pick(o, 'Media Type', 'media_type').
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
function pick(o, ...names) {
  if (!isObj(o)) return undefined;
  const want = names.map(normKey);
  for (const k of Object.keys(o)) if (want.includes(normKey(k))) return o[k];
  return undefined;
}
// Find the first array/object under any key that matches a pattern.
function pickRx(o, rx) {
  if (!isObj(o)) return undefined;
  for (const k of Object.keys(o)) if (rx.test(normKey(k))) return o[k];
  return undefined;
}

const normId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const MEM_RX = /^(\d{4}-\d{2}-\d{2})_(.+?)(?:-(main|overlay|thumbnail))?\.([a-z0-9]+)$/i;
const DATE_PREFIX_RX = /^(\d{4}-\d{2}-\d{2})[_-]/;

function topKeys(data) {
  if (Array.isArray(data)) return ['(list of ' + data.length + ')'];
  if (isObj(data)) return Object.keys(data).slice(0, 14).map((k) => (Array.isArray(data[k]) ? `${k} [${data[k].length}]` : isObj(data[k]) ? `${k} {…}` : k));
  return ['(' + typeof data + ')'];
}

function parseLocation(v) {
  const t = typeof v === 'string' ? v : isObj(v) ? `${pick(v, 'latitude', 'lat')}, ${pick(v, 'longitude', 'lng', 'lon')}` : '';
  const m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(t || '');
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [Math.round(lat * 1e4) / 1e4, Math.round(lng * 1e4) / 1e4];
}

const refFor = (e, ts) => ({ path: e.path, name: baseName(e.path), type: kindOfPath(e.path), ts: ts || null, missing: false });

/* ---------------- Main ---------------- */
export async function buildIndex(source, { onProgress = () => {}, hint = {}, lite = false } = {}) {
  const warnings = [];
  onProgress('Scanning files…', 0, 0);
  const raw = await source.list((n) => onProgress('Scanning files…', n, 0));
  const entries = raw.map((e) => ({ ...e, path: normPath(e.path) })).filter((e) => e.path);
  if (!entries.length) throw new UserError('empty', 'The selected source contains no files.');
  const report = { files: entries.length, parsedFiles: 0, skippedFiles: 0, duplicates: source.duplicates || 0, warnings, structure: [] };
  const readText = async (e) => (await source.getBlob(e.path)).text();

  /* ---- 1. JSON files ---- */
  // Snapchat offers two formats: JSON and HTML (the default). Both are read; JSON wins when a file exists in both.
  const wanted = { chat: /chat[_ ]?history$/i, memories: /memories[_ ]?history$/i, friends: /(^|[_ -])friends$/i, snaps: /snap[_ ]?history$/i, account: /(^|[_ -])account$/i, profile: /user[_ ]?profile$/i };
  const found = {};
  // lite mode (used automatically when a full read fails): skip every data file; photos/videos are still found by file name.
  const dataEntries = lite ? [] : entries.filter((e) => /\.(json|html?)$/i.test(e.path));
  const jsonEntries = dataEntries.filter((e) => /\.json$/i.test(e.path));
  const htmlEntries = dataEntries.filter((e) => /\.html?$/i.test(e.path));
  for (const e of dataEntries) {
    const stem = baseName(e.path).replace(/\.[a-z]+$/i, '');
    for (const [k, rx] of Object.entries(wanted)) if (rx.test(stem)) (found[k] = found[k] || []).push(e);
  }
  for (const k of Object.keys(found)) if (found[k].some((e) => /\.json$/i.test(e.path))) found[k] = found[k].filter((e) => /\.json$/i.test(e.path));
  const load = async (e) => {
    const isHtml = /\.html?$/i.test(e.path);
    const cap = isHtml ? 150e6 : 300e6;
    if (e.usize > cap) { warnings.push({ file: e.path, problem: `Skipped: ${Math.round(e.usize / 1e6)} MB is too large to read on this device.` }); report.skippedFiles++; return null; }
    try {
      const text = await readText(e);
      const d = isHtml ? htmlToData(text) : JSON.parse(text);
      report.parsedFiles++;
      report.structure.push(`${e.path.split('/').slice(-2).join('/')}: ${isHtml ? 'HTML ' + htmlShape(d) : topKeys(d).join(', ')}`);
      return d;
    } catch { warnings.push({ file: e.path, problem: `Could not be parsed as ${isHtml ? 'HTML' : 'JSON'} (file skipped).` }); report.skippedFiles++; return null; }
  };

  const profile = {};
  let memEntries = [], threadsMap = new Map(), friendGroups = [], snaps = null;

  let step = 0; const steps = Object.values(found).reduce((n, l) => n + l.length, 0);
  for (const e of found.account || []) { onProgress('Reading account…', ++step, steps); const d = await load(e); if (d) readAccount(d, profile); }
  for (const e of found.profile || []) { onProgress('Reading profile…', ++step, steps); const d = await load(e); if (d) readAccount(d, profile); }
  for (const e of found.memories || []) { onProgress('Reading memories…', ++step, steps); const d = await load(e); if (d) { try { memEntries.push(...readMemoriesJson(d)); } catch { warnings.push({ file: e.path, problem: 'Unexpected structure (file skipped).' }); } } await tick(); }
  const chatRaw = [];
  for (const e of found.chat || []) { onProgress('Reading chats…', ++step, steps); const d = await load(e); if (d) { try { readChatJson(d, threadsMap, chatRaw); } catch { warnings.push({ file: e.path, problem: 'Unexpected structure (file skipped).' }); } } await tick(); }
  for (const e of found.friends || []) { onProgress('Reading friends…', ++step, steps); const d = await load(e); if (d) { try { friendGroups = mergeGroups(friendGroups, readFriends(d)); } catch { warnings.push({ file: e.path, problem: 'Unexpected structure (file skipped).' }); } } }
  for (const e of found.snaps || []) { onProgress('Reading snap history…', ++step, steps); const d = await load(e); if (d) { try { snaps = mergeSnaps(snaps, readSnaps(d)); } catch { warnings.push({ file: e.path, problem: 'Unexpected structure (file skipped).' }); } } }

  if ((found.chat || []).length && !threadsMap.size) warnings.push({ file: 'chat_history.json', problem: 'No conversations were recognised in this file. See “Detected files” for its structure.' });
  if ((found.memories || []).length && !memEntries.length) warnings.push({ file: 'memories_history.json', problem: 'No memory entries were recognised in this file. See “Detected files” for its structure.' });

  /* ---- 2. Media files, grouped by where they live ---- */
  const media = entries.filter((e) => { const t = kindOfPath(e.path); return t === 'image' || t === 'video' || t === 'audio'; });
  const inMemDir = (p) => /(^|\/)memories(\/|$)/i.test(p);
  const inChatDir = (p) => /(^|\/)chat_media(\/|$)/i.test(p);
  const memFiles = [], chatFiles = [];
  for (const e of media) {
    const b = baseName(e.path);
    if (inMemDir(e.path)) memFiles.push(e);
    else if (inChatDir(e.path)) chatFiles.push(e);
    else if (/-(main|overlay)\.[a-z0-9]+$/i.test(b) && MEM_RX.test(b)) memFiles.push(e);
    else if (DATE_PREFIX_RX.test(b) || /^[A-Za-z0-9~_-]{12,}\.[a-z0-9]+$/.test(b)) chatFiles.push(e);
  }

  // Last resort: media exists but sits in folders with unexpected names. Show it all as memories, dated by the file's own date.
  if (!memFiles.length && !chatFiles.length && media.length) memFiles.push(...media.filter((e) => e.path && kindOfPath(e.path) !== 'audio'));

  /* ---- 3. Memories: files first, enriched from memories_history.json ---- */
  onProgress('Organising memories…', 0, 0);
  const jsonById = new Map();
  for (const m of memEntries) if (m.id) jsonById.set(m.id, m);
  // Index memory ids by their first/last 12 characters so a near-match lookup is O(1) (a linear scan per file is
  // quadratic and froze large archives).
  const jsonByHead = new Map(), jsonByTail = new Map();
  for (const x of memEntries) if (x.id && x.id.length >= 12) { jsonByHead.set(x.id.slice(0, 12), x); jsonByTail.set(x.id.slice(-12), x); }
  const fuzzyJson = (id) => {
    if (!id || id.length < 12) return null;
    for (const x of [jsonByHead.get(id.slice(0, 12)), jsonByTail.get(id.slice(-12))]) if (x && (x.id.includes(id) || id.includes(x.id))) return x;
    return null;
  };
  const groups = new Map();
  for (const e of memFiles) {
    const b = baseName(e.path);
    const m = MEM_RX.exec(b);
    if (m && /^thumbnail$/i.test(m[3] || '')) continue;
    const key = m ? `${m[1]}_${normId(m[2])}` : `x:${e.path}`;
    let g = groups.get(key); if (!g) groups.set(key, (g = { date: m ? m[1] : (DATE_PREFIX_RX.exec(b) || [])[1], mtime: e.mtime || null, id: m ? normId(m[2]) : '', main: null, overlay: null }));
    if (m && /^overlay$/i.test(m[3] || '')) g.overlay = g.overlay || e; else g.main = g.main || e;
  }
  const memories = [];
  const usedJson = new Set();
  let gi = 0;
  for (const g of groups.values()) {
    if (++gi % 3000 === 0) { onProgress('Organising memories…', gi, groups.size); await tick(); }
    const main = g.main || g.overlay;
    if (!main) continue;
    const j = (g.id && jsonById.get(g.id)) || fuzzyJson(g.id);
    if (j) usedJson.add(j);
    const day = g.date ? Date.UTC(+g.date.slice(0, 4), +g.date.slice(5, 7) - 1, +g.date.slice(8, 10)) : null;
    const ts = (j && j.ts) || day || g.mtime || null;
    const items = [refFor(main, ts)];
    if (g.main && g.overlay) { const o = refFor(g.overlay, ts); o.name = `${o.name} (overlay)`; items.push(o); }
    memories.push({
      kind: 'memory', ts, dateOnly: !(j && j.ts), media: items,
      caption: j && j.loc ? `Location in export: ${j.loc[0]}, ${j.loc[1]}` : '', loc: j ? j.loc : null,
      noMeta: !j && jsonById.size > 0,
    });
  }
  // Entries without a file. If ids never match (format differences) the count must not explode, so compare totals.
  const linkOnly = Math.max(0, memEntries.length - memories.length);
  memories.sort((a, b) => (b.ts || 0) - (a.ts || 0) || a.media[0].path.localeCompare(b.media[0].path));
  memories.forEach((m, i) => { m.id = `m${i}`; });

  /* ---- 4. Chats: match "Media IDs" to chat_media files ---- */
  onProgress('Matching chat media…', 0, 0);
  await tick();
  const byStem = new Map();
  const stemOf = (p) => { const b = baseName(p); return normId(b.slice(0, b.lastIndexOf('.') < 0 ? b.length : b.lastIndexOf('.')).replace(DATE_PREFIX_RX, '').replace(/-(main|overlay|thumbnail)$/i, '')); };
  const addStem = (k, e) => { if (!k) return; let l = byStem.get(k); if (!l) byStem.set(k, (l = [])); l.push(e); };
  for (const e of chatFiles) { addStem(stemOf(e.path), e); addStem(normId(baseName(e.path).replace(/\.[^.]+$/, '')), e); }
  const usedChat = new Set();
  const allStems = [...byStem.keys()];
  let scanBudget = 4e6;
  const findChatMedia = (id) => {
    const k = normId(id); if (k.length < 6) return [];
    let hit = byStem.get(k);
    if (!hit && k.length >= 12 && scanBudget > 0) {
      scanBudget -= allStems.length;
      const s = allStems.find((x) => x.length >= 12 && (x.includes(k) || k.includes(x)));
      if (s) hit = byStem.get(s);
    }
    return hit ? [...new Set(hit)] : [];
  };

  let me = null;
  { const c = new Map(); for (const m of chatRaw) if (m.mine && m.from) c.set(m.from, (c.get(m.from) || 0) + 1); me = [...c].sort((a, b) => b[1] - a[1])[0]?.[0] || null; }

  const threads = [];
  let missing = 0, mediaRefs = 0, msgCount = 0;
  for (const t of threadsMap.values()) {
    const msgs = [];
    for (const m of t.messages) {
      const refs = [];
      for (const id of m.mediaIds) {
        const files = findChatMedia(id);
        if (files.length) for (const f of files) { usedChat.add(f.path); refs.push(refFor(f, m.ts)); }
        else refs.push({ path: null, name: id.length > 28 ? id.slice(0, 26) + '…' : id, type: 'image', ts: m.ts, missing: true });
      }
      mediaRefs += refs.length; missing += refs.filter((r) => r.missing).length;
      const label = m.text ? '' : refs.length ? '' : labelFor(m.type);
      msgs.push({ sender: m.from || '', ts: m.ts, text: m.text, media: refs, share: null, reactions: [], label, mtype: m.type, mine: m.mine });
    }
    msgs.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const participants = [...new Set([...(t.group ? [] : [t.key]), ...msgs.map((x) => x.sender).filter(Boolean)])];
    threads.push({ key: t.key, folder: 'inbox', title: t.title || t.key, participants: participants.length ? participants : [t.key], messages: msgs, group: !!t.group });
  }

  // Chat media that no message refers to: keep it reachable in one extra conversation.
  const orphanFiles = chatFiles.filter((e) => !usedChat.has(e.path) && ['image', 'video', 'audio'].includes(kindOfPath(e.path)));
  if (orphanFiles.length) {
    const msgs = orphanFiles.map((e) => {
      const d = DATE_PREFIX_RX.exec(baseName(e.path));
      const ts = d ? Date.UTC(+d[1].slice(0, 4), +d[1].slice(5, 7) - 1, +d[1].slice(8, 10)) : null;
      return { sender: 'Unmatched chat media', ts, text: '', media: [refFor(e, ts)], share: null, reactions: [], label: '', mine: false };
    }).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    threads.push({ key: '__unmatched__', folder: 'unmatched', title: 'Unmatched chat media', participants: ['Unmatched chat media'], messages: msgs, group: false });
    mediaRefs += msgs.length;
  }
  report.orphanMedia = orphanFiles.length;

  threads.forEach((t) => { t.messages.sort((a, b) => (a.ts || 0) - (b.ts || 0)); });
  threads.sort((a, b) => (b.messages.at(-1)?.ts || 0) - (a.messages.at(-1)?.ts || 0));
  threads.forEach((t, i) => {
    t.id = `t${i}`; t.count = t.messages.length; msgCount += t.key === '__unmatched__' ? 0 : t.count;
    t.first = t.messages[0] ? t.messages[0].ts : null; t.last = t.messages.length ? t.messages.at(-1).ts : null;
    const lm = t.messages.at(-1);
    t.preview = lm ? (lm.text ? lm.text.slice(0, 120) : lm.media.length ? '[media]' : lm.label ? `[${lm.label}]` : '') : '';
  });

  /* ---- 5. Profile fallbacks ---- */
  if (!profile.username) {
    const m = /(?:mydata|snapchat)[~_-]([A-Za-z0-9._-]{3,30}?)(?:[~_-]\d+)?(?:\.zip)?$/i.exec(String(hint.name || '').replace(/\.zip$/i, ''));
    if (m && !/^\d+$/.test(m[1])) profile.username = m[1];
  }

  /* ---- 6. Stats, notes ---- */
  report.mediaRefs = mediaRefs; report.missingMedia = missing;
  if (missing) warnings.push({ file: '(chat media)', problem: `${missing} chat media file${missing === 1 ? ' is' : 's are'} referenced in chat history but not present in the selected files (Snapchat itself leaves some out).` });
  if (linkOnly) warnings.push({ file: '(memories)', problem: `${linkOnly} memor${linkOnly === 1 ? 'y is' : 'ies are'} listed in memories_history.json but the photo/video file is not in the selected files. Snapchat gives these as expiring download links, so download the memories ZIP parts and import them together.` });
  if (report.duplicates) warnings.push({ file: '(archive)', problem: `${report.duplicates} duplicate file path${report.duplicates === 1 ? '' : 's'} ignored (first copy kept).` });
  if (!threads.length && !friendGroups.length && htmlEntries.length && !Object.keys(found).length) warnings.push({ file: '(format)', problem: 'HTML pages were found but none matched the expected names (chat_history, memories_history, friends, snap_history).' });

  const photos = memories.filter((m) => m.media[0].type === 'image').length;
  const stats = {
    memories: memories.length, photos, videos: memories.length - photos, linkOnly,
    threads: threads.filter((t) => t.key !== '__unmatched__').length, messages: msgCount,
    friends: (friendGroups.find((g) => /^friends$/i.test(g.label)) || { items: [] }).items.length || friendGroups.reduce((n, g) => n + g.items.length, 0),
    snapsSent: snaps ? snaps.sent.total : 0, snapsReceived: snaps ? snaps.received.total : 0,
    files: entries.length, mediaFiles: media.length, chatMedia: chatFiles.length,
  };
  // Nothing recognised: do not fail. Keep the archive open as a plain file explorer ("Files" tab) so every file is still reachable.
  const filesOnly = !(stats.memories || stats.linkOnly || stats.threads || friendGroups.length || snaps || report.orphanMedia);
  if (filesOnly) warnings.unshift({ file: '(import)', problem: `The usual Snapchat folders/files were not recognised, so the archive is opened as a plain file explorer (Files tab). ${describe(entries)}` });

  const index = { profile, memories, friends: friendGroups, snaps, threadList: threads.map(({ messages, ...meta }) => meta), me, stats, filesOnly };
  return { index, threads: threads.map((t) => ({ id: t.id, title: t.title, participants: t.participants, messages: t.messages })), report };
}

function labelFor(type) {
  const t = String(type || '').toUpperCase();
  if (!t || t === 'TEXT') return '';
  if (t === 'MEDIA' || t === 'SNAP') return 'Snap or media message (no file in export)';
  if (t === 'NOTE') return 'Voice note (no file in export)';
  if (t === 'STICKER') return 'Sticker';
  if (t === 'SHARE') return 'Shared item';
  return t.charAt(0) + t.slice(1).toLowerCase() + ' message';
}

/* ---------------- JSON readers ---------------- */
function readAccount(d, profile) {
  // Look a few levels deep for the display name / username only. Nothing else (IP addresses, devices…) is kept.
  const walk = (o, depth) => {
    if (!isObj(o) || depth > 3) return;
    const u = pick(o, 'Username', 'User Name'); if (u && !profile.username && typeof u === 'string') profile.username = u;
    const n = pick(o, 'Name', 'Display Name'); if (n && !profile.name && typeof n === 'string') profile.name = n;
    const c = pick(o, 'Creation Date', 'Creation Time', 'Account Creation Date'); if (c && !profile.created) profile.created = snapDate(c);
    for (const v of Object.values(o)) if (isObj(v)) walk(v, depth + 1);
  };
  walk(d, 0);
}

function readMemoriesJson(d) {
  let list = pick(d, 'Saved Media', 'SavedMedia', 'Memories', 'Media');
  if (!Array.isArray(list)) list = Array.isArray(d) ? d : (Object.values(d).find(Array.isArray) || []);
  const out = [];
  for (const e of list) {
    if (!isObj(e)) continue;
    const link = str(pick(e, 'Download Link', 'Media Download Url', 'Media Download URL', 'URL'));
    const mid = /[?&]mid=([^&#]+)/i.exec(link) || /[?&]sid=([^&#]+)/i.exec(link);
    const idRaw = pick(e, 'mid', 'Media ID', 'MediaId') || (mid && decodeURIComponent(mid[1]));
    out.push({
      id: normId(idRaw), ts: snapDate(pick(e, 'Date', 'Created', 'Creation Time', 'Timestamp')),
      type: str(pick(e, 'Media Type', 'Type')).toUpperCase(), loc: parseLocation(pick(e, 'Location')),
    });
  }
  return out;
}

function readChatJson(d, threadsMap, rawOut) {
  const addMsg = (key, title, m, group) => {
    if (!isObj(m)) return;
    let t = threadsMap.get(key);
    if (!t) { t = { key, title, group: !!group, messages: [] }; threadsMap.set(key, t); }
    const micro = num(pick(m, 'Created(microseconds)', 'Created (microseconds)', 'Created Microseconds'));
    const ts = micro && micro > 0 ? Math.round(micro / 1000) : snapDate(pick(m, 'Created', 'Timestamp', 'Date'));
    const ids = pick(m, 'Media IDs', 'Media Ids', 'MediaIds', 'Media ID');
    const mediaIds = (Array.isArray(ids) ? ids.map(str) : str(ids).split(/\s*[|,]\s*/)).map((s) => s.trim()).filter(Boolean);
    const from = str(pick(m, 'From', 'Sender'));
    const mine = pick(m, 'IsSender', 'Is Sender') === true || /^true$/i.test(str(pick(m, 'IsSender', 'Is Sender')));
    const msg = { from, ts, text: str(pick(m, 'Content', 'Text', 'Message')), type: str(pick(m, 'Media Type', 'Type')).toUpperCase(), mediaIds, mine };
    t.messages.push(msg);
    rawOut.push(msg);
    if (!t.title) { const ct = pick(m, 'Conversation Title'); if (typeof ct === 'string' && ct) { t.title = ct; t.group = true; } }
  };
  if (isObj(d)) {
    // { "friend_username": [ {From, Content, ...}, ... ], ... }  (some exports wrap it: { "Chat History": { ... } })
    const wrapped = pickRx(d, /^(chathistory|messages|conversations)$/);
    const root = isObj(wrapped) ? wrapped : d;
    for (const [k0, v] of Object.entries(root)) if (Array.isArray(v)) { const k = k0.replace(/^(conversation|chat)s?( history)?( with| -|:)\s*/i, '').trim() || k0; for (const m of v) addMsg(k, '', m, false); }
  } else if (Array.isArray(d)) {
    // flat list: group by conversation title (groups) or by the other party
    for (const m of d) {
      if (!isObj(m)) continue;
      const ct = str(pick(m, 'Conversation Title'));
      const from = str(pick(m, 'From')), to = str(pick(m, 'To'));
      const mine = pick(m, 'IsSender') === true;
      addMsg(ct || (mine ? to : from) || 'Conversation', ct, m, !!ct);
    }
  }
}

function readFriends(d) {
  const groups = [];
  const entries = isObj(d) ? Object.entries(d) : [['Friends', d]];
  for (const [label, list] of entries) {
    if (!Array.isArray(list) || !list.length || !list.every(isObj)) continue;
    const items = list.map((x) => ({
      name: str(pick(x, 'Display Name', 'DisplayName')) || str(pick(x, 'Username', 'User Name')) || '(no name)',
      username: str(pick(x, 'Username', 'User Name')),
      ts: snapDate(pick(x, 'Creation Timestamp', 'Created', 'Date', 'Timestamp')),
      source: str(pick(x, 'Source')),
    }));
    groups.push({ label, items });
  }
  return groups;
}
function mergeGroups(a, b) {
  const out = [...a];
  for (const g of b) { const ex = out.find((x) => x.label === g.label); if (ex) ex.items.push(...g.items); else out.push(g); }
  return out;
}

function readSnaps(d) {
  const side = (rx) => {
    const list = Array.isArray(pickRx(d, rx)) ? pickRx(d, rx) : [];
    const byType = {}, byPerson = new Map();
    let first = null, last = null;
    for (const x of list) {
      if (!isObj(x)) continue;
      const t = str(pick(x, 'Media Type', 'Type')).toUpperCase() || 'UNKNOWN';
      byType[t] = (byType[t] || 0) + 1;
      const who = str(pick(x, 'From', 'To', 'Username'));
      if (who) byPerson.set(who, (byPerson.get(who) || 0) + 1);
      const ts = snapDate(pick(x, 'Created', 'Timestamp', 'Date'));
      if (ts) { if (!first || ts < first) first = ts; if (!last || ts > last) last = ts; }
    }
    return { total: list.length, byType, top: [...byPerson].sort((a, b) => b[1] - a[1]).slice(0, 10), first, last };
  };
  return { received: side(/^received/), sent: side(/^sent/) };
}
function mergeSnaps(a, b) {
  if (!a) return b;
  for (const k of ['received', 'sent']) {
    a[k].total += b[k].total;
    for (const [t, n] of Object.entries(b[k].byType)) a[k].byType[t] = (a[k].byType[t] || 0) + n;
  }
  return a;
}

export { FileMap, dirName };

/* ---------------- HTML export support ---------------- */
// Snapchat's HTML export is made of tables under headings. Turn it into the same shapes the JSON files have:
//   { "Heading": [ {Column: value, …}, … ] }   or, for 2-column key/value tables, { "Heading": { Key: value } }.
// DOMParser never runs scripts or loads resources, so reading these pages is safe.
const URL_RX = /https?:\/\/[^'"\s<>)]+/i;
function htmlToData(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const out = {}; let heading = '', n = 0;
  for (const el of doc.querySelectorAll('h1,h2,h3,h4,h5,table')) {
    if (el.tagName !== 'TABLE') { const t = el.textContent.trim(); if (t) heading = t; continue; }
    const rows = [...el.querySelectorAll('tr')];
    if (!rows.length) continue;
    const cells = (tr) => [...tr.children].filter((c) => /^(TD|TH)$/.test(c.tagName));
    const head = cells(rows[0]);
    const hasHead = head.length && head.every((c) => c.tagName === 'TH');
    const key = heading || `table${++n}`;
    if (hasHead) {
      const cols = head.map((c) => c.textContent.trim());
      const list = [];
      for (const tr of rows.slice(1)) {
        const cs = cells(tr); if (!cs.length) continue;
        const o = {}; cs.forEach((c, i) => { o[cols[i] || `col${i}`] = c.textContent.trim(); });
        const m = URL_RX.exec(tr.innerHTML.replace(/&amp;/g, '&')); if (m) o['Download Link'] = o['Download Link'] || m[0];
        list.push(o);
      }
      out[key] = (out[key] || []).concat(list);
    } else if (rows.every((tr) => cells(tr).length === 2)) {
      const o = {}; for (const tr of rows) { const [a, b] = cells(tr); o[a.textContent.trim()] = b.textContent.trim(); }
      out[key] = Object.assign(out[key] || {}, o);
    } else {
      // headerless table: use the first row as the header
      const cols = head.map((c) => c.textContent.trim()); const list = [];
      for (const tr of rows.slice(1)) { const cs = cells(tr); const o = {}; cs.forEach((c, i) => { o[cols[i] || `col${i}`] = c.textContent.trim(); }); const m = URL_RX.exec(tr.innerHTML.replace(/&amp;/g, '&')); if (m) o['Download Link'] = m[0]; list.push(o); }
      out[key] = (out[key] || []).concat(list);
    }
  }
  return out;
}
// Shape summary for diagnostics: counts and column names only (never cell contents or headings, which can be names).
function htmlShape(d) {
  const lists = Object.values(d).filter(Array.isArray);
  const cols = lists.length ? Object.keys(lists[0][0] || {}).slice(0, 8).join(' | ') : '';
  return `${Object.keys(d).length} tables, ${lists.reduce((n, l) => n + l.length, 0)} rows${cols ? `, columns: ${cols}` : ''}`;
}

// What the app saw, for the "no data recognised" message: counts of extensions and top-level folder names only.
function describe(entries) {
  const ext = new Map(), top = new Map();
  for (const e of entries) {
    const b = baseName(e.path); const x = (b.includes('.') ? b.split('.').pop().toLowerCase() : '(none)').slice(0, 8);
    ext.set(x, (ext.get(x) || 0) + 1);
    const parts = e.path.split('/'); const t = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join('/') : '(root)';
    top.set(t, (top.get(t) || 0) + 1);
  }
  const fmt = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k.slice(0, 40)} ×${v}`).join(', ');
  const samples = entries.slice(0, 5).map((e) => baseName(e.path).slice(0, 40)).join(', ');
  return `Found ${entries.length.toLocaleString()} files. Types: ${fmt(ext, 6)}. Folders: ${fmt(top, 6)}. Examples: ${samples}.`;
}
