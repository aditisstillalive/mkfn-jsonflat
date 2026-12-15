'use strict';
// jsonflat: nested JSON array of objects -> dotted-column CSV, byte scanner edition.
//
// scanRows   walks the UTF-8 input bytes once. Each leaf becomes a cell record (column id,
//            byte range, kind) pointing into the input; no JS string is built for any value.
//            Column paths are interned in a byte hash table (FNV-1a over the decoded, dot-joined
//            path), so {"a.b":1} and {"a":{"b":1}} meet in one column without UTF-16 strings.
// writeTable sorts the column names by UTF-16 units (the only strings made), then copies each
//            cell's bytes straight into one output buffer, quoting and doubling as needed.
//
// JIT plan (a run lasts tens of milliseconds, and every compiler thread's CPU is counted):
// the hot functions are first run on a tiny built-in input (WARM) that takes every branch, so
// their type feedback is complete; then each is compiled by TurboFan once, synchronously, before
// the real input arrives. No time is spent in the slow tiers on real data, nothing is compiled
// twice, and no compile runs on a background thread beside slow code.
const fs = require('fs');

// ---------------------------------------------------------------- JIT control
// setFlagsFromString from the v8 binding directly: require('v8') would also load the whole
// streams stack (about 4 ms of CPU). noDeprecation keeps the binding's warning (and stderr) away.
function v8Flags() {
  try {
    process.noDeprecation = true;
    const b = process.binding('v8');
    if (typeof b.setFlagsFromString === 'function') return (s) => b.setFlagsFromString(s);
  } catch {}
  const v8 = require('v8');
  return (s) => v8.setFlagsFromString(s);
}
const setFlags = v8Flags();
let markForOpt = null;
let optimizeNext = null;
try {
  setFlags('--allow-natives-syntax');
  markForOpt = new Function('f', '%PrepareFunctionForOptimization(f)');
  optimizeNext = new Function('f', '%OptimizeFunctionOnNextCall(f)');
} catch {
  markForOpt = optimizeNext = null; // plain tiering still gives right answers
}
// Compile on the main thread when asked (no slow code running beside a background compile), and
// skip TurboFan passes whose compile time this short run never earns back: inlining and loop
// peeling (they multiply the graph), load/store elimination and escape analysis.
setFlags('--no-concurrent-recompilation');
setFlags('--no-turbo-inlining');
setFlags('--no-turbo-loop-peeling');
setFlags('--no-turbo-load-elimination');
setFlags('--no-turbo-store-elimination');
setFlags('--no-turbo-escape');
if (process.env.JSONFLAT_V8) setFlags(process.env.JSONFLAT_V8); // TEMP: experiments

// ---------------------------------------------------------------- cell kinds
const K_RAW = 0; // number, true, false, or a string with no escape and no comma: copy as is
const K_QSTR = 1; // string with no escape but a comma: copy inside quotes
const K_ESC = 2; // string with escapes: decode, quote if the text holds , " LF CR
const K_ARR = 3; // compact array needing no quotes: copy as is
const K_ARRQ = 4; // compact array holding " or ,: inside quotes, doubling "
const K_ARRW = 5; // array with whitespace between tokens: strip it, no quotes
const K_ARRWQ = 6; // array with whitespace, holding " or ,: strip, quote, double

// ---------------------------------------------------------------- state
let tabMask = 0;
let tab = new Int32Array(1); // colId + 1, 0 = empty
let colCount = 0;
let colHash = new Int32Array(1);
let colOff = new Int32Array(1);
let colLen = new Int32Array(1);
let arena = new Uint8Array(1);
let arenaUsed = 0;
let pb = new Uint8Array(1); // the current dotted path, decoded UTF-8
let cellBuf = new Int32Array(3); // 3 ints a cell: column << 3 | kind, start, end
let nCells = 0;
const kindCount = new Int32Array(8); // cells of each kind, to choose what to compile
let rowStart = new Int32Array(1);
let nRows = 0;
const pathLen = new Int32Array(40);
const pathHash = new Int32Array(40);

function reset(n, small) {
  // `small` starts every table tiny, so the warm-up run takes each growth path once
  const cols = small ? 4 : 256;
  tabMask = (small ? 8 : 1024) - 1;
  tab = new Int32Array(tabMask + 1);
  colCount = 0;
  colHash = new Int32Array(cols);
  colOff = new Int32Array(cols);
  colLen = new Int32Array(cols);
  arena = new Uint8Array(small ? 16 : 1 << 14);
  arenaUsed = 0;
  pb = new Uint8Array(n + 64);
  cellBuf = new Int32Array(3 * (small ? 2 : (n >> 4) + 64));
  nCells = 0;
  kindCount.fill(0);
  rowStart = new Int32Array(small ? 2 : (n >> 3) + 64);
  nRows = 0;
}

// ---------------------------------------------------------------- columns
function growTable() {
  const size = (tabMask + 1) << 1;
  const t = new Int32Array(size);
  const mask = size - 1;
  for (let id = 0; id < colCount; id++) {
    let i = colHash[id] & mask;
    while (t[i] !== 0) i = (i + 1) & mask;
    t[i] = id + 1;
  }
  tab = t;
  tabMask = mask;
}

function growColumns() {
  const n = colHash.length << 1;
  const a = new Int32Array(n); a.set(colHash); colHash = a;
  const b = new Int32Array(n); b.set(colOff); colOff = b;
  const c = new Int32Array(n); c.set(colLen); colLen = c;
}

function growArena(need) {
  let n = arena.length << 1;
  while (n < need) n <<= 1;
  const a = new Uint8Array(n);
  a.set(arena.subarray(0, arenaUsed));
  arena = a;
}

function addColumn(len, h, slot) {
  if (colCount === colHash.length) growColumns();
  if (arenaUsed + len > arena.length) growArena(arenaUsed + len);
  const o = arenaUsed;
  arena.set(pb.subarray(0, len), o); // runs a few hundred times: left to the interpreter
  const id = colCount++;
  colHash[id] = h;
  colOff[id] = o;
  colLen[id] = len;
  arenaUsed = o + len;
  tab[slot] = id + 1;
  if (colCount * 2 > tabMask) growTable();
  return id;
}

function columnOf(len, h) {
  const mask = tabMask;
  const t = tab;
  let i = h & mask;
  for (;;) {
    const e = t[i];
    if (e === 0) return addColumn(len, h, i);
    const id = e - 1;
    if (colHash[id] === h && colLen[id] === len) {
      const a = arena;
      const o = colOff[id];
      let k = 0;
      while (k < len && a[o + k] === pb[k]) k++;
      if (k === len) return id;
    }
    i = (i + 1) & mask;
  }
}

// growth for scanRows, which keeps these arrays in locals: each returns the new array
function growCells(used) {
  const a = new Int32Array(cellBuf.length << 1);
  a.set(cellBuf.subarray(0, used));
  cellBuf = a;
  return a;
}

function growRows(used) {
  const a = new Int32Array(rowStart.length << 1);
  a.set(rowStart.subarray(0, used));
  rowStart = a;
  return a;
}

// ---------------------------------------------------------------- escapes
// hex digit values for \uXXXX, and what each one-letter escape stands for
const HEX = new Int32Array(256);
for (let i = 0; i < 10; i++) HEX[48 + i] = i;
for (let i = 0; i < 6; i++) HEX[65 + i] = HEX[97 + i] = 10 + i;
const UNESC = new Int32Array(256);
for (let i = 0; i < 256; i++) UNESC[i] = i; // \" \\ \/
UNESC[98] = 8; UNESC[102] = 12; UNESC[110] = 10; UNESC[114] = 13; UNESC[116] = 9;

let escUsed = 0; // bytes of input the last unescapeTo consumed after the backslash

// Decode the escape just past a backslash at b[i] and write its UTF-8 bytes to d at q.
// Returns the new q and sets escUsed. Shared by keys (into the path) and values (into the output).
function unescapeTo(b, i, d, q) {
  let c = b[i];
  if (c !== 117) {
    escUsed = 1;
    d[q] = UNESC[c];
    return q + 1;
  }
  c = (HEX[b[i + 1]] << 12) | (HEX[b[i + 2]] << 8) | (HEX[b[i + 3]] << 4) | HEX[b[i + 4]];
  escUsed = 5;
  if (c < 0x80) {
    d[q] = c;
    return q + 1;
  }
  if (c < 0x800) {
    d[q] = 0xc0 | (c >> 6);
    d[q + 1] = 0x80 | (c & 63);
    return q + 2;
  }
  if (c < 0xd800 || c >= 0xe000) {
    d[q] = 0xe0 | (c >> 12);
    d[q + 1] = 0x80 | ((c >> 6) & 63);
    d[q + 2] = 0x80 | (c & 63);
    return q + 3;
  }
  // a surrogate pair: \uD8xx\uDCxx
  const lo = (HEX[b[i + 7]] << 12) | (HEX[b[i + 8]] << 8) | (HEX[b[i + 9]] << 4) | HEX[b[i + 10]];
  escUsed = 11;
  c = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00);
  d[q] = 0xf0 | (c >> 18);
  d[q + 1] = 0x80 | ((c >> 12) & 63);
  d[q + 2] = 0x80 | ((c >> 6) & 63);
  d[q + 3] = 0x80 | (c & 63);
  return q + 4;
}

// ---------------------------------------------------------------- pass 1: scan rows
function scanRows(b) {
  // module state in locals (a context-slot load and check per use is avoided); written back at end
  const path = pb;
  const pLen = pathLen;
  const pHash = pathHash;
  const kinds = kindCount;
  let cells = cellBuf;
  let nc = 0; // ints used in cells
  let rows = rowStart;
  let nr = 0;
  let pos = 0;
  let c = 0;
  while ((c = b[pos]) <= 32) pos++;
  pos++; // '['
  for (;;) {
    while ((c = b[pos]) <= 32) pos++;
    if (c === 93 || c === undefined) break; // ']'
    if (c === 44) { pos++; continue; }
    // c === '{' : a row
    pos++;
    if (nr + 2 > rows.length) rows = growRows(nr);
    rows[nr++] = nc;
    let d = 0;
    pLen[0] = 0;
    pHash[0] = -2128831035; // FNV offset basis
    while ((c = b[pos]) <= 32) pos++;
    if (c === 125) { pos++; continue; } // {}
    for (;;) {
      // at a key's opening quote
      pos++;
      let q = pLen[d];
      let h = pHash[d];
      if (d > 0) { path[q++] = 46; h = Math.imul(h ^ 46, 16777619); }
      for (;;) {
        c = b[pos++];
        if (c === 34) break;
        if (c !== 92) { path[q++] = c; h = Math.imul(h ^ c, 16777619); continue; }
        const q0 = q; // an escape in a key: decode it, then hash its UTF-8 bytes
        q = unescapeTo(b, pos, path, q);
        pos += escUsed;
        for (let j = q0; j < q; j++) h = Math.imul(h ^ path[j], 16777619);
      }
      // ':' and the value
      while (b[pos] !== 58) pos++;
      pos++;
      while ((c = b[pos]) <= 32) pos++;
      if (c === 123) {
        // a nested object: descend, unless it is {} (which names no column)
        pos++;
        while ((c = b[pos]) <= 32) pos++;
        if (c !== 125) {
          d++;
          pLen[d] = q;
          pHash[d] = h;
          continue; // next key, now at its quote
        }
        pos++;
      } else if (c === 110) {
        pos += 4; // null: names the column, empty cell
        columnOf(q, h);
      } else {
        const col = columnOf(q, h);
        let s, k;
        if (c === 34) {
          s = ++pos;
          k = K_RAW;
          for (;;) {
            c = b[pos++];
            if (c === 34) break;
            if (c === 92) { k = K_ESC; pos++; } else if (c === 44 && k === K_RAW) k = K_QSTR;
          }
          c = pos - 1; // end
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
            else if (c <= 32) ws = 1; // outside strings, only JSON whitespace is <= 32
          }
          c = pos;
          k = ws ? (qt ? K_ARRWQ : K_ARRW) : qt ? K_ARRQ : K_ARR;
        } else {
          s = pos;
          while ((c = b[pos]) !== 44 && c !== 125 && c > 32) pos++; // a number, true or false
          c = pos;
          k = K_RAW;
        }
        if (nc + 3 > cells.length) cells = growCells(nc);
        cells[nc] = (col << 3) | k;
        cells[nc + 1] = s;
        cells[nc + 2] = c;
        nc += 3;
        kinds[k]++;
      }
      // after a value: ',' (next key) or '}' (close objects)
      for (;;) {
        while ((c = b[pos]) <= 32) pos++;
        pos++;
        if (c === 44) {
          while (b[pos] !== 34) pos++;
          break;
        }
        if (d === 0) { d = -1; break; } // '}' of the row
        d--;
      }
      if (d < 0) break;
    }
  }
  rows[nr] = nc;
  nRows = nr;
  nCells = nc / 3;
}

// ---------------------------------------------------------------- pass 2: write the table
// a string body with escapes, b[s..e): decode at out[p+1..], then quote (doubling ") or slide back
function writeEscaped(b, s, e, out, p) {
  let q = p + 1;
  let need = 0;
  let i = s;
  while (i < e) {
    const c = b[i++];
    if (c !== 92) {
      if (c === 44) need = 1;
      out[q++] = c;
      continue;
    }
    const q0 = q;
    q = unescapeTo(b, i, out, q);
    i += escUsed;
    if (q === q0 + 1) {
      const x = out[q0];
      if (x === 34) { need = 1; out[q++] = 34; }
      else if (x === 44 || x === 10 || x === 13) need = 1;
    }
  }
  if (need !== 0) {
    out[p] = 34;
    out[q++] = 34;
    return q;
  }
  out.copyWithin(p, p + 1, q);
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
    } else if (c > 32) out[p++] = c;
  }
  if (quote) out[p++] = 34;
  return p;
}

// a doubled-quote copy inside quotes, for compact arrays and header names
function writeDoubled(b, s, e, out, p) {
  out[p++] = 34;
  for (let i = s; i < e; i++) {
    const c = b[i];
    out[p++] = c;
    if (c === 34) out[p++] = 34;
  }
  out[p++] = 34;
  return p;
}

// the header: C names, so native copies and the regex engine rather than byte loops
const NEEDS_QUOTES = /[",\n\r]/;
function writeHeader(names, order, out) {
  const a = arena;
  let p = 0;
  for (let r = 0; r < colCount; r++) {
    if (r > 0) out[p++] = 44;
    const id = order[r];
    const s = colOff[id], e = s + colLen[id];
    if (NEEDS_QUOTES.test(names[r])) p = writeDoubled(a, s, e, out, p);
    else {
      out.set(a.subarray(s, e), p);
      p += e - s;
    }
  }
  out[p++] = 10;
  return p;
}

function writeRows(b, rank, out, p) {
  const cells = cellBuf;
  const rows = rowStart;
  const nr = nRows;
  const C = colCount;
  const keyR = new Int32Array(C + 1);
  const keyI = new Int32Array(C + 1);
  const last = C - 1;
  for (let row = 0; row < nr; row++) {
    const a = rows[row], z = rows[row + 1];
    // order the row's cells by column rank (insertion sort; rows are small)
    let m = 0;
    for (let i = a; i < z; i += 3) {
      const rk = rank[cells[i] >> 3];
      let j = m++;
      while (j > 0 && keyR[j - 1] > rk) { keyR[j] = keyR[j - 1]; keyI[j] = keyI[j - 1]; j--; }
      keyR[j] = rk; keyI[j] = i;
    }
    let commas = 0;
    for (let j = 0; j < m; j++) {
      const rk = keyR[j];
      if (rk > commas) {
        if (rk - commas > 24) { out.fill(44, p, p + rk - commas); p += rk - commas; }
        else while (commas < rk) { out[p++] = 44; commas++; }
        commas = rk;
      }
      const i = keyI[j];
      const k = cells[i] & 7, s = cells[i + 1], e = cells[i + 2];
      if (k === K_RAW || k === K_ARR) {
        if (e - s > 64) { out.set(b.subarray(s, e), p); p += e - s; }
        else for (let x = s; x < e; x++) out[p++] = b[x];
      } else if (k === K_QSTR) {
        out[p++] = 34;
        for (let x = s; x < e; x++) out[p++] = b[x];
        out[p++] = 34;
      } else if (k === K_ESC) p = writeEscaped(b, s, e, out, p);
      else if (k === K_ARRQ) p = writeDoubled(b, s, e, out, p);
      else p = writeArray(b, s, e, out, p, k === K_ARRWQ);
    }
    if (last > commas) {
      if (last - commas > 24) { out.fill(44, p, p + last - commas); p += last - commas; }
      else while (commas < last) { out[p++] = 44; commas++; }
    }
    out[p++] = 10;
  }
  return p;
}

function writeTable(b) {
  const C = colCount;
  // header order: JavaScript's default sort (UTF-16 code units) of the decoded names, done by the
  // engine's own string sort with no compare callback; names are unique, so a Map gives ids back
  const names = new Array(C);
  const idOf = new Map();
  const dec = Buffer.from(arena.buffer, arena.byteOffset, arenaUsed);
  for (let i = 0; i < C; i++) {
    const name = dec.utf8Slice(colOff[i], colOff[i] + colLen[i]);
    names[i] = name;
    idOf.set(name, i);
  }
  names.sort();
  const order = new Int32Array(C);
  const rank = new Int32Array(C);
  for (let r = 0; r < C; r++) {
    const id = idOf.get(names[r]);
    order[r] = id;
    rank[id] = r;
  }

  let size = (C + 1) * (nRows + 1) + 2 * b.length + 2 * nCells + 16;
  for (let i = 0; i < C; i++) size += 2 * colLen[i] + 2;
  const out = new Uint8Array(size); // a plain Uint8Array: its fill/set are engine builtins
  let p = writeHeader(names, order, out);
  p = writeRows(b, rank, out, p);
  return out.subarray(0, p);
}

// Compile a helper ahead of its use only when this input uses it enough to repay the compile;
// otherwise it runs in the interpreter (or V8 tiers it up by itself, with complete feedback).
function compileIf(f, uses, threshold) {
  if (optimizeNext !== null && uses >= threshold) optimizeNext(f);
}

// backslashes in b, counting no further than cap (each step is one native memchr)
function countBackslashes(b, cap) {
  let n = 0;
  let i = b.indexOf(92);
  while (i >= 0 && n < cap) {
    n++;
    i = b.indexOf(92, i + 2);
  }
  return n;
}

function flattenBuffer(b) {
  reset(b.length, false);
  compileIf(unescapeTo, countBackslashes(b, 1500), 1500);
  scanRows(b);
  compileIf(writeEscaped, kindCount[K_ESC], 400);
  compileIf(writeArray, kindCount[K_ARRW] + kindCount[K_ARRWQ], 300);
  compileIf(writeDoubled, kindCount[K_ARRQ], 300);
  return writeTable(b);
}

// ---------------------------------------------------------------- warm-up
// Takes every branch of the hot functions: escapes of each kind in keys and values (one, two,
// three and four UTF-8 bytes, a surrogate pair), commas and quotes, arrays with and without
// whitespace and quotes, nested and empty objects, null, long and short cells and comma runs,
// header names needing quotes, and (with the tables started tiny) every growth path.
const WARM_ROWS = [
  '{"a":1,"b\\u0041\\u00e9\\u20ac\\ud83d\\ude00\\n\\"\\\\\\/\\t\\b\\f\\r":"x,y","c":{"d":{"e":null,"f":true}},"g":{},' +
    '"h":[1, "a\\"b" ,{"k":[{}]}],"i":[1,2],"j":["q"],"k":[[3]],"l":[ 4 ],"m":"\\u0041\\u00e9\\u20ac\\ud83d\\ude00\\"\\\\\\/\\b\\f\\n\\r\\t,",' +
    '"n":"\\u0041","o":false,"p":-1.5e-7,"q,\\"r":"' + 'long text '.repeat(10) + '","s":[' + '7,'.repeat(40) + '7]}',
  '\r\n\t{ "z" : { "y" : [ ] , "x" : { } } , "c.d.e" : "dotted" }',
  '{}',
  '{' + Array.from({ length: 40 }, (_, i) => '"w' + i + '":' + i).join(',') + '}',
];
const WARM = Buffer.from('[' + WARM_ROWS.join(',') + ']\n', 'utf8');
// Compiled up front: the per-byte and per-cell loops. The escape and array helpers are compiled
// only for inputs that use them a lot (see flattenBuffer), but all of them gather feedback here.
const HOT = [scanRows, columnOf, writeRows];
const HELPERS = [unescapeTo, writeEscaped, writeArray, writeDoubled];

function warmUp() {
  if (markForOpt === null) return;
  for (const f of HOT) markForOpt(f);
  for (const f of HELPERS) markForOpt(f);
  reset(WARM.length, true);
  scanRows(WARM);
  writeTable(WARM);
  for (const f of HOT) optimizeNext(f);
}

// ---------------------------------------------------------------- entry
function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const file = fs.readdirSync(inDir).find((f) => f.endsWith('.in'));
  const b = fs.readFileSync(inDir + '/' + file);
  warmUp();
  fs.writeFileSync(outDir + '/' + file.slice(0, -3) + '.out', flattenBuffer(b));
}

module.exports = { flattenBuffer, warmUp };
if (process.env.JSONFLAT_MAIN !== '0') main();
