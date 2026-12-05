> **Flat layout:** no sub-folders; every file is in one folder so you can select them all in GitHub's "Upload files" (works from a phone). Paths like `js/`, `icons/`, `sample/` in this README are all top-level here.

# Social Vault — private hub for your own social media data exports

One app, one place to browse the data you downloaded from each service. Runs in your browser, reads your ZIP/folder locally, never logs in to any service, uploads nothing.

**Platforms:** Instagram · Snapchat · WhatsApp (coming; the code is built so a platform is one parser + one views file + one registry line, see `js/platforms.js`).

## 1. How it is organised
- **Hub** (`#/hub`): a card per platform with Open / Import. **Settings** (`#/settings`): Google sign-in, Sheet tracking, usage sharing, install.
- Each platform has its own screens and its own stored data, so importing, clearing or marking items in one never affects another.
- Instagram: Home, Search, Reels, Messages, Profile. Snapchat: Memories, Chats, Search, Friends, You.

## 2. Get your data
- **Instagram:** Accounts Center → Your information and permissions → Download your information → JSON format.
- **Snapchat:** Settings → My Data → tick Memories, **JSON files** and chat media → download **all** ZIP parts (memories and chat media often come separately).

## 3. Honest limits
- Instagram import is tested on synthetic data in the real export layout; Snapchat's parser follows public documentation and was tested only on synthetic data. Under each platform's Import screen, **Detected files** lists file names and JSON key names (no content) so format surprises are easy to diagnose.
- Snapchat Memories show only if their files are in the ZIPs you select; Snapchat itself leaves some chat media out; snap history has dates and counts only (snaps are not stored).
- Browsers cannot read huge ZIPs fully into memory; files are read lazily and never copied. Android Chrome cannot pick folders; use ZIPs and select all parts at once.
- Browsers may clear site data; re-import if the index disappears. Original files are never modified.

## 4. Deploy / update on GitHub Pages
New repo: Add file → Upload files (use the *flat* ZIP's contents from a phone) → Settings → Pages → `main` / root.
**Updating your existing InstaVault repo:** upload the files from `social-vault-update-flat.zip` over the old ones. That ZIP deliberately does **not** contain `config.js` or `track.js`, so your Client ID and admin-log settings stay as they are. `VERSION` in `service-worker.js` is already `v2.0.0`, so installed copies refresh; bump it again after future edits.
Instagram data you already imported is kept (same database). Thumbnails are rebuilt automatically.

## 5. Google sign-in + tracker Sheet (optional)
`config.js`: set `GOOGLE_CLIENT_ID` (`ALLOWED_EMAILS: []` = anyone). Publish the OAuth consent screen to **Production** or only test users can sign in. One spreadsheet is used; each platform has two tabs (Instagram: *Import log*, *Items*; Snapchat: *Snapchat log*, *Snapchat items*), created automatically. Never sent: chat/message text, photos, videos, people names, comments, likes, locations.

## 6. Admin usage log (optional)
Unchanged: deploy `admin-apps-script.gs`, then put the URL and KEY in the two constants at the top of `track.js`/`js/track.js`. Screen names now include the platform (`ig/home`, `sc/messages`).

## 7. Adding another platform (e.g. WhatsApp)
1. Write `js/wa-parser.js` exporting `buildIndex(source, {onProgress, hint}) → { index, threads, report }` and `js/wa-views.js` with screen functions.
2. Add `wa` to `PLATFORM_IDS` (`js/state.js`) and `PREFIXES` (`js/db.js`: `wa: 'wa:'`).
3. Add an entry in `js/platforms.js` (name, nav, route(), sample(), card()), remove it from `COMING_SOON`, add its tabs in `js/tracker.js` if you want Sheet tracking, add the new files to `SHELL` in `service-worker.js`.

## 8. Privacy
Stored in this browser only: parsed metadata, chat text, thumbnails, your marks. The service worker caches only the app's own code.
