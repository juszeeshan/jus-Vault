// config.js — OPTIONAL Google Drive settings. Leave empty to run without Drive.
// These are PUBLIC identifiers (safe in frontend code). NEVER put a client secret here.
// See README.md → "Optional: Google Drive" for how to create them.
window.INSTAVAULT_CONFIG = {
  GOOGLE_CLIENT_ID: '',   // e.g. 1234567890-abc123.apps.googleusercontent.com
  GOOGLE_API_KEY: '',     // browser API key restricted to your GitHub Pages origin + Picker API
  GOOGLE_APP_ID: '',      // the numeric "project number" of your Google Cloud project
  // Optional: only these Gmail addresses may sign in on a new device (e.g. ['you@gmail.com']).
  // Leave [] to accept any Google account. This is a client-side gate, not strong security.
  ALLOWED_EMAILS: [],
};
