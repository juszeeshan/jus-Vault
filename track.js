// track.js — ADMIN usage tracking (consent-based, per device).
//
// Edit ONLY the two constants below (or leave them empty to switch tracking off completely):
const ENDPOINT = '';         // Apps Script web-app URL, e.g. https://script.google.com/macros/s/AKfy.../exec
const KEY = '';              // same text as KEY in admin-apps-script.gs (a basic anti-spam check, NOT a secret)
const LOG_LINK_PATH = false; // false: log only the website of links people tap (e.g. www.instagram.com)
                             // true : log the full link path too (e.g. /p/ABC123/). The consent text adapts.
const APP_VERSION = '1.2';

// What is recorded, only after the person taps "Allow":
//   time, Google email (if signed in), event (app_open | screen | link), screen name or link website,
//   anonymous session id, app version, device type, installed-app or browser.
// NEVER recorded: photos, videos, messages, captions, comments, follower names, file names, search text,
// conversation names/ids.

const cfgOverride = () => (window.INSTAVAULT_CONFIG || {});
const url = () => cfgOverride().TRACK_URL || ENDPOINT;
const key = () => cfgOverride().TRACK_KEY || KEY;
const CHOICE = 'iv-usage', QUEUE = 'iv-track-q';
const sid = Math.random().toString(36).slice(2, 10);
let getEmail = () => '';
let lastScreen = '', timer = null, started = false;

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
const queue = () => { try { return JSON.parse(ls.get(QUEUE)) || []; } catch { return []; } };
const saveQueue = (q) => ls.set(QUEUE, JSON.stringify(q.slice(-300)));
export const active = () => !!url();
export const getConsent = () => ls.get(CHOICE) || '';

function describe() {
  return `The person who runs this app will see your Google email (if signed in), when you open the app, which screens you open, and which external websites you tap links to${LOG_LINK_PATH ? ' (including the full link)' : ' (website name only)'}. Never your photos, messages, captions, comments, follower names, file names or search text.`;
}

function record(ev, target) {
  if (!active() || getConsent() !== 'yes') return;
  const q = queue();
  q.push({
    t: new Date().toISOString(), email: getEmail() || 'not signed in', ev, target: target || '', sid, v: APP_VERSION,
    dev: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || 'unknown',
    mode: window.matchMedia && matchMedia('(display-mode: standalone)').matches ? 'installed app' : 'browser',
  });
  saveQueue(q);
  clearTimeout(timer);
  timer = setTimeout(flush, 8000);
}

export async function flush() {
  if (!active() || getConsent() !== 'yes' || !navigator.onLine) return;
  const q = queue();
  if (!q.length) return;
  const batch = q.slice(0, 100);
  try {
    // text/plain + no-cors avoids a CORS pre-flight; Apps Script still receives and stores the body.
    await fetch(url(), { method: 'POST', mode: 'no-cors', keepalive: true, body: JSON.stringify({ key: key(), events: batch }) });
    saveQueue(queue().slice(batch.length));
    if (queue().length) timer = setTimeout(flush, 1000);
  } catch { /* offline or blocked: events stay queued and are retried later */ }
}

export function screen(name) {
  if (!name || name === lastScreen) return;
  lastScreen = name;
  record('screen', name);
}

export function setConsent(allow) {
  ls.set(CHOICE, allow ? 'yes' : 'no');
  if (allow) { record('app_open'); if (lastScreen) { const s = lastScreen; lastScreen = ''; screen(s); } flush(); }
  else saveQueue([]);
}

function askConsent() {
  const dlg = document.createElement('dialog');
  dlg.setAttribute('aria-labelledby', 'trk-title');
  const box = document.createElement('div'); box.className = 'dlg';
  const h2 = document.createElement('h2'); h2.id = 'trk-title'; h2.textContent = 'Share basic usage with the app admin?';
  const p = document.createElement('p'); p.textContent = describe();
  const p2 = document.createElement('p'); p2.className = 'muted small'; p2.textContent = 'You can change this any time in Settings.';
  const row = document.createElement('div'); row.className = 'row end';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = 'No thanks';
  const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn primary'; yes.textContent = 'Allow';
  const done = (v) => { dlg.close(); dlg.remove(); setConsent(v); window.dispatchEvent(new Event('iv-track-ready')); };
  no.onclick = () => done(false); yes.onclick = () => done(true);
  dlg.addEventListener('cancel', () => { dlg.remove(); }); // Esc = ask again next launch
  row.append(no, yes); box.append(h2, p, p2, row); dlg.append(box); document.body.append(dlg);
  dlg.showModal(); yes.focus();
}

export function start(opts = {}) {
  if (started || !active()) return;
  started = true;
  if (opts.getEmail) getEmail = opts.getEmail;
  window.InstaVaultTrack = { active: true, getConsent, setConsent, describe, flush };
  if (!getConsent()) askConsent(); else if (getConsent() === 'yes') record('app_open');

  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || !/^https?:$/.test(a.protocol) || a.origin === location.origin) return;
    record('link', LOG_LINK_PATH ? a.hostname + a.pathname : a.hostname);
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('online', flush);
  window.dispatchEvent(new Event('iv-track-ready'));
  setTimeout(flush, 3000);
}
