'use strict';
// jsonflat: nested JSON array of objects -> dotted-column CSV, byte scanner edition.
//
// Pass 1 (scanRows) walks the UTF-8 input bytes once. Each leaf becomes a cell record
// (column id, byte range, kind) pointing into the input; no JS string is built for any value.
// Column paths are interned in a byte hash table (FNV-1a over the decoded, dot-joined path),
// so {"a.b":1} and {"a":{"b":1}} meet in one column without ever decoding to UTF-16.
// Pass 2 (writeTable) sorts the column names by UTF-16 units (the only strings made),
// then copies each cell's bytes straight into one output buffer, quoting/doubling as needed.
const fs = require('fs');

// cell kinds
const K_RAW = 0; // number, true, false, or a string with no escape and no comma: copy as is
const K_QSTR = 1; // string with no escape but a comma: copy inside quotes
const K_ESC = 2; // string with escapes: decode, quote if the text holds , " LF CR
const K_ARR = 3; // array, compact and needing no quotes: copy as is
const K_ARRQ = 4; // array that holds " or ,: copy inside quotes, doubling "
const K_ARRW = 5; // array with whitespace between tokens: strip it (and quote if flagged)

// ---------------------------------------------------------------- column interning
let tabSize = 1024;
let tab = new Int32Array(tabSize); // colId + 1, 0 = empty
let colCount = 0;
let colHash = new Int32Array(256);
let colOff = new Int32Array(256);
let colLen = new Int32Array(256);
let arena = Buffer.allocUnsafe(1 << 16);
let arenaUsed = 0;

function growTable() {
  const size = tabSize << 1;
  const t = new Int32Array(size);
  const mask = size - 1;
  for (let id = 0; id < colCount; id++) {
    let i = colHash[id] & mask;
    while (t[i] !== 0) i = (i + 1) & mask;
    t[i] = id + 1;
  }
  tab = t;
  tabSize = size;
}

function addColumn(pb, len, h) {
  if (colCount === colHash.length) {
    const n = colCount << 1;
    const a = new Int32Array(n); a.set(colHash); colHash = a;
    const b = new Int32Array(n); b.set(colOff); colOff = b;
    const c = new Int32Array(n); c.set(colLen); colLen = c;
  }
  if (arenaUsed + len > arena.length) {
    const a = Buffer.allocUnsafe(Math.max(arena.length << 1, arenaUsed + len + 1024));
    arena.copy(a, 0, 0, arenaUsed);
    arena = a;
  }
  for (let i = 0; i < len; i++) arena[arenaUsed + i] = pb[i];
  const id = colCount++;
  colHash[id] = h;
  colOff[id] = arenaUsed;
  colLen[id] = len;
  arenaUsed += len;
  if (colCount * 2 > tabSize) growTable();
  else {
    const mask = tabSize - 1;
    let i = h & mask;
    while (tab[i] !== 0) i = (i + 1) & mask;
    tab[i] = id + 1;
  }
  return id;
}

function columnOf(pb, len, h) {
  const mask = tabSize - 1;
  let i = h & mask;
  for (;;) {
    const e = tab[i];
    if (e === 0) return addColumn(pb, len, h);
    const id = e - 1;
    if (colHash[id] === h && colLen[id] === len) {
      let o = colOff[id];
      let k = 0;
      while (k < len && arena[o + k] === pb[k]) k++;
      if (k === len) return id;
    }
    i = (i + 1) & mask;
  }
}

// ---------------------------------------------------------------- pass 1: scan rows
function hexVal(c) {
  return c <= 57 ? c - 48 : (c | 32) - 87;
}

function scanRows(b, n, cells) {
  const pb = new Uint8Array(n + 64); // current dotted path, decoded UTF-8
  const pathLen = new Int32Array(40);
  const pathHash = new Int32Array(40);
  let cCol = cells.col, cS = cells.s, cE = cells.e, cK = cells.k;
  const rowStart = cells.rowStart;
  let nCells = 0;
  let nRows = 0;
  let pos = 0;
  let c = 0;
  while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
  pos++; // '['
  for (;;) {
    while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
    if (c === 93) break; // ']'
    if (c === 44) { pos++; continue; }
    // c === '{' : a row
    pos++;
    rowStart[nRows++] = nCells;
    let d = 0;
    pathLen[0] = 0;
    pathHash[0] = -2128831035; // FNV offset basis
    while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
    if (c === 125) { pos++; continue; } // {}
    for (;;) {
      // at a key's opening quote
      pos++;
      let q = pathLen[d];
      let h = pathHash[d];
      if (d > 0) { pb[q++] = 46; h = Math.imul(h ^ 46, 16777619); }
      for (;;) {
        c = b[pos++];
        if (c === 34) break;
        if (c !== 92) { pb[q++] = c; h = Math.imul(h ^ c, 16777619); continue; }
        // escape in a key: decode to UTF-8 bytes
        c = b[pos++];
        let cp;
        if (c === 117) {
          cp = (hexVal(b[pos]) << 12) | (hexVal(b[pos + 1]) << 8) | (hexVal(b[pos + 2]) << 4) | hexVal(b[pos + 3]);
          pos += 4;
          if (cp >= 0xd800 && cp < 0xdc00) {
            const lo = (hexVal(b[pos + 2]) << 12) | (hexVal(b[pos + 3]) << 8) | (hexVal(b[pos + 4]) << 4) | hexVal(b[pos + 5]);
            pos += 6;
            cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          }
        } else cp = c === 110 ? 10 : c === 116 ? 9 : c === 114 ? 13 : c === 98 ? 8 : c === 102 ? 12 : c;
        if (cp < 0x80) { pb[q++] = cp; h = Math.imul(h ^ cp, 16777619); }
        else {
          let x;
          if (cp < 0x800) {
            x = 0xc0 | (cp >> 6); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
          } else if (cp < 0x10000) {
            x = 0xe0 | (cp >> 12); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
            x = 0x80 | ((cp >> 6) & 63); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
          } else {
            x = 0xf0 | (cp >> 18); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
            x = 0x80 | ((cp >> 12) & 63); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
            x = 0x80 | ((cp >> 6) & 63); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
          }
          x = 0x80 | (cp & 63); pb[q++] = x; h = Math.imul(h ^ x, 16777619);
        }
      }
      // ':' and the value
      while ((c = b[pos]) !== 58) pos++;
      pos++;
      while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
      if (c === 123) {
        // nested object: descend
        pos++;
        while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
        if (c !== 125) {
          d++;
          pathLen[d] = q;
          pathHash[d] = h;
          continue; // next key, now at its quote
        }
        pos++; // {} names no column
      } else if (c === 110) {
        pos += 4; // null: names the column, empty cell
        columnOf(pb, q, h);
      } else {
        const col = columnOf(pb, q, h);
        let s, e, k;
        if (c === 34) {
          s = ++pos;
          k = K_RAW;
          for (;;) {
            c = b[pos++];
            if (c === 34) break;
            if (c === 92) { k = K_ESC; pos++; } else if (c === 44 && k === K_RAW) k = K_QSTR;
          }
          e = pos - 1;
        } else if (c === 91) {
          s = pos++;
          let depth = 1, ws = 0, qt = 0;
          while (depth > 0) {
            c = b[pos++];
            if (c === 34) {
              qt = 1;
              while ((c = b[pos++]) !== 34) if (c === 92) pos++;
            } else if (c === 91 || c === 123) depth++;
            else if (c === 93 || c === 125) depth--;
            else if (c === 44) qt = 1;
            else if (c === 32 || c === 10 || c === 13 || c === 9) ws = 1;
          }
          e = pos;
          k = ws ? K_ARRW | (qt << 4) : qt ? K_ARRQ : K_ARR;
        } else {
          s = pos;
          while ((c = b[pos]) !== 44 && c !== 125 && c !== 32 && c !== 10 && c !== 13 && c !== 9) pos++;
          e = pos;
          k = K_RAW;
        }
        if (nCells === cCol.length) {
          cells.grow();
          cCol = cells.col; cS = cells.s; cE = cells.e; cK = cells.k;
        }
        cCol[nCells] = col; cS[nCells] = s; cE[nCells] = e; cK[nCells] = k;
        nCells++;
      }
      // after a value: ',' (next key) or '}' (close objects)
      for (;;) {
        while ((c = b[pos]) === 32 || c === 10 || c === 13 || c === 9) pos++;
        pos++;
        if (c === 44) {
          while ((c = b[pos]) !== 34) pos++;
          break;
        }
        // '}'
        if (d === 0) { d = -1; break; }
        d--;
      }
      if (d < 0) break;
    }
  }
  rowStart[nRows] = nCells;
  return nRows;
}

// ---------------------------------------------------------------- pass 2: write the table
function needsQuote(a, s, e) {
  for (let i = s; i < e; i++) {
    const c = a[i];
    if (c === 44 || c === 34 || c === 10 || c === 13) return true;
  }
  return false;
}

// decode a JSON string body b[s..e) (has escapes) into out at p; returns new p, quoting as needed
function writeEscaped(b, s, e, out, p) {
  const start = p;
  let q = p + 1;
  let need = false;
  let i = s;
  while (i < e) {
    let c = b[i++];
    if (c !== 92) {
      if (c === 44) need = true;
      out[q++] = c;
      continue;
    }
    c = b[i++];
    let cp;
    if (c === 117) {
      cp = (hexVal(b[i]) << 12) | (hexVal(b[i + 1]) << 8) | (hexVal(b[i + 2]) << 4) | hexVal(b[i + 3]);
      i += 4;
      if (cp >= 0xd800 && cp < 0xdc00) {
        const lo = (hexVal(b[i + 2]) << 12) | (hexVal(b[i + 3]) << 8) | (hexVal(b[i + 4]) << 4) | hexVal(b[i + 5]);
        i += 6;
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
      }
    } else cp = c === 110 ? 10 : c === 116 ? 9 : c === 114 ? 13 : c === 98 ? 8 : c === 102 ? 12 : c;
    if (cp < 0x80) {
      if (cp === 34) { need = true; out[q++] = 34; }
      else if (cp === 44 || cp === 10 || cp === 13) need = true;
      out[q++] = cp;
    } else if (cp < 0x800) {
      out[q++] = 0xc0 | (cp >> 6); out[q++] = 0x80 | (cp & 63);
    } else if (cp < 0x10000) {
      out[q++] = 0xe0 | (cp >> 12); out[q++] = 0x80 | ((cp >> 6) & 63); out[q++] = 0x80 | (cp & 63);
    } else {
      out[q++] = 0xf0 | (cp >> 18); out[q++] = 0x80 | ((cp >> 12) & 63);
      out[q++] = 0x80 | ((cp >> 6) & 63); out[q++] = 0x80 | (cp & 63);
    }
  }
  if (need) {
    out[start] = 34;
    out[q++] = 34;
    return q;
  }
  out.copyWithin(start, start + 1, q);
  return q - 1;
}

// array text b[s..e): drop whitespace between tokens, double '"', quote if asked
function writeArray(b, s, e, out, p, quote) {
  if (quote) out[p++] = 34;
  let i = s;
  while (i < e) {
    const c = b[i++];
    if (c === 34) {
      out[p++] = 34; out[p++] = 34;
      for (;;) {
        const d = b[i++];
        if (d === 34) { out[p++] = 34; out[p++] = 34; break; }
        out[p++] = d;
        if (d === 92) { const x = b[i++]; out[p++] = x; if (x === 34) out[p++] = 34; }
      }
    } else if (c !== 32 && c !== 10 && c !== 13 && c !== 9) out[p++] = c;
  }
  if (quote) out[p++] = 34;
  return p;
}

function copyBytes(b, s, e, out, p) {
  const len = e - s;
  if (len > 48) { b.copy(out, p, s, e); return p + len; }
  for (let i = s; i < e; i++) out[p++] = b[i];
  return p;
}

function writeTable(b, cells, nRows) {
  const C = colCount;
  // header order: JS default sort (UTF-16 code units) of the decoded names
  const names = new Array(C);
  const ids = new Array(C);
  for (let i = 0; i < C; i++) {
    names[i] = arena.toString('utf8', colOff[i], colOff[i] + colLen[i]);
    ids[i] = i;
  }
  ids.sort((x, y) => (names[x] < names[y] ? -1 : 1));
  const rank = new Int32Array(C);
  for (let r = 0; r < C; r++) rank[ids[r]] = r;

  const nCells = cells.rowStart[nRows];
  let size = (C + 1) * (nRows + 1) + 2 * b.length + 2 * nCells + 16;
  for (let i = 0; i < C; i++) size += 2 * colLen[i] + 2;
  const out = Buffer.allocUnsafe(size);
  let p = 0;

  for (let r = 0; r < C; r++) {
    const id = ids[r];
    if (r > 0) out[p++] = 44;
    const s = colOff[id], e = s + colLen[id];
    if (needsQuote(arena, s, e)) {
      out[p++] = 34;
      for (let i = s; i < e; i++) { const c = arena[i]; out[p++] = c; if (c === 34) out[p++] = 34; }
      out[p++] = 34;
    } else p = copyBytes(arena, s, e, out, p);
  }
  out[p++] = 10;

  const cCol = cells.col, cS = cells.s, cE = cells.e, cK = cells.k, rowStart = cells.rowStart;
  const keyR = new Int32Array(Math.max(C, 1));
  const keyI = new Int32Array(Math.max(C, 1));
  const last = C - 1;
  for (let row = 0; row < nRows; row++) {
    const a = rowStart[row], z = rowStart[row + 1];
    // order the row's cells by column rank (insertion sort; rows are small)
    let m = 0;
    for (let i = a; i < z; i++) {
      const rk = rank[cCol[i]];
      let j = m++;
      while (j > 0 && keyR[j - 1] > rk) { keyR[j] = keyR[j - 1]; keyI[j] = keyI[j - 1]; j--; }
      keyR[j] = rk; keyI[j] = i;
    }
    let commas = 0;
    for (let j = 0; j < m; j++) {
      const rk = keyR[j];
      let gap = rk - commas;
      if (gap > 0) {
        if (gap > 16) { out.fill(44, p, p + gap); p += gap; }
        else while (gap-- > 0) out[p++] = 44;
        commas = rk;
      }
      const i = keyI[j];
      const k = cK[i], s = cS[i], e = cE[i];
      if (k === K_RAW || k === K_ARR) p = copyBytes(b, s, e, out, p);
      else if (k === K_QSTR) { out[p++] = 34; p = copyBytes(b, s, e, out, p); out[p++] = 34; }
      else if (k === K_ESC) p = writeEscaped(b, s, e, out, p);
      else p = writeArray(b, s, e, out, p, k !== K_ARRW);
    }
    let gap = last - commas;
    if (gap > 0) {
      if (gap > 16) { out.fill(44, p, p + gap); p += gap; }
      else while (gap-- > 0) out[p++] = 44;
    }
    out[p++] = 10;
  }
  return out.subarray(0, p);
}

// ---------------------------------------------------------------- entry
function makeCells(n) {
  const cap = (n >> 2) + 16;
  const cells = {
    col: new Int32Array(cap), s: new Int32Array(cap), e: new Int32Array(cap), k: new Int32Array(cap),
    rowStart: new Int32Array((n >> 1) + 4),
    grow() {
      const m = this.col.length << 1;
      for (const f of ['col', 's', 'e', 'k']) { const a = new Int32Array(m); a.set(this[f]); this[f] = a; }
    },
  };
  return cells;
}

function flattenBuffer(b) {
  tabSize = 1024; tab = new Int32Array(tabSize); colCount = 0; arenaUsed = 0;
  const cells = makeCells(b.length);
  const nRows = scanRows(b, b.length, cells);
  return writeTable(b, cells, nRows);
}

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const file = fs.readdirSync(inDir).find((f) => f.endsWith('.in'));
  const b = fs.readFileSync(inDir + '/' + file);
  fs.writeFileSync(outDir + '/' + file.slice(0, -3) + '.out', flattenBuffer(b));
}

module.exports = { flattenBuffer };
if (require.main === module || process.env.JSONFLAT_MAIN !== '0') main();
