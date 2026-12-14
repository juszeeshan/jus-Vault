// app.js — bootstrap, router, import orchestration, reconnect flows, dialogs.
import { h, icon, clear, ViewCtx, UserError, fmtDateTime, fmtBytes } from './util.js';
import { app, states, PLATFORM_IDS } from './state.js';
import * as db from './db.js';
import { ZipSource, FolderSource, FileListSource, CompositeSource } from './sources.js';
import { applyMarks } from './views.js';
import { PLATFORMS } from './platforms.js';
import { hubView, settingsView } from './hub-views.js';
import { signIn, signOut, getPrefs, setPrefs, hasToken, clientConfigured, allowedEmails } from './google.js';
import { syncNow, queueImportRow } from './tracker.js';
import { loadMarks, resetMarks } from './marks.js';

// Optional admin usage tracking (js/track.js). Loaded lazily so a missing/offline file never breaks the app.
let track = null, currentScreen = '';
import { driveConfigured, pickDriveFiles, sourceFromDriveFiles, getToken, getFolders, setFolder, folderIdFrom, listFolderFiles } from './drive.js';
import { getFolderToken } from './google.js';

const $ = (s) => document.querySelector(s);
const view = $('#view');

/* ---------------- navigation chrome ---------------- */
const GLOBAL_PAGES = ['hub', 'settings'];
function navItems(scope) {
  if (scope && PLATFORMS[scope]) return PLATFORMS[scope].nav.map(([key, label, ic]) => ({ href: `#/${scope}/${key}`, label, ic, id: `${scope}/${key}` }));
  return [{ href: '#/hub', label: 'Hub', ic: 'grid', id: 'hub' },
    ...Object.values(PLATFORMS).map((p) => ({ href: `#/${p.id}/${p.startRoute}`, label: p.name, ic: 'layers', id: p.id })),
    { href: '#/settings', label: 'Settings', ic: 'settings', id: 'settings' }];
}
let navScope;
function buildNav(scope, activeId) {
  if (navScope !== scope) {
    navScope = scope;
    for (const host of [$('#nav-links'), $('#bottom-nav')]) {
      clear(host);
      for (const it of navItems(scope)) host.append(h('a', { class: 'nav-item', href: it.href, 'data-nav': it.id, 'aria-label': it.label, title: it.label }, icon(it.ic), h('span', null, it.label)));
    }
    if (scope) { // desktop side bar: way back to the hub and Settings
      const side = $('#nav-links');
      side.append(h('div', { class: 'nav-sep' }), h('a', { class: 'nav-item', href: '#/hub', 'data-nav': 'hub', title: 'Hub' }, icon('grid'), h('span', null, 'Hub')), h('a', { class: 'nav-item', href: '#/settings', 'data-nav': 'settings', title: 'Settings' }, icon('settings'), h('span', null, 'Settings')));
    }
  }
  for (const a of document.querySelectorAll('.nav-item')) { if (a.dataset.nav === activeId) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
function updateStatus() {
  const pill = $('#status-pill'), plat = $('#platform-pill');
  const P = PLATFORMS[app.p];
  const onPlatform = !!navScope;
  plat.hidden = !onPlatform; pill.hidden = !onPlatform;
  if (!onPlatform) return;
  plat.textContent = P.name; plat.style.borderColor = P.accent;
  pill.href = `#/${app.p}/import`;
  pill.className = 'pill';
  if (!app.hasArchive) { pill.textContent = 'No archive'; pill.title = 'No archive imported'; }
  else if (app.connected) { pill.textContent = 'Archive connected'; pill.classList.add('ok'); pill.title = 'Original files are connected'; }
  else { pill.textContent = 'Reconnect archive'; pill.classList.add('warn'); pill.title = 'Index loaded; original files need to be reconnected'; }
}
const anyArchive = () => PLATFORM_IDS.some((p) => states[p].index);
function setPlatform(p) { app.p = p; db.use(p); CompositeSource.namespace = !!PLATFORMS[p].namespaceParts; }

/* ---------------- tiny UI helpers ---------------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

function dialog({ title, body, actions }) {
  const dlg = $('#dialog');
  $('#dlg-title').textContent = title;
  const b = $('#dlg-body'); clear(b); b.append(...(Array.isArray(body) ? body : [body]).map((x) => (x instanceof Node ? x : h('p', null, x))));
  const a = $('#dlg-actions'); clear(a);
  return new Promise((resolve) => {
    for (const act of actions) a.append(h('button', { type: 'button', class: `btn ${act.primary ? 'primary' : ''} ${act.danger ? 'danger' : ''}`, onclick: () => dlg.close(act.value) }, act.label));
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true });
    dlg.showModal();
  });
}

function showProgress(title) {
  const dlg = $('#progress');
  $('#prog-title').textContent = title;
  const bar = $('#prog-bar'), stage = $('#prog-stage');
  const block = (e) => e.preventDefault();
  dlg.addEventListener('cancel', block);
  dlg.showModal();
  let last = 0;
  return {
    update(text, done, total) {
      const now = performance.now(); if (now - last < 60 && done !== total) return; last = now;
      stage.textContent = total ? `${text} ${done.toLocaleString()} / ${total.toLocaleString()}` : (done ? `${text} ${done.toLocaleString()} files` : text);
      if (total) { bar.max = total; bar.value = done; } else bar.removeAttribute('value');
    },
    close() { dlg.removeEventListener('cancel', block); if (dlg.open) dlg.close(); },
  };
}

const errorText = (e) => {
  if (e instanceof UserError) return e.userMessage;
  if (e && e.name === 'QuotaExceededError') return 'This browser ran out of storage space for the index. Free up space or clear site data and try again.';
  if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return 'The browser did not allow access to those files. Please try again and approve the permission prompt.';
  return 'Something went wrong while reading the archive. Nothing was uploaded anywhere. Try a smaller test ZIP to check that the file is a complete export from this service.';
};
async function showError(e, title = 'Import failed') {
  console.error('Social Vault error:', e && e.name);
  const detail = e && !(e instanceof UserError) && (e.name || e.message) ? `Technical detail: ${String(e.name || 'Error')}${e.message ? ': ' + String(e.message).slice(0, 160) : ''}` : '';
  await dialog({ title, body: [errorText(e), ...(detail ? [detail] : [])], actions: [{ label: 'OK', value: 'ok', primary: true }] });
}

/* ---------------- file pickers ---------------- */
function pickWithInput(attrs) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', hidden: true, ...attrs });
    if (attrs.webkitdirectory) input.webkitdirectory = true;
    document.body.append(input);
    const done = () => { const f = [...input.files]; input.remove(); resolve(f); };
    input.addEventListener('change', done);
    input.addEventListener('cancel', done);
    input.click();
  });
}

async function pickZips() {
  if (window.showOpenFilePicker) {
    try {
      // No type filter on purpose: Snapchat's ZIP can carry an unusual file type/MIME or no .zip extension, and pickers grey such files out.
      const handles = await window.showOpenFilePicker({ multiple: true });
      return { files: await Promise.all(handles.map((x) => x.getFile())), handles };
    } catch (e) { if (e && e.name === 'AbortError') return null; /* otherwise fall back to <input> */ }
  }
  const files = await pickWithInput({ multiple: true }); // no `accept`: see note above
  return files.length ? { files, handles: null } : null;
}

/* ---------------- import orchestration ---------------- */
async function runImport(info, makeParts, handlesRecord) {
  const p = app.p, P = PLATFORMS[p];
  const prog = showProgress('Importing archive');
  try {
    prog.update('Opening archive…', 0, 0);
    const parts = await makeParts();
    const source = new CompositeSource(parts);
    let built;
    try { built = await P.build(source, { onProgress: prog.update, hint: { name: info.label } }); }
    catch (e) {
      if (e instanceof UserError || !P.supportsLite) throw e;
      console.error('Full import failed, retrying in simple mode:', e && e.name);
      prog.update('Full read failed; retrying in simple mode…', 0, 0);
      built = await P.build(source, { onProgress: prog.update, hint: { name: info.label }, lite: true });
      built.report.warnings.unshift({ file: '(import)', problem: `Imported in simple mode (chat, friend and memory-detail files skipped) because the full read failed: ${e && e.name}${e && e.message ? ': ' + String(e.message).slice(0, 120) : ''}` });
    }
    const { index, threads, report } = built;

    prog.update('Saving index on this device…', 0, 0);
    let saved = true;
    try {
      await db.clearPlatform(p);
      for (let i = 0; i < threads.length; i += 20) {
        await db.putThreads(threads.slice(i, i + 20).map((t) => ({ id: t.id, title: t.title, participants: t.participants, messages: t.messages })), p);
      }
    } catch (e) { saved = false; console.error('Saving failed:', e && e.name); report.warnings.unshift({ file: '(storage)', problem: 'Could not save the index on this device (storage may be full). It works until you close the app; chat text may not open.' }); }
    const meta = {
      archiveId: crypto.randomUUID(), importedAt: Date.now(), sourceInfo: info,
      report: { warnings: report.warnings.slice(0, 200), orphanMedia: report.orphanMedia || 0, missing: report.missingMedia || 0, structure: (report.structure || []).slice(0, 40) },
    };
    if (saved) {
      try {
        await db.kvSet('index', index, p);
        await db.kvSet('meta', meta, p);
        if (handlesRecord) await db.kvSet('handles', handlesRecord, p); else await db.kvDel('handles', p);
      } catch (e) { meta.report.warnings.unshift({ file: '(storage)', problem: 'Could not save the index on this device. It works until you close the app.' }); }
    }
    try { await navigator.storage?.persist?.(); } catch { /* optional */ }

    resetMarks(p);
    states[p].meta = meta; states[p].index = index; states[p].source = source; app.emit();
    prog.close();
    afterImportTracking(p, index, meta);
    toast(P.importedToast(index));
    const after = typeof P.afterImport === 'function' ? P.afterImport(index) : P.afterImport;
    location.hash = `#/${p}/${after}`;
    if (location.hash === `#/${p}/${after}`) route();
  } catch (e) {
    prog.close();
    await showError(e);
  }
}

const actions = {
  async zip() {
    // ZIP basket: pick one or many ZIPs, keep adding more, then open them all together as ONE archive.
    const files = [], handles = []; let allHandles = true;
    const add = (picked) => {
      picked.files.forEach((f, i) => {
        if (files.some((x) => x.name === f.name && x.size === f.size)) return;      // same file picked twice
        files.push(f); if (picked.handles) handles.push(picked.handles[i]); else allHandles = false;
      });
    };
    const first = await pickZips();
    if (!first) return;
    add(first);
    for (;;) {
      const total = files.reduce((n, f) => n + f.size, 0);
      const r = await dialog({
        title: `${files.length} ZIP file${files.length === 1 ? '' : 's'} selected (${fmtBytes(total)})`,
        body: [h('ul', { class: 'plain' }, files.map((f) => h('li', null, `${f.name} · ${fmtBytes(f.size)}`))),
          'Exports are often split into several ZIPs. Add every part; they are opened together and shown as one archive, merged by date.'],
        actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Add more ZIPs', value: 'add' }, { label: files.length === 1 ? 'Open it' : `Open all ${files.length} as one`, value: 'go', primary: true }],
      });
      if (r === 'add') { const more = await pickZips(); if (more) add(more); continue; }
      if (r === 'go') break;
      return;
    }
    const label = files.length === 1 ? files[0].name : `${files.length} ZIP files`;
    await runImport(
      { type: allHandles ? 'handles' : 'zip-files', mode: 'zip', label, parts: files.map((f) => ({ name: f.name, size: f.size })) },
      async () => Promise.all(files.map((f) => ZipSource.fromFile(f))),
      allHandles ? { kind: 'zip', list: handles } : null,
    );
  },

  async folder() {
    if (window.showDirectoryPicker) {
      try {
        const dir = await window.showDirectoryPicker({ mode: 'read', id: 'hub-' + app.p });
        return runImport({ type: 'handles', mode: 'folder', label: dir.name }, async () => [new FolderSource(dir)], { kind: 'folder', list: [dir] });
      } catch (e) { if (e && e.name === 'AbortError') return; /* fall back */ }
    }
    const files = await pickWithInput({ webkitdirectory: true, multiple: true });
    if (!files.length) return;
    const isFolder = files.every((f) => f.webkitRelativePath && f.webkitRelativePath.includes('/'));
    if (!isFolder) {
      const r = await dialog({
        title: 'That was not a folder',
        body: [`Your browser returned ${files.length} individual file${files.length === 1 ? '' : 's'} instead of a folder, so the folder structure (and which message belongs to which chat) is unknown.`,
          'Use the ZIP option for a complete import, or continue with a partial import matched by file name only.'],
        actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Partial import', value: 'ok', primary: true }],
      });
      if (r === 'ok') await importLoose(files);
      return;
    }
    const src = new FileListSource(files, 'folder');
    await runImport({ type: 'folder-input', mode: 'folder', label: src.label }, async () => [src], null);
  },

  async files() {
    const files = await pickWithInput({ multiple: true });
    if (files.length) await importLoose(files);
  },

  async drive() {
    if (!driveConfigured()) {
      await dialog({ title: 'Google Drive is not set up', body: ['Drive import needs your own free Google Cloud project (client ID, API key and project number in config.js). Setup steps are in README.md under “Optional: Google Drive”.', 'The rest of Social Vault works without it — you can also download the ZIP from Drive to your phone and use “Choose ZIP file(s)”.'], actions: [{ label: 'OK', value: 'ok', primary: true }] });
      return;
    }
    let picked;
    try { picked = await pickDriveFiles(); } catch (e) { return showError(e, 'Google Drive'); }
    if (!picked.length) return;
    await runImport({ type: 'drive', mode: 'drive', label: picked.length === 1 ? picked[0].name : `${picked.length} Drive files`, driveFiles: picked },
      async () => (await sourceFromDriveFiles(picked)).parts, null);
  },

  // Link a Drive folder to this platform, then load every ZIP in it (no file picker).
  async driveFolder() {
    if (!clientConfigured()) return actions.drive();
    let f = getFolders()[app.p];
    if (!f) {
      const input = h('input', { type: 'text', class: 'search-input', placeholder: 'https://drive.google.com/drive/folders/…', 'aria-label': 'Drive folder link', autocomplete: 'off', spellcheck: 'false' });
      const r = await dialog({ title: 'Link a Google Drive folder', body: ['In Google Drive, open the folder that holds your ZIPs, tap ⋮ → Share → Copy link, and paste it here. Only this platform uses it, and it is remembered on this device.', input], actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Link folder', value: 'ok', primary: true }] });
      if (r !== 'ok') return;
      const id = folderIdFrom(input.value);
      if (!id) { toast('That does not look like a Google Drive folder link.'); return; }
      f = { id };
    }
    let files;
    try { files = await listFolderFiles(f.id, app.p); } catch (e) { return showError(e, 'Google Drive folder'); }
    if (!files.length) { await dialog({ title: 'No ZIP files found', body: ['That folder has no .zip files directly inside it (subfolders are not searched).'], actions: [{ label: 'OK', value: 'ok', primary: true }] }); return; }
    setFolder(app.p, { id: f.id });
    await runImport({ type: 'drive-folder', mode: 'drive', label: `Drive folder · ${files.length} file${files.length === 1 ? '' : 's'}`, folderId: f.id, driveFiles: files },
      async () => (await sourceFromDriveFiles(files, true)).parts, null);
  },
  unlinkDriveFolder() { setFolder(app.p, null); toast('Drive folder unlinked.'); route(); },

  async reconnect() { await reconnect(); },

  async clear() {
    const r = await dialog({
      title: `Clear ${PLATFORMS[app.p].name} archive from this device?`,
      body: [`This deletes the ${PLATFORMS[app.p].name} index, message text, marks and thumbnails stored in this browser, and forgets the folder/ZIP permission. Other platforms are not affected.`, 'Your original files are not touched.'],
      actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Clear archive', value: 'ok', danger: true }],
    });
    if (r !== 'ok') return;
    const p = app.p;
    try { await db.clearPlatform(p); } catch (e) { return showError(e, 'Could not clear data'); }
    resetMarks(p);
    states[p].meta = null; states[p].index = null; states[p].source = null; app.emit();
    toast('Archive cleared from this device.');
    route();
  },


  google: {
    async signIn() {
      try { const u = await signIn(); if (!emailAllowed(u.email)) { signOut(); throw new UserError('denied', `${u.email} is not on this app's allowed list.`); } setPrefs({ email: u.email, name: u.name, verifiedAt: Date.now(), dirty: true }); toast(`Signed in as ${u.email}`); route(); autoSync(); }
      catch (e) { await showError(e, 'Google sign-in'); }
    },
    async signOut() {
      const p = getPrefs();
      const r = await dialog({ title: 'Sign out of Google?', body: ['This device will ask you to sign in with Google again next time the app opens, and tracking stops syncing until then. Your tracker sheet in Google Drive is not deleted.'], actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Sign out', value: 'ok', primary: true }] });
      if (r !== 'ok') return;
      signOut(); setPrefs({ email: '', name: '', verifiedAt: 0 }); updateSyncChip(); route();
    },
    async setPref(key, value, input) {
      const revert = () => { if (input) input.checked = !value; };
      if (key === 'captions' && value) {
        const r = await dialog({ title: 'Send captions to Google Sheets?', body: ['Caption text for your posts, reels and stories will be written to a spreadsheet in your own Google Drive.', 'Captions can contain names, places or other personal details. Only enable this if you are comfortable with that.'], actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Include captions', value: 'ok', primary: true }] });
        if (r !== 'ok') return revert();
      }
      if (key === 'syncItems' && value && !getPrefs().syncItems) {
        const r = await dialog({ title: 'Sync item list to Google Sheets?', body: ['A row per post, reel and story (type, date, file name, media count, your review marks) will be written to a spreadsheet in your own Google Drive. Captions are only included if you also enable that option.'], actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Enable sync', value: 'ok', primary: true }] });
        if (r !== 'ok') return revert();
      }
      setPrefs({ [key]: value, dirty: true });
      updateSyncChip();
      if (value && hasToken()) autoSync();
      route();
    },
    async sync() {
      await autoSync(true);
      route();
    },
  },

  canInstall: () => !!deferredPrompt,
  async install() { if (!deferredPrompt) return; deferredPrompt.prompt(); try { await deferredPrompt.userChoice; } catch { /* ignore */ } deferredPrompt = null; route(); },
};

async function importLoose(files) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  const rest = files.filter((f) => !/\.zip$/i.test(f.name));
  await runImport(
    { type: 'files', mode: 'files', label: `${files.length} selected file${files.length === 1 ? '' : 's'}`, parts: files.map((f) => ({ name: f.name, size: f.size })) },
    async () => [...(await Promise.all(zips.map((f) => ZipSource.fromFile(f)))), ...(rest.length ? [new FileListSource(rest, 'files')] : [])],
    null,
  );
}

/* ---------------- reconnect ---------------- */
function verifyAgainstIndex(source) {
  const sample = PLATFORMS[app.p].sample(app.index);
  if (sample.length < 3) return { ok: true };
  const found = sample.filter((p) => source.has(p)).length;
  return { ok: found / sample.length >= 0.5, ratio: found / sample.length };
}

async function attach(source) {
  await source.list();
  const v = verifyAgainstIndex(source);
  if (!v.ok) throw new UserError('mismatch', 'That selection does not seem to be the same archive that was imported (most media files were not found). Choose the original export again.');
  app.source = source; app.emit();
  toast('Original files reconnected.');
  route();
}

async function sourceFromHandleRecord(rec, ask) {
  const parts = [];
  for (const hd of rec.list) {
    const state = ask ? await hd.requestPermission({ mode: 'read' }) : await hd.queryPermission({ mode: 'read' });
    if (state !== 'granted') { if (ask) throw new UserError('denied', 'Permission to read the files was not granted.'); return null; }
    parts.push(hd.kind === 'directory' ? new FolderSource(hd) : await ZipSource.fromFile(await hd.getFile()));
  }
  return new CompositeSource(parts);
}

async function reconnect() {
  const info = app.meta && app.meta.sourceInfo;
  if (!info) return;
  try {
    if (info.type === 'handles') {
      const rec = await db.kvGet('handles', app.p);
      if (rec) {
        try { return await attach(await sourceFromHandleRecord(rec, true)); }
        catch (e) { if (e instanceof UserError) throw e; /* handle gone or moved → ask again below */ }
      }
    }
    if (info.type === 'drive') {
      if (!driveConfigured()) throw new UserError('no-config', 'Google Drive is not configured in config.js, so these files cannot be reconnected. Select the ZIP from local storage instead.');
      await getToken();
      return await attach(await sourceFromDriveFiles(info.driveFiles));
    }
    if (info.type === 'drive-folder') {
      if (!clientConfigured()) throw new UserError('no-config', 'Google sign-in is not configured in config.js.');
      await getFolderToken();
      const files = await listFolderFiles(info.folderId, app.p);   // re-list: new ZIPs in the folder are included
      if (!files.length) throw new UserError('drive-folder', 'No ZIP files were found in the linked Drive folder any more.');
      return await attach(await sourceFromDriveFiles(files, true));
    }
    // Everything else needs the user to pick the same files again.
    const mode = info.mode;
    let files;
    if (mode === 'zip' || (info.parts && info.parts.every((p) => /\.zip$/i.test(p.name)))) {
      const picked = await pickZips(); if (!picked) return;
      files = picked.files;
      const parts = await Promise.all(files.map((f) => ZipSource.fromFile(f)));
      if (picked.handles) await db.kvSet('handles', { kind: 'zip', list: picked.handles }, app.p);
      return await attach(new CompositeSource(parts));
    }
    if (mode === 'folder') {
      if (window.showDirectoryPicker) {
        const dir = await window.showDirectoryPicker({ mode: 'read', id: 'hub-' + app.p });
        await db.kvSet('handles', { kind: 'folder', list: [dir] }, app.p);
        return await attach(new CompositeSource([new FolderSource(dir)]));
      }
      files = await pickWithInput({ webkitdirectory: true, multiple: true });
      if (!files.length) return;
      return await attach(new CompositeSource([new FileListSource(files, 'folder')]));
    }
    files = await pickWithInput({ multiple: true });
    if (!files.length) return;
    const zips = files.filter((f) => /\.zip$/i.test(f.name)), rest = files.filter((f) => !/\.zip$/i.test(f.name));
    await attach(new CompositeSource([...(await Promise.all(zips.map((f) => ZipSource.fromFile(f)))), ...(rest.length ? [new FileListSource(rest, 'files')] : [])]));
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    await showError(e, 'Could not reconnect');
  }
}

/* ---------------- router ---------------- */
// URLs: #/hub, #/settings, #/<platform>/<screen>[/<id>]  (e.g. #/ig/messages/t3, #/sc/home?f=starred).
// Old links without a platform (#/home, #/messages/t3 …) mean Instagram.
let ctx = null;
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  let parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (!parts.length) parts = ['hub'];
  else if (!GLOBAL_PAGES.includes(parts[0]) && !PLATFORMS[parts[0]]) parts = ['ig', ...parts];
  return { parts, query: new URLSearchParams(qs || '') };
}

async function route() {
  const { parts: all, query } = parseHash();
  if (ctx) ctx.dispose();
  const my = (ctx = new ViewCtx());
  const first = all[0], P = PLATFORMS[first];
  let parts = all, name = first;
  if (P) {
    setPlatform(first); parts = all.slice(1); name = parts[0] || P.startRoute;
    buildNav(first, `${first}/${(P.navActiveExtra && P.navActiveExtra[name]) || P.navActive(name)}`);
  } else {
    buildNav(null, first);
  }
  updateStatus();
  currentScreen = P ? (name === 'messages' && parts[1] ? `${first}/messages/thread` : `${first}/${parts.slice(0, 2).join('/') || name}`) : first;
  if (track) track.screen(currentScreen);
  document.title = `${P ? P.title(name) : first === 'settings' ? 'Settings · ' : ''}Social Vault`;
  let node;
  try {
    if (first === 'hub') node = hubView(my);
    else if (first === 'settings') node = settingsView(my, actions);
    else node = await P.route(name, parts, query, my, actions);
    if (!node) node = h('div', { class: 'empty' }, h('h2', null, 'Page not found'), h('a', { class: 'btn', href: '#/hub' }, 'Go to hub'));
  } catch (e) {
    console.error('Social Vault view error:', e && e.name);
    node = h('div', { class: 'empty' }, icon('alert', 'big'), h('h2', null, 'Something went wrong'), h('p', null, 'This screen could not be displayed. Try reloading the app.'), h('a', { class: 'btn', href: '#/hub' }, 'Go to hub'));
  }
  if (my.dead) return;
  clear(view); view.append(node);
  if (!(P && name === 'messages' && parts[1])) window.scrollTo(0, 0);
  view.focus({ preventScroll: true });
}


/* ---------------- Google tracking + one-time device sign-in ---------------- */
const emailAllowed = (email) => { const l = allowedEmails(); return !l.length || l.includes(email); };
const trackingOn = (p = getPrefs()) => !!(p.email && (p.logImports || p.syncItems));
const AUTO_SYNC_MS = 15000;
let syncing = false, syncTimer = null;

function updateSyncChip() {
  const chip = $('#sync-chip'), p = getPrefs();
  const need = trackingOn(p) && (p.dirty || p.pending.length) && !hasToken();
  chip.hidden = !need || syncing;
  chip.title = p.lastError || 'Your Google Sheet is out of date. Tap to sync (opens a quick Google confirmation).';
}
$('#sync-chip').addEventListener('click', () => autoSync(true));

// Sync to the Sheet. Silent when a Google token is valid; with `interactive` (a user tap) Google may show a pop-up.
async function autoSync(interactive = false) {
  const p = getPrefs();
  if (!trackingOn(p) || syncing || !anyArchive() && !p.pending.length) return;
  if (!hasToken() && !interactive) { updateSyncChip(); return; }
  syncing = true; updateSyncChip();
  try {
    toast(await syncNow());
  } catch (e) {
    setPrefs({ lastError: errorText(e) });
    if (interactive) await showError(e, 'Sheet sync'); else toast('Could not sync to Google Sheets. Tap “Sync to Sheet”.');
  } finally { syncing = false; updateSyncChip(); }
}

function afterImportTracking(plat, index, meta) {
  const p = getPrefs();
  if (!trackingOn(p)) return;
  queueImportRow(plat, index, meta);
  setPrefs({ dirty: true });
  if (hasToken()) autoSync(); else { updateSyncChip(); toast('Import saved. Tap “Sync to Sheet” at the top to update your tracker.'); }
}

// Marks changed → mark dirty and sync a few seconds later (if a Google token is valid).
document.addEventListener('iv-mark', (e) => {
  for (const el of view.querySelectorAll('[data-key]')) if (el.dataset.key === e.detail) applyMarks(el, e.detail);
  if (!trackingOn()) return;
  setPrefs({ dirty: true });
  clearTimeout(syncTimer);
  if (hasToken()) syncTimer = setTimeout(() => autoSync(), AUTO_SYNC_MS); else updateSyncChip();
});

// First launch on a device: one Google sign-in, then it is remembered (until you sign out or clear site data).
function gateRequired() { return clientConfigured() && !getPrefs().email; }
function runGate() {
  return new Promise((resolve) => {
    const el = $('#lock'), btn = $('#lock-btn'), msg = $('#lock-msg');
    $('#lock-text').textContent = 'Sign in with Google once on this device. It turns on your tracker Google Sheet (import log, item lists and your review marks), all stored in your own Google Drive. You can switch each part off later in Settings. Your archive itself stays on this device.';
    msg.textContent = navigator.onLine ? '' : 'You are offline. Connect to the internet to sign in.';
    el.hidden = false; $('#app').inert = true;
    const done = () => { el.hidden = true; $('#app').inert = false; resolve(); };
    btn.onclick = async () => {
      msg.textContent = '';
      try {
        const u = await signIn();
        if (!emailAllowed(u.email)) { signOut(); msg.textContent = `${u.email} is not allowed on this app.`; return; }
        setPrefs({ email: u.email, name: u.name, verifiedAt: Date.now() });
        done();
      } catch (e) { msg.textContent = errorText(e); }
    };
    btn.focus();
  });
}

/* ---------------- startup ---------------- */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; if (parseHash().parts[0] === 'settings') route(); });
window.addEventListener('appinstalled', () => { deferredPrompt = null; });

function updateOnline() { $('#offline-banner').hidden = navigator.onLine; }
window.addEventListener('online', updateOnline); window.addEventListener('offline', updateOnline);

async function init() {
  if (gateRequired()) await runGate();
  app.on(updateStatus); updateOnline();
  window.addEventListener('hashchange', route);

  // Load every platform's saved index (each lives in its own slot of the one database).
  for (const p of PLATFORM_IDS) {
    CompositeSource.namespace = !!PLATFORMS[p].namespaceParts;
    try {
      const [meta, index] = await Promise.all([db.kvGet('meta', p), db.kvGet('index', p)]);
      if (!(meta && index)) continue;
      states[p].meta = meta; states[p].index = index;
      await loadMarks(p);
      // Reconnect silently only if permission was already granted (never prompts without a user gesture).
      try {
        const rec = meta.sourceInfo.type === 'handles' ? await db.kvGet('handles', p) : null;
        if (rec) { const src = await sourceFromHandleRecord(rec, false); if (src) { await src.list(); states[p].source = src; } }
      } catch { /* needs manual reconnect */ }
    } catch { /* storage unavailable (private mode): app still works for the current session */ }
  }
  app.emit();

  await route();
  updateSyncChip();
  import('./track.js').then((m) => { track = m; m.start({ getEmail: () => getPrefs().email }); m.screen(currentScreen); }).catch(() => {});
  window.addEventListener('iv-track-ready', () => { if (parseHash().parts[0] === 'settings') route(); });

  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('service-worker.js', { scope: './' }); } catch { /* app works without it */ }
  }
}
init();
