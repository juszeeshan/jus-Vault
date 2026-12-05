// hub-views.js — the hub home (pick a platform) and the global Settings screen.
import { h, icon, fmtDateTime } from './util.js';
import { states } from './state.js';
import { PLATFORMS, COMING_SOON } from './platforms.js';
import { deflateSupported } from './zip.js';
import { googlePanel, usagePanel } from './views.js';

export function hubView() {
  const root = h('div', { class: 'page' },
    h('h1', { class: 'page-title' }, 'Social backups'),
    h('p', { class: 'muted' }, 'Browse the data exports you downloaded from each service. Everything is read on this device; nothing is uploaded.'));
  const grid = h('div', { class: 'hub-grid' });
  for (const p of Object.values(PLATFORMS)) {
    const st = states[p.id], has = !!st.index;
    grid.append(h('section', { class: 'hub-card', style: { '--pc': p.accent } },
      h('div', { class: 'row between' }, h('h2', null, p.name), h('span', { class: `pill ${has ? (st.source ? 'ok' : 'warn') : ''}` }, has ? (st.source ? 'Connected' : 'Reconnect') : 'Empty')),
      has ? h('p', { class: 'muted small' }, p.card(st.index)) : h('p', { class: 'muted small' }, `Import your ${p.kind} to get started.`),
      has && st.meta ? h('p', { class: 'muted small' }, `Imported ${fmtDateTime(st.meta.importedAt)}`) : null,
      h('div', { class: 'row wrap' },
        has ? h('a', { class: 'btn primary', href: `#/${p.id}/${p.startRoute}` }, 'Open') : null,
        h('a', { class: `btn ${has ? '' : 'primary'}`, href: `#/${p.id}/import` }, has ? 'Import / replace' : 'Import'))));
  }
  for (const c of COMING_SOON) grid.append(h('section', { class: 'hub-card soon' }, h('div', { class: 'row between' }, h('h2', null, c.name), h('span', { class: 'pill' }, 'Coming soon')), h('p', { class: 'muted small' }, c.note)));
  root.append(grid, h('p', { class: 'muted small' }, h('a', { href: '#/settings' }, 'Settings: Google sign-in, Sheet tracking, install')));
  return root;
}

export function settingsView(ctx, actions) {
  const root = h('div', { class: 'page narrow' }, h('h1', { class: 'page-title' }, 'Settings'));
  root.append(googlePanel(actions));
  const usage = usagePanel();
  if (usage) root.append(usage);
  root.append(h('section', { class: 'panel' }, h('h2', null, icon('lock'), ' Privacy & storage'),
    h('ul', { class: 'plain' },
      h('li', null, h('strong', null, 'Indexed in this app: '), 'parsed metadata (dates, file names, message text, people names) and small preview thumbnails, stored in this browser’s IndexedDB, separately for each platform.'),
      h('li', null, h('strong', null, 'Not copied: '), 'your original photos, videos and ZIP files stay where they are and are read on demand.'),
      h('li', null, h('strong', null, 'No servers: '), 'no analytics, no uploads, no message content in logs. The service worker caches only the app’s own code, never your archive.'),
      h('li', null, h('strong', null, 'Can be lost: '), 'browsers or Android may clear site data, and a ZIP chosen via a basic file picker must be selected again after you close the app. Your original files are never affected.'))));
  const caps = { dir: 'showDirectoryPicker' in window, file: 'showOpenFilePicker' in window, deflate: deflateSupported() };
  root.append(h('section', { class: 'panel' }, h('h2', null, 'App'),
    h('p', { class: 'muted small' }, 'Capabilities of this browser: ',
      `folder picker ${caps.dir ? 'yes' : 'no'}, reconnectable file picker ${caps.file ? 'yes' : 'no'}, ZIP decompression ${caps.deflate ? 'yes' : 'no'}, ${navigator.onLine ? 'online' : 'offline'}.`),
    actions.canInstall() ? h('button', { class: 'btn', onclick: actions.install }, 'Install this app') : h('p', { class: 'muted small' }, 'To install: Chrome menu → “Install app” / “Add to Home screen”.')));
  return root;
}
