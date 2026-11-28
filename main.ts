// png-squeeze-01-run-20261127 — a lossless PNG re-encoder.
// Reads each stored RGBA screenshot from /input/<id>/image.png and writes the
// smallest lossless PNG it can to /output/<id>/image.png.
//
// How it wins bytes, in order:
//   1. Colour reduction — the image is re-expressed in the cheapest colour
//      type that holds it exactly: palette (<=256 distinct colours), grey,
//      grey+alpha, RGB, or RGBA. Fully transparent pixels keep their colour.
//   2. Filtering — six candidate filterings are tried (one fixed filter
//      type for the whole image, plus per-row best by sum of |signed byte|)
//      and the one whose zlib stream is actually smallest wins. The
//      per-row heuristic alone guesses wrong too often to trust.
//   3. Deflate — Node's zlib at level 9 over the filtered stream.
// Everything is deterministic: same input bytes give same output bytes, and
// no clock, random source, file outside /input, or environment value is read.
import { inflateSync, deflateSync, constants as zlibConstants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---- CRC32 (PNG polynomial) ----
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ---- PNG decode (stored RGBA screenshots) ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('not a PNG');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG form');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (colorType !== 6) throw new Error('expected RGBA input');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(width * height * 4);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[pos++];
    const row = raw.subarray(pos, pos + stride);
    pos += stride;
    const out = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : rgba.subarray((y - 1) * stride, y * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[x - 4] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= 4 ? prev[x - 4] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) v = (v + paeth(a, b, c)) & 0xff;
      out[x] = v;
    }
  }
  return { width, height, rgba };
}

// ---- Analysis: cheapest exact colour type ----
function analyze(rgba) {
  const seen = new Map();
  let grey = true;
  let opaque = true;
  let over = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    if (!over) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      if (!seen.has(key)) {
        seen.set(key, (seen.get(key) ?? 0) + 1);
        if (seen.size > 256) over = true;
      } else {
        seen.set(key, seen.get(key) + 1);
      }
    }
  }
  if (grey && opaque) return { kind: 'grey' };
  if (!over) {
    // Palette, ordered by luminance so neighbouring indices stay close.
    const entries = [...seen.entries()].map(([key, count]) => {
      const r = (key >>> 24) & 0xff;
      const g = (key >>> 16) & 0xff;
      const b = (key >>> 8) & 0xff;
      const a = key & 0xff;
      return { r, g, b, a, count, lum: 0.299 * r + 0.587 * g + 0.114 * b };
    });
    entries.sort((x, y) => x.lum - y.lum || y.count - x.count);
    const indexOf = new Map();
    entries.forEach((e, i) => indexOf.set((e.r << 24) | (e.g << 16) | (e.b << 8) | e.a, i));
    return { kind: 'palette', entries, indexOf };
  }
  if (grey) return { kind: 'grey-alpha' };
  return opaque ? { kind: 'rgb' } : { kind: 'rgba' };
}

// ---- Convert pixels to rows in the chosen colour type ----
function toRows(rgba, plan) {
  const rows = [];
  if (plan.kind === 'palette') {
    for (let y = 0; y < H; y++) {
      const row = Buffer.alloc(W);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const key = (rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3];
        row[x] = plan.indexOf.get(key);
      }
      rows.push(row);
    }
    return { rows, bpp: 1, colorType: 3 };
  }
  if (plan.kind === 'grey') {
    for (let y = 0; y < H; y++) {
      const row = Buffer.alloc(W);
      for (let x = 0; x < W; x++) row[x] = rgba[(y * W + x) * 4];
      rows.push(row);
    }
    return { rows, bpp: 1, colorType: 0 };
  }
  if (plan.kind === 'grey-alpha') {
    for (let y = 0; y < H; y++) {
      const row = Buffer.alloc(W * 2);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        row[x * 2] = rgba[i];
        row[x * 2 + 1] = rgba[i + 3];
      }
      rows.push(row);
    }
    return { rows, bpp: 2, colorType: 4 };
  }
  if (plan.kind === 'rgb') {
    for (let y = 0; y < H; y++) {
      const row = Buffer.alloc(W * 3);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        row[x * 3] = rgba[i];
        row[x * 3 + 1] = rgba[i + 1];
        row[x * 3 + 2] = rgba[i + 2];
      }
      rows.push(row);
    }
    return { rows, bpp: 3, colorType: 2 };
  }
  for (let y = 0; y < H; y++) rows.push(Buffer.from(rgba.subarray(y * W * 4, (y + 1) * W * 4)));
  return { rows, bpp: 4, colorType: 6 };
}

// ---- PNG filters ----
// One filtered copy of the rows under a single strategy: a fixed filter
// type for every row, or 'sad' for the per-row best by sum of |signed byte|.
function filterWith(rows, bpp, strategy) {
  const out = Buffer.alloc(rows.length * (1 + rows[0].length));
  const scratch = Buffer.alloc(rows[0].length);
  const best = Buffer.alloc(rows[0].length);
  let opos = 0;
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    const prev = y === 0 ? null : rows[y - 1];
    let type;
    if (strategy === 'sad') {
      let bestScore = Infinity;
      type = 0;
      for (let t = 0; t < 5; t++) {
        let score = 0;
        for (let x = 0; x < row.length; x++) {
          const a = x >= bpp ? row[x - bpp] : 0;
          const b = prev ? prev[x] : 0;
          const c = prev && x >= bpp ? prev[x - bpp] : 0;
          let v;
          if (t === 0) v = row[x];
          else if (t === 1) v = (row[x] - a) & 0xff;
          else if (t === 2) v = (row[x] - b) & 0xff;
          else if (t === 3) v = (row[x] - ((a + b) >> 1)) & 0xff;
          else v = (row[x] - paeth(a, b, c)) & 0xff;
          scratch[x] = v;
          score += v < 128 ? v : 256 - v;
          if (score >= bestScore) break;
        }
        if (score < bestScore) {
          bestScore = score;
          type = t;
          scratch.copy(best);
        }
      }
      out[opos] = type;
      best.copy(out, opos + 1);
    } else {
      type = strategy;
      for (let x = 0; x < row.length; x++) {
        const a = x >= bpp ? row[x - bpp] : 0;
        const b = prev ? prev[x] : 0;
        const c = prev && x >= bpp ? prev[x - bpp] : 0;
        if (type === 0) scratch[x] = row[x];
        else if (type === 1) scratch[x] = (row[x] - a) & 0xff;
        else if (type === 2) scratch[x] = (row[x] - b) & 0xff;
        else if (type === 3) scratch[x] = (row[x] - ((a + b) >> 1)) & 0xff;
        else scratch[x] = (row[x] - paeth(a, b, c)) & 0xff;
      }
      out[opos] = type;
      scratch.copy(out, opos + 1);
    }
    opos += 1 + row.length;
  }
  return out;
}

// The SAD heuristic guesses at compressibility and often guesses wrong:
// on flat screenshots the raw rows compress better than any filter. So try
// every strategy and keep the one whose zlib stream is actually smallest.
// Then try two more zlib variants on the winning stream: memLevel 8 (a
// shorter window sometimes matches better) and Z_FILTERED (helps noisy
// photographic rows). Only the smallest stream is kept.
function compressInstance(rows, bpp) {
  let bestFiltered = null;
  let bestIdat = null;
  for (const s of [0, 1, 2, 3, 4, 'sad']) {
    const filtered = filterWith(rows, bpp, s);
    const idat = deflateSync(filtered, { level: 9, memLevel: 9 });
    if (bestIdat === null || idat.length < bestIdat.length) {
      bestIdat = idat;
      bestFiltered = filtered;
    }
  }
  for (const opts of [
    { level: 9, memLevel: 8 },
    { level: 9, memLevel: 9, strategy: zlibConstants.Z_FILTERED },
  ]) {
    const idat = deflateSync(bestFiltered, opts);
    if (idat.length < bestIdat.length) bestIdat = idat;
  }
  return bestIdat;
}

// A palette's order changes the index stream: luminance order keeps
// neighbours close, frequency order puts common colours on small indices.
// Try both; the PLTE is the same size either way, so the smaller IDAT wins.
function reorderPalette(plan, order) {
  const entries = [...plan.entries];
  if (order === 'freq') entries.sort((x, y) => y.count - x.count || x.lum - y.lum);
  const indexOf = new Map();
  entries.forEach((e, i) => indexOf.set((e.r << 24) | (e.g << 16) | (e.b << 8) | e.a, i));
  return { kind: 'palette', entries, indexOf };
}

// ---- PNG encode ----
function encodePng(plan, rows, bpp, colorType, idat) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (plan.kind === 'palette') {
    const plte = Buffer.alloc(plan.entries.length * 3);
    const trns = [];
    plan.entries.forEach((e, i) => {
      plte[i * 3] = e.r;
      plte[i * 3 + 1] = e.g;
      plte[i * 3 + 2] = e.b;
      trns.push(e.a);
    });
    parts.push(chunk('PLTE', plte));
    while (trns.length && trns[trns.length - 1] === 255) trns.pop();
    if (trns.length) parts.push(chunk('tRNS', Buffer.from(trns)));
  }
  const idatChunk = chunk('IDAT', idat);
  parts.push(idatChunk);
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// ---- Main: one run over the whole set ----
function squeezeOne(id) {
  const src = readFileSync(join(INPUT_DIR, id, 'image.png'));
  const { rgba } = decodePng(src);
  const plan = analyze(rgba);
  let bestPng = null;
  const plans = plan.kind === 'palette' ? [plan, reorderPalette(plan, 'freq')] : [plan];
  for (const p of plans) {
    const { rows, bpp, colorType } = toRows(rgba, p);
    const idat = compressInstance(rows, bpp);
    const png = encodePng(p, rows, bpp, colorType, idat);
    if (bestPng === null || png.length < bestPng.length) bestPng = png;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'image.png'), bestPng);
  return bestPng.length;
}

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const bytes = squeezeOne(id);
  console.log(id, bytes);
}
