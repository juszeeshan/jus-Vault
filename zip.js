// zip.js — a small, lazy ZIP reader.
// It reads only the central directory up front (a few hundred KB even for huge exports) and then
// slices individual entries out of the original Blob on demand, so multi-GB archives are never
// loaded into memory. Supports ZIP64, "stored" and "deflate" entries (via DecompressionStream).

import { UserError, mimeFor } from './util.js';

const SIG_EOCD = 0x06054b50, SIG_EOCD64 = 0x06064b50, SIG_LOC64 = 0x07064b50, SIG_CEN = 0x02014b50, SIG_LOC = 0x04034b50;

export function deflateSupported() {
  try { new DecompressionStream('deflate-raw'); return true; } catch { return false; }
}

// A reader exposes: size (number) and readBlob(start, end) -> Promise<Blob>.
export class BlobReader {
  constructor(blob) { this.blob = blob; this.size = blob.size; }
  async readBlob(start, end) { return this.blob.slice(start, end); }
}

const u64 = (dv, o) => Number(dv.getBigUint64(o, true));

export async function readZipDirectory(reader) {
  const size = reader.size;
  if (size < 22) throw new UserError('not-zip', 'This file is too small to be a ZIP archive.');
  const tailLen = Math.min(size, 65557);
  const tail = new DataView(await (await reader.readBlob(size - tailLen, size)).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new UserError('not-zip', 'This does not look like a valid ZIP file (end-of-archive marker not found). Incomplete downloads cause this.');

  let total = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOff = tail.getUint32(eocd + 16, true);

  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== SIG_LOC64) throw new UserError('bad-zip', 'ZIP64 directory could not be located.');
    const off64 = u64(tail, loc + 8);
    const b = new DataView(await (await reader.readBlob(off64, off64 + 56)).arrayBuffer());
    if (b.getUint32(0, true) !== SIG_EOCD64) throw new UserError('bad-zip', 'ZIP64 directory is corrupt.');
    total = u64(b, 32); cdSize = u64(b, 40); cdOff = u64(b, 48);
  }

  const cd = new DataView(await (await reader.readBlob(cdOff, cdOff + cdSize)).arrayBuffer());
  const dec = new TextDecoder('utf-8');
  const entries = [];
  let p = 0;
  while (p + 46 <= cd.byteLength && cd.getUint32(p, true) === SIG_CEN) {
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    const dosTime = cd.getUint16(p + 12, true);
    const dosDate = cd.getUint16(p + 14, true);
    let csize = cd.getUint32(p + 20, true);
    let usize = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));

    let q = p + 46 + nameLen;
    const qEnd = q + extraLen;
    while (q + 4 <= qEnd) {
      const id = cd.getUint16(q, true), len = cd.getUint16(q + 2, true);
      if (id === 1) {
        let r = q + 4;
        if (usize === 0xffffffff) { usize = u64(cd, r); r += 8; }
        if (csize === 0xffffffff) { csize = u64(cd, r); r += 8; }
        if (offset === 0xffffffff) { offset = u64(cd, r); r += 8; }
      }
      q += 4 + len;
    }
    p = qEnd + commentLen;
    if (name.endsWith('/')) continue; // directory entry
    entries.push({ path: name, method, csize, usize, offset, flags, mtime: dosToMs(dosDate, dosTime) });
  }
  if (!entries.length && total > 0) throw new UserError('bad-zip', 'The ZIP directory could not be read (archive may be corrupt).');
  return entries;
}

function dosToMs(date, time) {
  if (!date) return null;
  const y = ((date >> 9) & 0x7f) + 1980, mo = ((date >> 5) & 0x0f) - 1, d = date & 0x1f;
  const hh = (time >> 11) & 0x1f, mi = (time >> 5) & 0x3f, ss = (time & 0x1f) * 2;
  const t = new Date(y, mo, d, hh, mi, ss).getTime();
  return Number.isFinite(t) ? t : null;
}

export async function readZipEntry(reader, e) {
  if (e.flags & 1) throw new UserError('encrypted', 'This ZIP is password-protected and cannot be read.');
  const lh = new DataView(await (await reader.readBlob(e.offset, e.offset + 30)).arrayBuffer());
  if (lh.getUint32(0, true) !== SIG_LOC) throw new UserError('bad-zip', 'A file inside the ZIP is corrupt or the ZIP is incomplete.');
  const start = e.offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  const raw = await reader.readBlob(start, start + e.csize);
  const type = mimeFor(e.path);
  if (e.method === 0) return new Blob([raw], { type });
  if (e.method === 8) {
    if (!deflateSupported()) throw new UserError('no-deflate', 'This browser cannot decompress ZIP files. Please update Chrome.');
    const out = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    return new Blob([out], { type });
  }
  throw new UserError('unsupported', `Unsupported ZIP compression method (${e.method}).`);
}
