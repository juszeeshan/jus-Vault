> **Flat layout:** no sub-folders; every file is in one folder so you can select them all in GitHub's "Upload files" (works from a phone). Paths like `js/`, `icons/`, `sample/` in this README are all top-level here.

# Social Vault — private hub for your own social media data exports

One app, one place to browse the data you downloaded from each service. Runs in your browser, reads your ZIP/folder locally, never logs in to any service, uploads nothing.

**Platforms:** Instagram · Snapchat · WhatsApp. A new platform is one parser + one views file + one registry line (see `js/platforms.js`).

## 1. How it is organised
- **Hub** (`#/hub`): a card per platform with Open / Import. **Settings** (`#/settings`): Google sign-in, Sheet tracking, usage sharing, install.
- Each platform has its own screens and its own stored data, so importing, clearing or marking items in one never affects another.
- Instagram: Home, Search, Reels, Messages, Profile. Snapchat: Memories, Chats, Search, Friends, You. WhatsApp: Chats, Media, Search, Stats.

## 2. Get your data
- **Instagram:** Accounts Center → Your information and permissions → Download your information → JSON format.
- **Snapchat:** Settings → My Data → tick Memories, **JSON files** and chat media → download **all** ZIP parts (memories and chat media often come separately).

- **WhatsApp:** open a chat → ⋮ → More → Export chat → **Include media**. WhatsApp makes one ZIP (or .txt) per chat; import as many as you like at once. Your own name is guessed from the name that appears in most chats; if wrong, pick it with “I am…” inside a chat. WhatsApp's full “Request account info” report is not supported.

- **Several ZIPs:** choose one or many, tap **Add more ZIPs** as often as needed, then **Open all as one**. Every part is read together and merged by date. **Play all** (story-style player: tap right/left, hold to pause) is on Snapchat Memories, WhatsApp Media and Instagram Reels.
- **Big exports:** if reading Snapchat's JSON files fails, the app retries in *simple mode* so photos/videos still open (chats/friends are skipped, with a note).

## 3. Honest limits
- Instagram import is tested on synthetic data in the real export layout; the Snapchat and WhatsApp parsers follow public documentation/known formats and were tested only on synthetic data. WhatsApp dates are written without a time zone and can be day/month or month/day; the app detects the order when it can and otherwise assumes day/month (month/day on US-English devices). Under each platform's Import screen, **Detected files** lists file names and JSON key names (no content) so format surprises are easy to diagnose.
- Snapchat Memories show only if their files are in the ZIPs you select; Snapchat itself leaves some chat media out; snap history has dates and counts only (snaps are not stored).
- Browsers cannot read huge ZIPs fully into memory; files are read lazily and never copied. Android Chrome cannot pick folders; use ZIPs and select all parts at once.
- Browsers may clear site data; re-import if the index disappears. Original files are never modified.

## 4. Deploy / update on GitHub Pages
New repo: Add file → Upload files (use the *flat* ZIP's contents from a phone) → Settings → Pages → `main` / root.
**Updating your existing InstaVault repo:** upload the files from `social-vault-update-flat.zip` over the old ones. That ZIP deliberately does **not** contain `config.js` or `track.js`, so your Client ID and admin-log settings stay as they are. `VERSION` in `service-worker.js` is already `v2.0.0`, so installed copies refresh; bump it again after future edits.
Instagram data you already imported is kept (same database). Thumbnails are rebuilt automatically.

## 5. Google sign-in + tracker Sheet (optional)
`config.js`: set `GOOGLE_CLIENT_ID` (`ALLOWED_EMAILS: []` = anyone). Publish the OAuth consent screen to **Production** or only test users can sign in. One spreadsheet is used; each platform has two tabs (Instagram: *Import log*, *Items*; Snapchat: *Snapchat log*, *Snapchat items*; WhatsApp: *WhatsApp log*, *WhatsApp media*), created automatically. Never sent: chat/message text, photos, videos, people names, comments, likes, locations.

## 6. Admin usage log (optional)
Unchanged: deploy `admin-apps-script.gs`, then put the URL and KEY in the two constants at the top of `track.js`/`js/track.js`. Screen names now include the platform (`ig/home`, `sc/messages`).

## 7. Adding another platform
1. Copy the pattern of `js/wa-parser.js` exporting `buildIndex(source, {onProgress, hint}) → { index, threads, report }` and `js/wa-views.js` (screen functions).
2. Add its id to `PLATFORM_IDS` (`js/state.js`) and `PREFIXES` (`js/db.js`).
3. Add an entry in `js/platforms.js` (name, nav, route(), sample(), card()), use `COMING_SOON` for a placeholder card until it is ready, add its tabs in `js/tracker.js` if you want Sheet tracking, add the new files to `SHELL` in `service-worker.js`.

## 8. Privacy
Stored in this browser only: parsed metadata, chat text, thumbnails, your marks. The service worker caches only the app's own code.

## Files tab (Snapchat file explorer)
Snapchat → **Files** lists every file in the opened ZIP(s) as folders, with photo/video thumbnails (tap to view, or "Play N here"), a text reader for JSON/HTML/TXT (shown as plain text, never executed), sorting, type filters and file-name search. If the export isn't recognised, the import no longer fails: it opens straight into Files.

## Linked Drive folder (no file picker)
On each platform's Import page: **Link Drive folder** → paste the folder's share link. Every `.zip` directly inside is opened as one archive (WhatsApp also accepts `.txt`). New ZIPs in the folder are picked up each time. It asks Google for read-only Drive access (`drive.readonly`); add that scope on the OAuth consent screen (Data access) and expect Google's "unverified app" notice once per person (Advanced → Continue) unless you submit the app for verification.
