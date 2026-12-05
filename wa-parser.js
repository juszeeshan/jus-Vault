// wa-parser.js — WhatsApp "Export chat" files (the .txt that WhatsApp writes, alone or inside a ZIP with media).
// Handles the iOS style "[12/05/2023, 9:41:02 AM] Name: text" and the Android style "12/05/23, 9:41 AM - Name: text",
// multi-line messages, 12/24-hour clocks, day-first or month-first dates, attached files and system lines.
// One ZIP / one .txt = one chat. Only counts and file names appear in the returned report.

import { normPath, baseName, dirName, kindOfPath, tick, UserError } from './util.js';

const LTR = /[‎‏‪-‮﻿]/g;
const HEAD = /^\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:[-–—]\s+)?(.*)$/;
const SYSTEM = /^(Messages and calls are end-to-end encrypted|You (created|added|removed|left|changed|joined)|.{1,60} (created group|added|removed|left|changed (the|this|their)|joined|was added|were added|is now an admin|security code changed))/i;
const ATTACH_IOS = /<attached:\s*([^>]+)>/i;
const ATTACH_AND = /^(.+?\.[A-Za-z0-9]{2,5})\s+\(file attached\)\s*$/;
const OMITTED = /^(<media omitted>|<attached: .*omitted.*>|(image|video|audio|sticker|gif|document|contact card|voice call|video call) omitted|this message was deleted|you deleted this message|<this message was edited>)\s*$/i;

function looksLikeChat(text) {
  let hits = 0;
  const lines = text.slice(0, 6000).split(/\r?\n/);
  for (const l of lines) { if (HEAD.test(l.replace(LTR, ''))) hits++; if (hits >= 2) return true; }
  return hits >= 1 && lines.length <= 3;
}

function dateOrder(rows) {
  let dayFirst = false, monthFirst = false;
  for (const r of rows) {
    if (r.a > 31) continue;                                          // year first (yyyy-mm-dd) is unambiguous
    if (r.a > 12) dayFirst = true;
    if (r.b > 12) monthFirst = true;
  }
  if (dayFirst && !monthFirst) return 'dmy';
  if (monthFirst && !dayFirst) return 'mdy';
  return null;
}

function toTs(r, order) {
  let y, mo, d;
  if (r.a > 31) { y = r.a; mo = r.b; d = r.c; }                    // yyyy-mm-dd
  else { y = r.c; if (order === 'mdy') { mo = r.a; d = r.b; } else { d = r.a; mo = r.b; } }
  if (y < 100) y += 2000;
  let h = r.h;
  if (r.ap) { const pm = /p/i.test(r.ap); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  const t = new Date(y, mo - 1, d, h, r.mi, r.s || 0).getTime();
  return Number.isFinite(t) ? t : null;
}

export async function buildIndex(source, { onProgress = () => {}, hint = {} } = {}) {
  const warnings = [];
  onProgress('Scanning files…', 0, 0);
  const raw = await source.list((n) => onProgress('Scanning files…', n, 0));
  const entries = raw.map((e) => ({ ...e, path: normPath(e.path) })).filter((e) => e.path);
  if (!entries.length) throw new UserError('empty', 'The selected source contains no files.');
  const report = { files: entries.length, parsedFiles: 0, skippedFiles: 0, duplicates: source.duplicates || 0, warnings, structure: [] };

  const byDirBase = new Map();                // "dir|basename" lower -> entry
  for (const e of entries) byDirBase.set(`${dirName(e.path).toLowerCase()}|${baseName(e.path).toLowerCase()}`, e);

  const txts = entries.filter((e) => /\.txt$/i.test(e.path) && !/(^|\/)(readme|license)/i.test(e.path));
  const chats = [];
  const used = new Set();
  let i = 0, ambiguous = 0;
  const locDefault = /^en-US/i.test(navigator.language || '') ? 'mdy' : 'dmy';

  for (const e of txts) {
    onProgress('Reading chats…', ++i, txts.length);
    let text;
    try { text = (await (await source.getBlob(e.path)).text()).replace(LTR, ''); } catch { report.skippedFiles++; continue; }
    if (!looksLikeChat(text)) { report.skippedFiles++; continue; }
    report.parsedFiles++;
    const rows = [];
    let cur = null;
    for (const line of text.split(/\r?\n/)) {
      const m = HEAD.exec(line);
      if (m) {
        cur = { a: +m[1], b: +m[2], c: +m[3], h: +m[4], mi: +m[5], s: m[6] ? +m[6] : 0, ap: m[7] || '', rest: m[8] || '' };
        rows.push(cur);
      } else if (cur) cur.rest += '\n' + line;
    }
    if (!rows.length) { report.skippedFiles++; continue; }
    let order = dateOrder(rows);
    if (!order) { order = locDefault; ambiguous++; }
    const dir = dirName(e.path);
    const msgs = [];
    for (const r of rows) {
      const body = r.rest.trim();
      let sender = '', textOut = body, system = false;
      const k = body.indexOf(': ');
      if (k > 0 && k <= 80 && !SYSTEM.test(body.split('\n')[0]) && !body.slice(0, k).includes('\n')) { sender = body.slice(0, k); textOut = body.slice(k + 2).trim(); }
      else system = true;
      const refs = [];
      let label = '';
      const lines = textOut.split('\n'); const keep = [];
      for (const ln of lines) {
        const t = ln.trim();
        const a1 = ATTACH_IOS.exec(t), a2 = ATTACH_AND.exec(t);
        const nameRaw = a1 ? a1[1].trim() : a2 ? a2[1].trim() : '';
        if (nameRaw && !/omitted/i.test(nameRaw)) {
          const hit = byDirBase.get(`${dir.toLowerCase()}|${nameRaw.toLowerCase()}`);
          if (hit) { used.add(hit.path); refs.push({ path: hit.path, name: baseName(hit.path), type: kindOfPath(hit.path), ts: null, missing: false }); }
          else refs.push({ path: null, name: nameRaw, type: kindOfPath(nameRaw) === 'other' ? 'image' : kindOfPath(nameRaw), ts: null, missing: true });
        } else if (OMITTED.test(t)) label = t.replace(/[<>]/g, '');
        else keep.push(ln);
      }
      const ts = toTs(r, order);
      for (const x of refs) x.ts = ts;
      msgs.push({ sender, ts, text: keep.join('\n').trim(), media: refs, share: null, reactions: [], label, system });
    }
    const title = titleFor(e.path, hint);
    chats.push({ path: e.path, title, msgs, order });
  }
  if (!chats.length) throw new UserError('no-data', 'No WhatsApp chat was recognised. In WhatsApp open a chat → ⋮ → More → Export chat → Include media, then choose that ZIP (or the .txt file) here.');
  if (ambiguous) warnings.push({ file: '(dates)', problem: `${ambiguous} chat${ambiguous === 1 ? ' has' : 's have'} dates that could be day/month or month/day; day/month order was assumed based on this device's language.` });

  /* ---- threads ---- */
  await tick();
  const threads = [];
  let missing = 0, mediaRefs = 0, msgCount = 0, mediaFiles = 0;
  const gallery = [];
  chats.sort((a, b) => (b.msgs.at(-1)?.ts || 0) - (a.msgs.at(-1)?.ts || 0));
  const titles = new Set();
  chats.forEach((c, idx) => {
    let title = c.title; while (titles.has(title)) title += ` (${idx + 1})`; titles.add(title);
    const real = c.msgs.filter((m) => !m.system);
    const people = [...new Set(real.map((m) => m.sender).filter(Boolean))];
    const t = { id: `t${idx}`, title, participants: people.length ? people : [title], messages: c.msgs.map((m) => ({ ...m })), folder: 'inbox', group: people.length > 2 };
    t.count = t.messages.length; t.first = t.messages[0]?.ts || null; t.last = t.messages.at(-1)?.ts || null;
    const lm = [...t.messages].reverse().find((m) => !m.system) || t.messages.at(-1);
    t.preview = lm ? (lm.text ? lm.text.slice(0, 120) : lm.media.length ? '[media]' : lm.label ? `[${lm.label}]` : '') : '';
    msgCount += real.length;
    for (const m of t.messages) for (const r of m.media) {
      mediaRefs++; if (r.missing) missing++;
      else { mediaFiles++; if (r.type === 'image' || r.type === 'video') gallery.push({ kind: 'wa', ts: m.ts, caption: `${title} · ${m.sender || ''}`.trim(), chat: t.id, chatTitle: title, media: [r] }); }
    }
    threads.push(t);
  });
  gallery.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  gallery.forEach((g, n) => { g.id = `g${n}`; });

  // Me: the name present in most chats; for a single 1:1 chat "WhatsApp Chat with X" the other person is me.
  let me = null;
  if (threads.length > 1) {
    const inThreads = new Map();
    for (const t of threads) for (const s of new Set(t.messages.map((m) => m.sender).filter(Boolean))) inThreads.set(s, (inThreads.get(s) || 0) + 1);
    const best = [...inThreads].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= Math.ceil(threads.length * 0.6)) me = best[0];
  } else if (threads.length === 1 && threads[0].participants.length === 2) {
    me = threads[0].participants.find((p) => p !== threads[0].title) || null;
  }

  report.mediaRefs = mediaRefs; report.missingMedia = missing; report.orphanMedia = 0;
  if (missing) warnings.push({ file: '(media)', problem: `${missing} attached file${missing === 1 ? ' is' : 's are'} named in chats but not present (exported “without media”, or not selected).` });
  if (report.duplicates) warnings.push({ file: '(archive)', problem: `${report.duplicates} duplicate file path${report.duplicates === 1 ? '' : 's'} ignored.` });
  report.structure = chats.slice(0, 40).map((c) => `${c.path.split('/').slice(-2).join('/')}: ${c.msgs.length} lines, dates read as ${c.order === 'mdy' ? 'month/day' : 'day/month'}`);

  const firsts = threads.map((t) => t.first).filter(Boolean), lasts = threads.map((t) => t.last).filter(Boolean);
  const stats = {
    threads: threads.length, messages: msgCount, media: gallery.length, attachments: mediaFiles, missing,
    people: new Set(threads.flatMap((t) => t.participants)).size, first: firsts.length ? Math.min(...firsts) : null, last: lasts.length ? Math.max(...lasts) : null,
    files: entries.length, mediaFiles: entries.filter((e) => ['image', 'video', 'audio'].includes(kindOfPath(e.path))).length,
  };
  const top = threads.slice().sort((a, b) => b.count - a.count).slice(0, 8).map((t) => ({ title: t.title, count: t.count }));
  const index = { profile: {}, gallery, threadList: threads.map(({ messages, ...meta }) => meta), me, stats, top };
  return { index, threads: threads.map((t) => ({ id: t.id, title: t.title, participants: t.participants, messages: t.messages })), report };
}

function titleFor(path, hint) {
  const base = baseName(path).replace(/\.txt$/i, '');
  let m = /^WhatsApp Chat (?:with|-)\s+(.+)$/i.exec(base);
  if (m) return m[1].trim();
  if (/^_?chat$/i.test(base)) {
    const parts = path.split('/'); const folder = parts.length > 1 ? parts[parts.length - 2] : '';
    m = /^WhatsApp Chat (?:with|-)\s+(.+)$/i.exec(folder);
    if (m) return m[1].trim();
    if (folder && !/^(chat|_chat)$/i.test(folder)) return folder.replace(/^WhatsApp Chat\s*[-–]?\s*/i, '').trim() || 'WhatsApp chat';
    return hint.name ? String(hint.name).replace(/\.zip$/i, '').replace(/^WhatsApp Chat\s*[-–]?\s*(with)?\s*/i, '') || 'WhatsApp chat' : 'WhatsApp chat';
  }
  return base || 'WhatsApp chat';
}
