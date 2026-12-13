// platforms.js — the registry of supported platforms. To add one (e.g. WhatsApp): write <id>-parser.js
// (buildIndex) and <id>-views.js, add its id to PLATFORM_IDS in state.js and PREFIXES in db.js, then add an
// entry here and a tab block in tracker.js. Nothing else in the app needs to know about it.
import { buildIndex as igBuild } from './parser.js';
import { buildIndex as scBuild } from './snap-parser.js';
import * as ig from './views.js';
import * as sc from './snap-views.js';
import { filesView, fileView } from './snap-files.js';
import { buildIndex as waBuild } from './wa-parser.js';
import * as wa from './wa-views.js';
import { fmtNum } from './util.js';


export const PLATFORMS = {
  ig: {
    id: 'ig', name: 'Instagram', kind: 'Instagram export', accent: '#ee2a7b',
    build: igBuild, startRoute: 'home',
    nav: [['home', 'Home', 'home'], ['search', 'Search', 'search'], ['reels', 'Reels', 'reels'], ['messages', 'Messages', 'message'], ['profile', 'Profile', 'user']],
    navActive: (r) => (r === 'import' ? 'profile' : r),
    title: (r) => ({ home: '', search: 'Search · ', reels: 'Reels · ', messages: 'Messages · ', profile: 'Profile · ', import: 'Import · ' }[r] ?? ''),
    importedToast: (ix) => `Imported ${ix.stats.posts + ix.stats.reels + ix.stats.stories} media items and ${ix.stats.messages.toLocaleString()} messages.`,
    afterImport: 'profile',
    card: (ix) => `${fmtNum(ix.stats.posts)} posts · ${fmtNum(ix.stats.reels)} reels · ${fmtNum(ix.stats.stories)} stories · ${fmtNum(ix.stats.threads)} chats`,
    sample(ix) {
      const out = [];
      for (const list of [ix.posts, ix.reels, ix.stories]) for (const it of list) { const m = it.media && it.media.find((x) => x.path); if (m) out.push(m.path); if (out.length >= 40) break; }
      if (ix.profile.photo) out.push(ix.profile.photo);
      return out;
    },
    async route(name, parts, query, ctx, actions) {
      switch (name) {
        case 'home': return ig.homeView(ctx);
        case 'search': return ig.searchView(ctx);
        case 'reels': return ig.reelsView(ctx);
        case 'messages': return parts[1] ? ig.threadView(ctx, parts[1], query) : ig.messagesView(ctx);
        case 'profile': return ig.profileView(ctx, parts[1], query);
        case 'import': return ig.importView(ctx, actions);
        default: return null;
      }
    },
  },
  sc: {
    id: 'sc', name: 'Snapchat', kind: 'Snapchat “My Data” export', accent: '#31d0c4',
    build: scBuild, startRoute: 'home', supportsLite: true,
    nav: [['home', 'Memories', 'grid'], ['messages', 'Chats', 'message'], ['files', 'Files', 'folder'], ['search', 'Search', 'search'], ['profile', 'You', 'settings']],
    navActive: (r) => (r === 'import' ? 'profile' : r),
    title: (r) => ({ home: 'Memories · ', messages: 'Chats · ', files: 'Files · ', file: 'Files · ', search: 'Search · ', friends: 'Friends · ', profile: 'You · ', import: 'Import · ' }[r] ?? ''),
    navActiveExtra: { file: 'files', friends: 'profile' },
    importedToast: (ix) => `Imported ${ix.stats.memories.toLocaleString()} memories and ${ix.stats.messages.toLocaleString()} messages.`,
    afterImport: (ix) => (ix.filesOnly ? 'files' : 'profile'),
    card: (ix) => (ix.filesOnly ? `${fmtNum(ix.stats.files)} files (open Files to browse)` : `${fmtNum(ix.stats.memories)} memories · ${fmtNum(ix.stats.threads)} chats · ${fmtNum(ix.stats.friends)} friends`),
    sample(ix) {
      const out = [];
      for (const it of ix.memories) { const m = it.media && it.media.find((x) => x.path); if (m) out.push(m.path); if (out.length >= 40) break; }
      return out;
    },
    async route(name, parts, query, ctx, actions) {
      switch (name) {
        case 'home': return sc.homeView(ctx, query);
        case 'search': return sc.searchView(ctx);
        case 'friends': return sc.friendsView(ctx);
        case 'files': return filesView(ctx, query);
        case 'file': return fileView(ctx, query);
        case 'messages': return parts[1] ? sc.threadView(ctx, parts[1], query) : sc.messagesView(ctx);
        case 'profile': return sc.profileView(ctx);
        case 'import': return sc.importView(ctx, actions);
        default: return null;
      }
    },
  },
  wa: {
    id: 'wa', name: 'WhatsApp', kind: 'WhatsApp chat export (ZIP or .txt, one per chat)', accent: '#25d366',
    build: waBuild, startRoute: 'messages', namespaceParts: true,
    nav: [['messages', 'Chats', 'message'], ['media', 'Media', 'grid'], ['search', 'Search', 'search'], ['profile', 'Stats', 'user']],
    navActive: (r) => (r === 'import' ? 'profile' : r),
    title: (r) => ({ messages: 'Chats · ', media: 'Media · ', search: 'Search · ', profile: 'Stats · ', import: 'Import · ' }[r] ?? ''),
    importedToast: (ix) => `Imported ${ix.stats.threads.toLocaleString()} chats and ${ix.stats.messages.toLocaleString()} messages.`,
    afterImport: 'messages',
    card: (ix) => `${fmtNum(ix.stats.threads)} chats · ${fmtNum(ix.stats.messages)} messages · ${fmtNum(ix.stats.media)} photos/videos`,
    sample(ix) {
      const out = [];
      for (const it of ix.gallery) { const m = it.media[0]; if (m && m.path) out.push(m.path); if (out.length >= 40) break; }
      return out;
    },
    async route(name, parts, query, ctx, actions) {
      switch (name) {
        case 'messages': return parts[1] ? wa.threadView(ctx, parts[1], query) : wa.messagesView(ctx);
        case 'media': return wa.mediaView(ctx, query);
        case 'search': return wa.searchView(ctx);
        case 'profile': return wa.profileView(ctx);
        case 'import': return wa.importView(ctx, actions);
        default: return null;
      }
    },
  },
};

// Platforms that are planned but not built yet (shown as "coming soon" on the hub). Currently none.
export const COMING_SOON = [];
export const platformIds = () => Object.keys(PLATFORMS);
