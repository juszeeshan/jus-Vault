// drive.js — optional Google Drive import using the official Google Identity Services + Picker APIs.
// Uses the shared sign-in in google.js (scope drive.file: only files you pick in the Picker; this app only reads them).

import { UserError } from './util.js';
import { DriveReader, ZipSource, DriveFileSource, CompositeSource } from './sources.js';
import { cfg, loadScript, getToken } from './google.js';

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

async function fillSize(f) {
  if (f.size) return f;
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?fields=size&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${await getToken()}` } });
  if (!r.ok) throw new UserError('drive-error', 'Could not read file size from Google Drive.');
  return { ...f, size: Number((await r.json()).size) };
}

export async function sourceFromDriveFiles(files) {
  const parts = [];
  for (const f0 of files) {
    const f = await fillSize(f0);
    const isZip = /\.zip$/i.test(f.name) || /zip/.test(f.mimeType || '');
    parts.push(isZip ? await ZipSource.open(new DriveReader(f, getToken), f.name) : new DriveFileSource(f, getToken));
  }
  return new CompositeSource(parts);
}
