// tracker.js — optional Google Sheet tracker. Uses the Sheets API with the drive.file scope, so the app can
// only touch the spreadsheet IT created. Values are written as RAW text (never interpreted as formulas).
//
// One spreadsheet, two tabs per platform: Instagram "Import log"+"Items", Snapchat "Snapchat log"+"Snapchat items", WhatsApp "WhatsApp log"+"WhatsApp media"
// What can be sent (only if you turn each option on):
//   Import log : date, source name, COUNTS (items, chats, messages, people…), missing-media count
//   Items      : type, date, file name, media count, review marks, and — Instagram only, with "Include captions" — caption text
// Never sent: message/chat text, photos, videos, people names, comments, likes, locations.

import { UserError, fmtDateTime } from './util.js';
import { getToken, getPrefs, setPrefs } from './google.js';
import { states } from './state.js';
import { markString } from './marks.js';

const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const CHUNK = 2000;

const TABS = {
  ig: {
    log: 'Import log', items: 'Items',
    logHeader: ['Imported at', 'Source', 'Posts', 'Reels', 'Stories', 'Chats', 'Messages', 'Saved', 'Followers', 'Following', 'Missing media', 'Orphan media'],
    itemHeader: ['Type', 'Date', 'Caption', 'Media count', 'First file', 'Archived', 'Reviewed', 'Starred', 'Flagged'],
  },
  wa: {
    log: 'WhatsApp log', items: 'WhatsApp media',
    logHeader: ['Imported at', 'Source', 'Chats', 'Messages', 'Photos/videos', 'People', 'Missing media'],
    itemHeader: ['Type', 'Date', 'Media count', 'First file', 'Reviewed', 'Starred', 'Flagged'],
  },
  sc: {
    log: 'Snapchat log', items: 'Snapchat items',
    logHeader: ['Imported at', 'Source', 'Memories', 'Photos', 'Videos', 'Chats', 'Messages', 'Friends', 'Snaps sent', 'Snaps received', 'Missing media', 'Unmatched media'],
    itemHeader: ['Type', 'Date', 'Media count', 'First file', 'Reviewed', 'Starred', 'Flagged'],
  },
};

async function gfetch(url, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}), Authorization: `Bearer ${await getToken(attempt > 0, attempt > 0 ? '' : undefined)}` } });
    if (res.status === 401 && attempt === 0) continue;
    if (res.ok) return res.json();
    if (res.status === 429) throw new UserError('rate', 'Google Sheets is rate-limiting requests. Wait a minute and press Sync again.');
    if (res.status === 403) throw new UserError('sheets-403', 'Google refused access. Enable the “Google Sheets API” in your Cloud project and make sure you approved Drive access when signing in.');
    if (res.status === 404) throw new UserError('sheets-404', 'The tracker sheet was not found (it may have been deleted).');
    throw new UserError('sheets-' + res.status, `Google Sheets returned an error (${res.status}).`);
  }
  throw new UserError('auth', 'Google sign-in expired. Sign in again.');
}

const q = (name) => encodeURIComponent(`'${name}'`);

async function createSheet() {
  const t = TABS.ig;
  const j = await gfetch(API, { method: 'POST', body: JSON.stringify({ properties: { title: 'Social Vault Tracker' }, sheets: [{ properties: { title: t.log } }, { properties: { title: t.items } }] }) });
  await gfetch(`${API}/${j.spreadsheetId}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [
    { range: `'${t.log}'!A1`, values: [t.logHeader] }, { range: `'${t.items}'!A1`, values: [t.itemHeader] }] }) });
  setPrefs({ sheetId: j.spreadsheetId, sheetUrl: j.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${j.spreadsheetId}` });
  return j.spreadsheetId;
}

export async function ensureSheet() {
  const p = getPrefs();
  if (p.sheetId) {
    try { await gfetch(`${API}/${p.sheetId}?fields=spreadsheetId`); return p.sheetId; }
    catch (e) { if (!(e instanceof UserError) || !/^sheets-(403|404)$/.test(e.code)) throw e; }
  }
  return createSheet();
}

// Make sure a platform's two tabs exist (older sheets only have the Instagram ones).
const tabsChecked = new Set();
async function ensureTabs(id, plat) {
  const key = `${id}|${plat}`;
  if (tabsChecked.has(key)) return;
  const t = TABS[plat];
  const meta = await gfetch(`${API}/${id}?fields=sheets.properties.title`);
  const have = new Set((meta.sheets || []).map((s) => s.properties.title));
  const add = [t.log, t.items].filter((n) => !have.has(n));
  if (add.length) {
    await gfetch(`${API}/${id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: add.map((title) => ({ addSheet: { properties: { title } } })) }) });
    await gfetch(`${API}/${id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [
      ...(add.includes(t.log) ? [{ range: `'${t.log}'!A1`, values: [t.logHeader] }] : []),
      ...(add.includes(t.items) ? [{ range: `'${t.items}'!A1`, values: [t.itemHeader] }] : [])] }) });
  }
  tabsChecked.add(key);
}

export function importRow(plat, index, meta) {
  const s = index.stats, rep = meta.report || {};
  const src = meta.sourceInfo.label || meta.sourceInfo.type;
  if (plat === 'wa') return [fmtDateTime(meta.importedAt), src, s.threads, s.messages, s.media, s.people, rep.missing || 0];
  if (plat === 'sc') return [fmtDateTime(meta.importedAt), src, s.memories, s.photos, s.videos, s.threads, s.messages, s.friends, s.snapsSent, s.snapsReceived, rep.missing || 0, rep.orphanMedia || 0];
  return [fmtDateTime(meta.importedAt), src, s.posts, s.reels, s.stories, s.threads, s.messages, s.saved, s.followers, s.following, rep.missing || 0, rep.orphanMedia || 0];
}

// Pending import-log rows are stored as { p, row }. (Rows queued by older versions are plain arrays = Instagram.)
export function queueImportRow(plat, index, meta) {
  const p = getPrefs();
  if (!p.logImports) return;
  setPrefs({ pending: [...p.pending, { p: plat, row: importRow(plat, index, meta) }].slice(-50) });
}

async function flushImportLog(id) {
  const p = getPrefs();
  if (!p.pending.length) return 0;
  const by = {};
  for (const x of p.pending) { const plat = Array.isArray(x) ? 'ig' : x.p; (by[plat] = by[plat] || []).push(Array.isArray(x) ? x : x.row); }
  for (const [plat, rows] of Object.entries(by)) {
    await ensureTabs(id, plat);
    await gfetch(`${API}/${id}/values/${q(TABS[plat].log)}!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: rows }) });
  }
  const n = p.pending.length;
  setPrefs({ pending: [] });
  return n;
}

function itemRows(plat, includeCaptions) {
  const ix = states[plat].index, rows = [];
  if (!ix) return rows;
  const mk = (it) => { const m = it.media[0] || {}; return { m, marks: markString(m.path || m.name || '', plat) }; };
  const yn = (marks, f) => (marks.includes(f) ? 'Y' : '');
  if (plat === 'wa') {
    for (const it of ix.gallery) {
      const { m, marks } = mk(it);
      rows.push([m.type === 'video' ? 'Video' : 'Photo', it.ts ? new Date(it.ts).toISOString().slice(0, 10) : '', 1, m.name || '', yn(marks, 'r'), yn(marks, 's'), yn(marks, 'f')]);
    }
    return rows;
  }
  if (plat === 'sc') {
    for (const it of ix.memories) {
      const { m, marks } = mk(it);
      rows.push([m.type === 'video' ? 'Video memory' : 'Photo memory', it.ts ? new Date(it.ts).toISOString().slice(0, 10) : '', it.media.length, m.name || '', yn(marks, 'r'), yn(marks, 's'), yn(marks, 'f')]);
    }
    return rows;
  }
  const add = (list, type) => {
    for (const it of list) {
      const { m, marks } = mk(it);
      rows.push([type, it.ts ? new Date(it.ts).toISOString().slice(0, 10) : '', includeCaptions ? (it.caption || '').slice(0, 1000) : '', it.media.length, m.name || '', it.archived ? 'Y' : '', yn(marks, 'r'), yn(marks, 's'), yn(marks, 'f')]);
    }
  };
  add(ix.posts, 'Post'); add(ix.reels, 'Reel'); add(ix.stories, 'Story');
  return rows;
}

async function writeItems(id, plat, includeCaptions) {
  await ensureTabs(id, plat);
  const t = TABS[plat], rows = itemRows(plat, includeCaptions);
  await gfetch(`${API}/${id}/values/${q(t.items)}!A2:Z:clear`, { method: 'POST', body: '{}' });
  for (let i = 0; i < rows.length; i += CHUNK) {
    await gfetch(`${API}/${id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [{ range: `'${t.items}'!A${i + 2}`, values: rows.slice(i, i + CHUNK) }] }) });
  }
  return rows.length;
}

// Push whatever the user enabled, for every platform that has an archive. Returns a short summary string.
export async function syncNow() {
  const p = getPrefs();
  if (!p.logImports && !p.syncItems) throw new UserError('nothing', 'Turn on at least one tracking option first.');
  const id = await ensureSheet();
  const parts = [];
  if (p.logImports) { const n = await flushImportLog(id); if (n) parts.push(`${n} import log row${n === 1 ? '' : 's'}`); }
  if (p.syncItems) {
    for (const plat of Object.keys(TABS)) if (states[plat].index) parts.push(`${await writeItems(id, plat, p.captions)} ${{ sc: 'Snapchat', wa: 'WhatsApp', ig: 'Instagram' }[plat]} items`);
  }
  setPrefs({ lastSync: Date.now(), dirty: false, lastError: '' });
  return parts.length ? `Synced ${parts.join(' and ')}.` : 'Sheet is up to date.';
}

