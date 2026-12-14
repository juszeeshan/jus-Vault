// drive.js — optional Google Drive import using the official Google Identity Services + Picker APIs.
// Uses the shared sign-in in google.js (scope drive.file: only files you pick in the Picker; this app only reads them).

import { UserError } from './util.js';
import { DriveReader, ZipSource, DriveFileSource, CompositeSource } from './sources.js';
import { cfg, loadScript, getToken, getFolderToken } from './google.js';

export { getToken };
export const driveConfigured = () => !!(cfg().GOOGLE_CLIENT_ID && cfg().GOOGLE_API_KEY && cfg().GOOGLE_APP_ID);

export async function pickDriveFiles() {
  if (!driveConfigured()) throw new UserError('no-config', 'Google Drive is not configured.');
  await loadScript('https://accounts.google.com/gsi/client');
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise((res) => gapi.load('picker', res));
  const tok = await getToken();
  return new Promise((resolve, reject) => {
    const view = new google.picker.DocsView().setIncludeFolders(false).setSelectFolderEnabled(false);
    const picker = new google.picker.PickerBuilder()
      .addView(view)
      .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(tok)
      .setDeveloperKey(cfg().GOOGLE_API_KEY)
      .setAppId(cfg().GOOGLE_APP_ID)
      .setTitle('Select your Instagram ZIP file(s)')
      .setCallback((d) => {
        if (d.action === google.picker.Action.PICKED) {
          resolve(d.docs.map((x) => ({ id: x.id, name: x.name, size: Number(x.sizeBytes) || null, mimeType: x.mimeType })));
        } else if (d.action === google.picker.Action.CANCEL) resolve([]);
      })
      .build();
    picker.setVisible(true);
  });
}

async function fillSize(f, tokFn = getToken) {
  if (f.size) return f;
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?fields=size&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${await tokFn()}` } });
  if (!r.ok) throw new UserError('drive-error', 'Could not read file size from Google Drive.');
  return { ...f, size: Number((await r.json()).size) };
}

/* ---- linked Drive folder (one per platform, remembered on this device) ---- */
const FKEY = 'iv-drive-folders';
export const getFolders = () => { try { return JSON.parse(localStorage.getItem(FKEY)) || {}; } catch { return {}; } };
export function setFolder(p, v) {
  const all = getFolders(); if (v) all[p] = v; else delete all[p];
  try { localStorage.setItem(FKEY, JSON.stringify(all)); } catch { /* storage blocked: link lasts until reload only */ }
}
export function folderIdFrom(text) {
  const s = String(text || '').trim();
  const m = s.match(/\/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{20,})$/);
  return m ? m[1] : '';
}
export async function listFolderFiles(folderId, platform) {
  const tok = await getFolderToken();
  const out = []; let pageToken = '';
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,size,mimeType)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${tok}` } });
    if (r.status === 404) throw new UserError('drive-folder', 'That Drive folder was not found. Check the link and that it is in the Google account you signed in with.');
    if (!r.ok) throw new UserError('drive-folder', `Google Drive could not list the folder (${r.status}).`);
    const j = await r.json();
    for (const f of j.files || []) out.push({ id: f.id, name: f.name, size: Number(f.size) || null, mimeType: f.mimeType });
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  const ok = (f) => /\.zip$/i.test(f.name) || /zip/.test(f.mimeType || '') || (platform === 'wa' && /\.txt$/i.test(f.name));
  return out.filter(ok).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export async function sourceFromDriveFiles(files, folderMode = false) {
  const parts = [];
  const tokFn = folderMode ? getFolderToken : getToken;
  for (const f0 of files) {
    const f = folderMode && f0.size ? f0 : await fillSize(f0, tokFn);
    const isZip = /\.zip$/i.test(f.name) || /zip/.test(f.mimeType || '');
    parts.push(isZip ? await ZipSource.open(new DriveReader(f, tokFn), f.name) : new DriveFileSource(f, tokFn));
  }
  return new CompositeSource(parts);
}
