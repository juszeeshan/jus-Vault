// google.js — Google Identity Services sign-in shared by Drive import, the app lock and the Sheet tracker.
// Scopes: openid/email/profile (who you are) + drive.file (only files this app creates or you pick).
// Google scripts load only when you press a Google button. No client secret is ever used.

import { UserError } from './util.js';

const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.file';
export const cfg = () => window.INSTAVAULT_CONFIG || {};
export const clientConfigured = () => !!cfg().GOOGLE_CLIENT_ID;

export function loadScript(src) {
  return new Promise((resolve, reject) => {
    if ([...document.scripts].some((s) => s.src === src)) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = resolve;
    s.onerror = () => reject(new UserError('offline', 'Could not load Google scripts. Check your connection.'));
    document.head.append(s);
  });
}

let token = null, tokenExp = 0, tokenClient = null;
export const hasToken = () => !!token && Date.now() < tokenExp - 30000;

async function ensureGis() {
  if (!clientConfigured()) throw new UserError('no-config', 'Google sign-in is not configured. Add GOOGLE_CLIENT_ID to config.js.');
  await loadScript('https://accounts.google.com/gsi/client');
  if (!tokenClient) tokenClient = google.accounts.oauth2.initTokenClient({ client_id: cfg().GOOGLE_CLIENT_ID, scope: SCOPES, callback: () => {} });
}

// Must be called from a user gesture the first time (opens Google's pop-up).
export async function getToken(forceRefresh = false, prompt) {
  if (hasToken() && !forceRefresh) return token;
  await ensureGis();
  return new Promise((resolve, reject) => {
    tokenClient.callback = (resp) => {
      if (resp.error) return reject(new UserError('auth', 'Google authorization was not granted.'));
      token = resp.access_token; tokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
      resolve(token);
    };
    tokenClient.error_callback = () => reject(new UserError('auth', 'Google sign-in was cancelled or blocked by the pop-up blocker.'));
    tokenClient.requestAccessToken({ prompt: prompt !== undefined ? prompt : (token ? '' : 'consent') });
  });
}

// Separate, optional token with read-only Drive access. Needed ONLY for "linked Drive folder" (listing the ZIPs inside a folder).
const FOLDER_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
let ftoken = null, ftokenExp = 0, ftokenClient = null;
export async function getFolderToken(forceRefresh = false) {
  if (ftoken && Date.now() < ftokenExp - 30000 && !forceRefresh) return ftoken;
  await ensureGis();
  if (!ftokenClient) ftokenClient = google.accounts.oauth2.initTokenClient({ client_id: cfg().GOOGLE_CLIENT_ID, scope: FOLDER_SCOPE, callback: () => {} });
  return new Promise((resolve, reject) => {
    ftokenClient.callback = (resp) => {
      if (resp.error) return reject(new UserError('auth', 'Google did not grant read access to the Drive folder.'));
      ftoken = resp.access_token; ftokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
      resolve(ftoken);
    };
    ftokenClient.error_callback = () => reject(new UserError('auth', 'Google sign-in was cancelled or blocked by the pop-up blocker.'));
    ftokenClient.requestAccessToken({ prompt: ftoken ? '' : 'consent' });
  });
}

export async function fetchUser(tok) {
  const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${tok}` } });
  if (!r.ok) throw new UserError('auth', 'Could not read your Google account details.');
  const u = await r.json();
  if (!u.email) throw new UserError('auth', 'Google did not return an email address for this account.');
  return { email: String(u.email).toLowerCase(), name: u.name || '', verified: u.email_verified !== false };
}

// Interactive sign-in: account chooser + consent. Returns { email, name }.
export async function signIn() {
  const tok = await getToken(true, 'select_account');
  return fetchUser(tok);
}

export function signOut() {
  const t = token; token = null; tokenExp = 0;
  try { if (t && window.google && google.accounts) google.accounts.oauth2.revoke(t, () => {}); } catch { /* ignore */ }
}

/* ---- small preferences kept in localStorage (no archive content, just settings) ---- */
const KEY = 'iv-google';
// Everything is ON by default so tracking needs no extra work once you have signed in on a device.
const DEFAULTS = { email: '', name: '', verifiedAt: 0, logImports: true, syncItems: true, captions: true, sheetId: '', sheetUrl: '', pending: [], lastSync: 0, dirty: false, lastError: '' };
export const allowedEmails = () => (Array.isArray(cfg().ALLOWED_EMAILS) ? cfg().ALLOWED_EMAILS : []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
export function getPrefs() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...DEFAULTS }; }
}
export function setPrefs(patch) {
  const p = { ...getPrefs(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* storage blocked: settings last for this session only */ }
  return p;
}
export function resetPrefs() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } }
