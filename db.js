// db.js — IndexedDB storage for each platform's *index* (metadata) and small thumbnails.
// Original photos/videos are never copied here; only parsed metadata and ~320px preview thumbnails.
// One database holds every platform. Instagram keeps its original un-prefixed keys (so data imported
// before the hub existed is still there); every other platform's keys start with "<id>:" (e.g. "sc:").

const DB_NAME = 'instavault';
let dbp = null;

export const PREFIXES = { ig: '', sc: 'sc:', wa: 'wa:' };
let cur = 'ig';
export const use = (p) => { if (p in PREFIXES) cur = p; };
const pre = (p) => PREFIXES[p] ?? `${p}:`;
const OTHER = /^[a-z]{2,}:/;           // any key that carries a platform prefix
const belongs = (key, p) => (pre(p) ? String(key).startsWith(pre(p)) : !OTHER.test(String(key)));

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('kv');
        d.createObjectStore('threads', { keyPath: 'id' });
        d.createObjectStore('thumbs');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbp = null; reject(req.error); };
    });
  }
  return dbp;
}

async function run(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    const r = fn(t);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
  });
}

export const kvGet = (k, p = cur) => run('kv', 'readonly', (t) => t.objectStore('kv').get(pre(p) + k));
export const kvSet = (k, v, p = cur) => run('kv', 'readwrite', (t) => t.objectStore('kv').put(v, pre(p) + k));
export const kvDel = (k, p = cur) => run('kv', 'readwrite', (t) => t.objectStore('kv').delete(pre(p) + k));

export function putThreads(list, p = cur) {
  return run('threads', 'readwrite', (t) => { const s = t.objectStore('threads'); for (const x of list) s.put({ ...x, id: pre(p) + x.id }); });
}
export async function getThread(id, p = cur) {
  const v = await run('threads', 'readonly', (t) => t.objectStore('threads').get(pre(p) + id));
  return v ? { ...v, id } : v;
}

export async function eachThread(cb, p = cur) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction('threads', 'readonly');
    const req = t.objectStore('threads').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if (belongs(c.key, p)) {
        const v = { ...c.value, id: String(c.value.id).slice(pre(p).length) };
        if (cb(v) === false) return; // stop early
      }
      c.continue();
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export const getThumbBlob = (key, p = cur) => run('thumbs', 'readonly', (t) => t.objectStore('thumbs').get(pre(p) + key));
export const putThumbBlob = (key, blob, p = cur) => run('thumbs', 'readwrite', (t) => t.objectStore('thumbs').put(blob, pre(p) + key));

// Remove one platform's data (index, chats, marks, thumbnails) and leave the others untouched.
export async function clearPlatform(p = cur) {
  await run(['kv', 'threads', 'thumbs'], 'readwrite', (t) => {
    for (const name of ['kv', 'threads', 'thumbs']) {
      const store = t.objectStore(name);
      const req = store.openKeyCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return; if (belongs(c.key, p)) store.delete(c.key); c.continue(); };
    }
  });
}
export const clearEverything = clearPlatform;

export async function storageEstimate() {
  try { return await navigator.storage?.estimate?.(); } catch { return null; }
}
