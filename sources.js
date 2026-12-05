// sources.js — uniform "archive source" interface over ZIP files, folders, loose files and Drive.
// Every source exposes:  kind, label, async list() -> [{path,size,mtime}],  async getBlob(path) -> Blob
// Nothing here copies the archive; blobs are produced on demand from the original files.

import { BlobReader, readZipDirectory, readZipEntry } from './zip.js';
import { normPath, mimeFor, UserError } from './util.js';

const junk = (p) => /(^|\/)__MACOSX\//.test(p) || /(^|\/)\.DS_Store$/.test(p);

export class ZipSource {
  constructor(reader, label, entries) {
    this.kind = 'zip'; this.reader = reader; this.label = label;
    this.map = new Map();
    for (const e of entries) {
      const p = normPath(e.path);
      if (!p || junk(p) || this.map.has(p)) continue;
      this.map.set(p, e);
    }
  }
  static async open(reader, label) {
    return new ZipSource(reader, label, await readZipDirectory(reader));
  }
  static async fromFile(file) { return ZipSource.open(new BlobReader(file), file.name); }
  async list() { return [...this.map].map(([path, e]) => ({ path, size: e.usize, mtime: e.mtime })); }
  async getBlob(path) {
    const e = this.map.get(path);
    if (!e) throw new UserError('missing', 'File not found in archive.');
    return readZipEntry(this.reader, e);
  }
}

export class FolderSource {
  constructor(dirHandle) { this.kind = 'folder'; this.label = dirHandle.name; this.dir = dirHandle; this.handles = new Map(); }
  async list(onProgress) {
    const out = [];
    const walk = async (dir, prefix) => {
      for await (const [name, handle] of dir.entries()) {
        const p = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') await walk(handle, p);
        else if (!junk(p)) { this.handles.set(p, handle); out.push({ path: p, size: null, mtime: null }); if (onProgress && out.length % 200 === 0) onProgress(out.length); }
      }
    };
    await walk(this.dir, '');
    return out;
  }
  async getBlob(path) {
    const h = this.handles.get(path);
    if (!h) throw new UserError('missing', 'File not found in folder.');
    const f = await h.getFile();
    return f.type ? f : f.slice(0, f.size, mimeFor(path));
  }
}

// Files chosen with <input webkitdirectory> (folder) or multi-select (loose files).
export class FileListSource {
  constructor(files, mode) {
    this.kind = mode === 'folder' ? 'folder-input' : 'files';
    this.mode = mode;
    this.files = new Map();
    this.duplicates = 0;
    for (const f of files) {
      const p = normPath(mode === 'folder' && f.webkitRelativePath ? f.webkitRelativePath : f.name);
      if (junk(p)) continue;
      if (this.files.has(p)) { this.duplicates++; continue; }
      this.files.set(p, f);
    }
    this.label = mode === 'folder' ? (files[0]?.webkitRelativePath || '').split('/')[0] || 'Selected folder' : `${this.files.size} selected files`;
  }
  async list() { return [...this.files].map(([path, f]) => ({ path, size: f.size, mtime: f.lastModified || null })); }
  async getBlob(path) {
    const f = this.files.get(path);
    if (!f) throw new UserError('missing', 'File not found in selection.');
    return f.type ? f : f.slice(0, f.size, mimeFor(path));
  }
}

// Several sources (e.g. Instagram's multi-part ZIP exports) presented as one archive.
export class CompositeSource {
  constructor(parts) {
    this.parts = parts; this.kind = parts.length === 1 ? parts[0].kind : 'multi';
    this.label = parts.length === 1 ? parts[0].label : `${parts.length} parts`;
    this.owner = new Map(); this.real = new Map(); this.duplicates = 0; this.baseMap = null;
    // Some exports (WhatsApp) reuse the same file names in every ZIP. When `namespace` is on, each part's files
    // live under a folder named after the part, so nothing collides.
    this.ns = !!CompositeSource.namespace;
  }
  get hasLoose() { return this.parts.some((p) => p.kind === 'files' || p.kind === 'drive-file'); }
  async list(onProgress) {
    const out = [];
    this.owner.clear(); this.real.clear(); this.baseMap = null; this.duplicates = 0;
    const used = new Set();
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      let prefix = '';
      if (this.ns) {
        prefix = String(part.label || `part${i + 1}`).replace(/\.zip$/i, '').replace(/[\\/]+/g, '_');
        while (used.has(prefix)) prefix += `~${i}`;
        used.add(prefix); prefix += '/';
      }
      for (const e of await part.list(onProgress)) {
        const path = prefix + e.path;
        if (this.owner.has(path)) { this.duplicates++; continue; }
        this.owner.set(path, part); if (prefix) this.real.set(path, e.path);
        out.push(prefix ? { ...e, path } : e);
      }
    }
    return out;
  }
  // When an archive is reconnected from a differently-rooted copy (e.g. extracted folder vs ZIP),
  // find the entry whose path shares the longest suffix with the stored path.
  fallback(path) {
    if (!this.baseMap) {
      this.baseMap = new Map();
      for (const p of this.owner.keys()) { const b = p.slice(p.lastIndexOf('/') + 1).toLowerCase(); let l = this.baseMap.get(b); if (!l) this.baseMap.set(b, (l = [])); l.push(p); }
    }
    const cands = this.baseMap.get(path.slice(path.lastIndexOf('/') + 1).toLowerCase());
    if (!cands) return null;
    const segs = path.toLowerCase().split('/').reverse();
    let best = null, bestScore = -1;
    for (const c of cands) {
      const cs = c.toLowerCase().split('/').reverse(); let k = 0;
      while (k < segs.length && k < cs.length && segs[k] === cs[k]) k++;
      if (k > bestScore) { best = c; bestScore = k; }
    }
    return best;
  }
  has(path) { return this.owner.has(path) || !!this.fallback(path); }
  async getBlob(path) {
    let real = path, part = this.owner.get(path);
    if (!part) { real = this.fallback(path); part = real && this.owner.get(real); }
    if (!part) throw new UserError('missing', 'File not found in archive.');
    return part.getBlob(this.real.get(real) ?? real);
  }
}
CompositeSource.namespace = false;

// Google Drive: ranged reads over the official Drive API (read-only, token supplied by drive.js).
export class DriveReader {
  constructor(file, getToken) { this.file = file; this.size = file.size; this.getToken = getToken; }
  async readBlob(start, end) {
    if (end <= start) return new Blob([]);
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(this.file.id)}?alt=media&supportsAllDrives=true`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${await this.getToken(attempt > 0)}`, Range: `bytes=${start}-${end - 1}` } });
      if (res.status === 401 && attempt === 0) continue;
      if (res.status === 206) return res.blob();
      if (res.status === 200) return (await res.blob()).slice(start, end);
      if (res.status === 403 || res.status === 404) throw new UserError('drive-denied', 'Google Drive denied access to this file. Pick it again from the Drive picker.');
      throw new UserError('drive-error', `Google Drive returned an error (${res.status}).`);
    }
    throw new UserError('drive-auth', 'Google sign-in expired. Reconnect to Google Drive.');
  }
}

export class DriveFileSource {
  constructor(file, getToken) { this.kind = 'drive-file'; this.file = file; this.label = file.name; this.getToken = getToken; this.reader = new DriveReader(file, getToken); }
  async list() { return [{ path: this.file.name, size: this.file.size, mtime: null }]; }
  async getBlob() {
    const b = await this.reader.readBlob(0, this.file.size);
    return b.slice(0, b.size, mimeFor(this.file.name));
  }
}
