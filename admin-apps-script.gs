/**
 * InstaVault — admin access log (Google Apps Script web app).
 * Receives small usage events from the app and appends them to the "Access log" tab of YOUR Google Sheet.
 *
 * Setup (admin only, ~3 minutes):
 *  1. sheets.new → name it "InstaVault Admin".
 *  2. Extensions → Apps Script → delete the sample code → paste this whole file.
 *  3. Change KEY below to any text you like (it must match KEY in js/track.js).
 *  4. Deploy → New deployment → type "Web app":
 *       Execute as: Me      Who has access: Anyone
 *     → Deploy → authorize → copy the Web app URL (ends in /exec).
 *  5. Paste that URL and the KEY into the two constants at the top of js/track.js in your GitHub repo.
 *  6. After editing this script later, use Deploy → Manage deployments → Edit → New version.
 *
 * Notes: "Anyone" means anyone who learns the URL could add rows; KEY only deters casual spam. The log is
 * for family analytics, not security. The email column is whatever the app reports, so treat it as claimed,
 * not verified. Delete old rows occasionally; a Sheet holds ~10 million cells.
 */
const KEY = 'change-me';
const TAB = 'Access log';
const SHEET_ID = ''; // leave '' when this script was created from the sheet (Extensions → Apps Script)

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.key !== KEY) return out('ignored');
    const events = (body.events || []).slice(0, 100);
    if (!events.length) return out('empty');

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const ss = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
      let sh = ss.getSheetByName(TAB);
      if (!sh) {
        sh = ss.insertSheet(TAB);
        sh.appendRow(['Received', 'Client time', 'User', 'Event', 'Screen / link', 'Session', 'App', 'Device', 'Mode']);
        sh.setFrozenRows(1);
      }
      const now = new Date();
      const rows = events.map((ev) => [now, txt(ev.t), txt(ev.email), txt(ev.ev), txt(ev.target), txt(ev.sid), txt(ev.v), txt(ev.dev), txt(ev.mode)]);
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    } finally {
      lock.releaseLock();
    }
    return out('ok');
  } catch (err) {
    return out('error');
  }
}

// Cap length and stop values like =IMPORTXML(...) from being treated as formulas.
function txt(v) {
  v = String(v == null ? '' : v).slice(0, 300);
  return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
}

function out(msg) {
  return ContentService.createTextOutput(msg);
}
