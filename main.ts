// png-squeeze-01: squeeze 1280x720 RGBA screenshots into the smallest PNG.
//
// One program answers all 8 instances of a set in one run. Each input is a
// stored PNG (colour type 6, every row unfiltered, zlib in stored blocks, so
// about 3.7 MB). The program writes the same image again as a PNG,
// losslessly, in as few bytes as it can: every pixel's red, green, blue and
// alpha decode exactly as they are, a fully transparent pixel's colour too.
//
// How it squeezes, in order of how much each step saves:
//   1. Colour-type reduction. The generator draws four themes in turn: flat
//      colours (at most 256), rich colour, a capture on a transparent
//      background, and grey. So most images are not really RGBA: a grey
//      image becomes colour type 0 (1 byte a pixel), a flat one becomes a
//      palette (type 3, 1 byte a pixel plus a small PLTE and a tRNS when
//      any entry is transparent), an opaque rich one becomes RGB (type 2,
//      3 bytes a pixel). Only a rich image with real transparency stays
//      RGBA. A grey image with transparency becomes grey+alpha (type 4).
//   2. Per-row filter choice. For every row, all five PNG filters are
//      tried (None, Sub, Up, Average, Paeth) and the one whose filtered
//      bytes sum to the smallest absolute total wins — the standard proxy
//      for how well the row will deflate. A flat image's rows filter to
//      almost all zeroes; a photo-like patch picks Paeth or Up.
//   3. Deflate at level 9 (Node's zlib, C speed) over the filtered rows.
//
// The program is deterministic: no clock, no randomness, no environment,
// no file outside /input and /bot. It reads /input/<id>/image.png and
// writes /output/<id>/image.png for each of the set's ids. Node 22,
// standard library only.

import { inflateSync, deflateSync } from "node:zlib";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const I = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const O = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// ---- CRC-32 (ISO 3309, PNG's) ---------------------------------------------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = (CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)) | 0;
  return (c ^ -1) >>> 0;
}

// ---- PNG reading ------------------------------------------------------------
const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function readChunks(buf) {
  for (let i = 0; i < 8; i++) if (buf[i] !== SIGNATURE[i]) throw new Error("not a PNG");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const chunks = [];
  let at = 8;
  while (at + 8 <= buf.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(buf[at + 4], buf[at + 5], buf[at + 6], buf[at + 7]);
    const data = buf.subarray(at + 8, at + 8 + len);
    chunks.push([type, data]);
    at += 12 + len;
    if (type === "IEND") break;
  }
  return chunks;
}

// Decode a stored (unfiltered, colour type 6) PNG to RGBA pixels.
function decodeStoredPng(buf) {
  const chunks = readChunks(buf);
  let width = 0, height = 0, colourType = 6, bitDepth = 8;
  const idat = [];
  for (const [type, data] of chunks) {
    if (type === "IHDR") {
      const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = v.getUint32(0);
      height = v.getUint32(4);
      bitDepth = data[8];
      colourType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    }
  }
  if (bitDepth !== 8 || colourType !== 6) throw new Error(`unsupported input: bitDepth ${bitDepth}, colourType ${colourType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = new Uint8Array(width * height * 4);
  // The input rows are unfiltered (filter byte 0), so copy them straight out.
  for (let y = 0; y < height; y++) {
    const src = y * (stride + 1);
    if (raw[src] !== 0) throw new Error(`input row ${y} is filtered (${raw[src]}), expected stored`);
    rgba.set(raw.subarray(src + 1, src + 1 + stride), y * stride);
  }
  return { width, height, rgba };
}

// ---- PNG filters ------------------------------------------------------------
// Each filter writes into `out` (same length as `row`) from `row`, using
// `prev` (the previous row's raw samples, or zeros for the first row).
// bpp is bytes per pixel of the colour type being written.

function filterNone(row, prev, bpp, out) {
  out.set(row);
}
function filterSub(row, prev, bpp, out) {
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    out[i] = (row[i] - left) & 0xff;
  }
}
function filterUp(row, prev, bpp, out) {
  for (let i = 0; i < row.length; i++) out[i] = (row[i] - prev[i]) & 0xff;
}
function filterAvg(row, prev, bpp, out) {
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    out[i] = (row[i] - ((left + prev[i]) >> 1)) & 0xff;
  }
}
function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function filterPaeth(row, prev, bpp, out) {
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const upLeft = i >= bpp ? prev[i - bpp] : 0;
    out[i] = (row[i] - paethPredictor(left, prev[i], upLeft)) & 0xff;
  }
}
const FILTERS = [filterNone, filterSub, filterUp, filterAvg, filterPaeth];

// Score a filtered row by the sum of its bytes' absolute values, read as
// signed. Small means the row will deflate small.
function scoreFiltered(f) {
  let s = 0;
  for (let i = 0; i < f.length; i++) {
    const v = f[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

// ---- PNG writing ------------------------------------------------------------
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

function ihdr(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---- colour analysis + conversion -------------------------------------------
function analyse(rgba, width, height) {
  const n = width * height;
  let allGrey = true;
  let allOpaque = true;
  const seen = new Map();
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (r !== g || g !== b) allGrey = false;
    if (a !== 255) allOpaque = false;
    if (seen.size <= 256) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    if (!allGrey && !allOpaque && seen.size > 256) break;
  }
  // The one fully transparent value (grey or RGB) the image may key by
  // tRNS instead of an alpha channel: every pixel opaque or that exact
  // value at alpha 0, and no opaque pixel of the same value.
  let trnsKey = -1, trnsKeyOk = true;
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 255) continue;
    if (a !== 0) { trnsKeyOk = false; break; }
    const v = allGrey ? rgba[i * 4] : (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    if (trnsKey === -1) trnsKey = v;
    else if (trnsKey !== v) { trnsKeyOk = false; break; }
  }
  if (trnsKeyOk && trnsKey !== -1) {
    for (let i = 0; i < n; i++) {
      if (rgba[i * 4 + 3] !== 255) continue;
      const v = allGrey ? rgba[i * 4] : (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
      if (v === trnsKey) { trnsKeyOk = false; break; }
    }
  }
  if (!trnsKeyOk) trnsKey = -1;
  return { allGrey, allOpaque, paletteSize: seen.size, palette: seen, trnsKey };
}

// Convert RGBA pixels to the chosen colour type's raw samples, one row at a
// time (so the whole image is never held twice). Returns the colour type,
// bytes per pixel, and the PLTE / tRNS chunks when the type needs them.
function convert(rgba, width, height, info) {
  const { allGrey, allOpaque, paletteSize, palette, trnsKey } = info;
  const n = width * height;
  let colourType, bpp, plte = null, trns = null;
  let samples;
  // One transparent value, everything else opaque: key it by tRNS and drop
  // the alpha channel entirely (type 0 for grey, type 2 for colour).
  if (trnsKey !== -1) {
    if (allGrey) {
      colourType = 0; bpp = 1;
      samples = new Uint8Array(n);
      for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
      trns = new Uint8Array(2);
      trns[0] = 0; trns[1] = trnsKey & 0xff;
    } else {
      colourType = 2; bpp = 3;
      samples = new Uint8Array(n * 3);
      for (let i = 0; i < n; i++) {
        samples[i * 3] = rgba[i * 4];
        samples[i * 3 + 1] = rgba[i * 4 + 1];
        samples[i * 3 + 2] = rgba[i * 4 + 2];
      }
      trns = new Uint8Array(6);
      trns[0] = 0; trns[1] = (trnsKey >>> 16) & 0xff;
      trns[2] = 0; trns[3] = (trnsKey >>> 8) & 0xff;
      trns[4] = 0; trns[5] = trnsKey & 0xff;
    }
    return { colourType, bpp, samples, plte, trns };
  }
  if (allGrey && allOpaque) {
    // Grey, 1 byte a pixel.
    colourType = 0; bpp = 1;
    samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
  } else if (allGrey) {
    // Grey + alpha, 2 bytes a pixel.
    colourType = 4; bpp = 2;
    samples = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) {
      samples[i * 2] = rgba[i * 4];
      samples[i * 2 + 1] = rgba[i * 4 + 3];
    }
  } else if (paletteSize <= 256) {
    // Palette, 1 byte a pixel. Entries are ordered by frequency (most
    // common first, so the smallest indices — and the smallest filtered
    // bytes — go to the colours the image uses most). The palette holds the
    // RGB of each colour; tRNS holds the alpha of each entry (only when
    // some entry is not opaque).
    colourType = 3; bpp = 1;
    const entries = [...palette.entries()].sort((a, b) => b[1] - a[1]);
    const indexOf = new Map(entries.map(([key], idx) => [key, idx]));
    samples = new Uint8Array(n);
    plte = new Uint8Array(paletteSize * 3);
    trns = new Uint8Array(paletteSize);
    let needTrns = false;
    entries.forEach(([key,], idx) => {
      plte[idx * 3] = (key >>> 24) & 0xff;
      plte[idx * 3 + 1] = (key >>> 16) & 0xff;
      plte[idx * 3 + 2] = (key >>> 8) & 0xff;
      trns[idx] = key & 0xff;
      if ((key & 0xff) !== 255) needTrns = true;
    });
    if (!needTrns) trns = null;
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
      samples[i] = indexOf.get(key);
    }
  } else if (allOpaque) {
    // RGB, 3 bytes a pixel.
    colourType = 2; bpp = 3;
    samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
  } else {
    // RGBA, 4 bytes a pixel.
    colourType = 6; bpp = 4;
    samples = rgba;
  }
  return { colourType, bpp, samples, plte, trns };
}

// ---- encode one image -------------------------------------------------------
// Tries several filter strategies and keeps the smallest by actual deflate
// size: per-row minimum-sum (the PNG spec's heuristic), and each row one
// fixed filter (Paeth, Up, Sub). A fixed filter often wins on smooth images
// because the deflate dictionary works better when every row is filtered
// the same way; the minimum-sum heuristic wins on busy ones. The scale
// compressor screens the same way (without brute force) and keeps its
// smallest; this does the same, at zlib level 9.
function encode(rgba, width, height) {
  const info = analyse(rgba, width, height);
  const { colourType, bpp, samples, plte, trns } = convert(rgba, width, height, info);
  const stride = width * bpp;
  const filtered = (strategy) => {
    const raw = new Uint8Array(height * (stride + 1));
    const scratch = new Uint8Array(stride);
    const best = new Uint8Array(stride);
    const prev = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
      const row = samples.subarray(y * stride, (y + 1) * stride);
      let f = 0;
      if (strategy === "minsum") {
        let bestScore = Infinity;
        for (let k = 0; k < 5; k++) {
          FILTERS[k](row, prev, bpp, scratch);
          const s = scoreFiltered(scratch);
          if (s < bestScore) { bestScore = s; f = k; best.set(scratch); }
        }
      } else if (strategy === "paeth") {
        f = 4;
        FILTERS[4](row, prev, bpp, best);
      } else if (strategy === "up") {
        f = 2;
        FILTERS[2](row, prev, bpp, best);
      } else if (strategy === "sub") {
        f = 1;
        FILTERS[1](row, prev, bpp, best);
      }
      const at = y * (stride + 1);
      raw[at] = f;
      raw.set(best, at + 1);
      prev.set(row);
    }
    return raw;
  };
  let bestIdat = null;
  for (const strategy of ["minsum", "paeth", "up", "sub"]) {
    const idat = deflateSync(filtered(strategy), { level: 9 });
    if (!bestIdat || idat.length < bestIdat.length) bestIdat = idat;
  }
  const parts = [SIGNATURE, chunk("IHDR", ihdr(width, height, colourType))];
  if (plte) parts.push(chunk("PLTE", plte));
  if (trns) parts.push(chunk("tRNS", trns));
  parts.push(chunk("IDAT", bestIdat));
  parts.push(chunk("IEND", new Uint8Array(0)));
  return concat(parts);
}

// ---- main -------------------------------------------------------------------
for (const id of readdirSync(I).sort()) {
  const input = join(I, id, "image.png");
  const { width, height, rgba } = decodeStoredPng(new Uint8Array(readFileSync(input)));
  const out = encode(rgba, width, height);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, "image.png"), out);
}
