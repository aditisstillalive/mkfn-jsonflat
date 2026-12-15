// Seeded generator of inputs shaped like the sealed set (RULES "The hidden tests").
// Usage: node tools/gen.mjs <outdir> <count> [seed] [scale]
import { writeFileSync, mkdirSync } from 'node:fs';

let S = 1;
const rnd = () => ((S = (Math.imul(S ^ (S >>> 15), 2246822507) + 0x9e3779b9) | 0), ((S >>> 0) % 1e9) / 1e9);
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;

const ODD_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'Zeta', 'alpha', 'Alpha', '1', '10', '2',
  'a-b', 'a.b', 'a0', 'a b', ' a', 'a,b', 'say "hi"', 'é', 'é', '😀', 'ｚ', '', 'x\ny', 'c\rd', 'tab\tk', '"', ',', 'Ω', '中文', 'a.b.c', '.', '..'];
const WORDS = ['alpha', 'beta', 'gamma', 'user', 'name', 'id', 'meta', 'ctx', 'level', 'msg', 'x', 'y', 'tags', 'role', 'addr', 'geo', 'lat', 'lng'];
const TEXT_BITS = ['hello', 'a,b', '"q"', '"', ',', '\n', '\r\n', '\r', '\t', ' ', '  lead', 'trail  ', 'é', '😀', '中', '\\', '/', '\u0001', '\u001f', '\u007f', ' ', '', 'ｚ', 'plain text', '', 'x'];

function num() {
  const k = ri(0, 9);
  const v = [() => ri(-100, 100), () => ri(-1e15, 1e15), () => rnd() * 1000 - 500, () => Number((rnd() * 10).toFixed(ri(0, 6))),
    () => pick([1e21, 1e-7, 0.000001, 1.5e300, -2.5e-12, 9007199254740991, -0, 0, 5e-324, 1.7976931348623157e308]),
    () => Math.pow(10, ri(-30, 30)) * ri(1, 9), () => ri(0, 9), () => -rnd(), () => rnd() * 1e25, () => rnd() / 1e9][k]();
  return Object.is(v, -0) ? 0 : v;
}
function str(maxLen = 20) {
  let s = '';
  const n = ri(0, maxLen);
  while (s.length < n) s += chance(0.6) ? pick(WORDS) + (chance(0.3) ? ' ' : '') : pick(TEXT_BITS);
  return s;
}
function key(style) {
  if (style === 'odd' && chance(0.5)) return pick(ODD_KEYS);
  if (style === 'long' && chance(0.05)) return 'k'.repeat(ri(100, 400)) + ri(0, 9);
  let k = pick(WORDS);
  if (chance(0.3)) k += ri(0, 30);
  return k;
}
function arrVal(depth) {
  const k = ri(0, 9);
  if (k < 3) return num();
  if (k < 5) return str(10);
  if (k === 5) return pick([true, false, null]);
  if (k === 6 && depth < 4) return Array.from({ length: ri(0, 4) }, () => arrVal(depth + 1));
  if (k === 7 && depth < 4) {
    const o = {};
    for (let i = ri(0, 4); i > 0; i--) o[pick(WORDS) + (chance(0.2) ? '.x' : '')] = arrVal(depth + 1);
    return o;
  }
  return str(5);
}
function arr(long) {
  const n = long ? ri(50, 400) : pick([0, 1, 1, 2, 3, 5, 8]);
  return Array.from({ length: n }, () => arrVal(0));
}
function leaf(kind) {
  const r = rnd();
  if (kind === 'num') return r < 0.75 ? num() : r < 0.85 ? pick([true, false]) : r < 0.92 ? null : Array.from({ length: ri(0, 5) }, num);
  if (kind === 'text') return r < 0.95 ? str(60) : pick(['', '"', ',', '\r', '\n']);
  if (kind === 'arr') return r < 0.85 ? arr(chance(0.05)) : str(10);
  if (kind === 'long') return r < 0.5 ? Array.from({ length: ri(10, 80) }, () => str(30)).join(pick(['\n', ' ', ', '])).slice(0, 2300) : r < 0.7 ? arr(true) : str(40);
  if (r < 0.4) return str(25);
  if (r < 0.6) return num();
  if (r < 0.68) return pick([true, false]);
  if (r < 0.76) return null;
  if (r < 0.88) return arr(false);
  return pick(['', 0, 'x']);
}
// Build a row; cols tracks every column the row fills so a dotted key never collides with a nested path.
function obj(kind, depth, prefix, cols, maxDepth, fields) {
  const o = {};
  const n = fields ?? ri(0, 6);
  for (let i = 0; i < n; i++) {
    const k = key(kind === 'keys' ? 'odd' : kind === 'long' ? 'long' : '');
    if (Object.prototype.hasOwnProperty.call(o, k)) continue;
    const name = prefix === '' ? k : prefix + '.' + k;
    let v;
    const goDeep = depth < maxDepth && (kind === 'deep' ? chance(0.9) && i === 0 : chance(kind === 'mixed' ? 0.3 : 0.2));
    if (goDeep) v = obj(kind, depth + 1, name, cols, maxDepth, kind === 'deep' ? ri(1, 3) : undefined);
    else if (kind === 'mixed' && chance(0.1)) v = {};
    else v = leaf(kind);
    if (!(v !== null && typeof v === 'object' && !Array.isArray(v))) {
      // leaf: refuse a name another leaf (or a dotted-key twin) already took, or a name that is a prefix clash
      if (cols.has(name)) continue;
      cols.add(name);
    } else if (cols.has(name)) continue;
    o[k] = v;
  }
  return o;
}
function sparseRow(paths, cols) {
  const o = {};
  for (let i = ri(1, 6); i > 0; i--) {
    const p = pick(paths);
    const name = p.join('.');
    if (cols.has(name) || [...cols].some((c) => c.startsWith(name + '.') || name.startsWith(c + '.'))) continue;
    cols.add(name);
    let t = o;
    let ok = true;
    for (let j = 0; j < p.length - 1; j++) {
      if (t[p[j]] === undefined) t[p[j]] = {};
      else if (typeof t[p[j]] !== 'object' || t[p[j]] === null || Array.isArray(t[p[j]])) { ok = false; break; }
      t = t[p[j]];
    }
    if (ok && t[p[p.length - 1]] === undefined) t[p[p.length - 1]] = leaf('');
  }
  return o;
}
// A row from a vocabulary of paths: no two values for one column, no leaf on another's prefix;
// sometimes two segments merge into a dotted key (same column), sometimes an empty object is added.
function pathRow(paths, nf, leafKind, kind) {
  const o = {};
  const cols = new Set();
  for (let i = 0; i < nf; i++) {
    const p = pick(paths);
    const name = p.join('.');
    let clash = cols.has(name);
    for (const c of cols) if (c.startsWith(name + '.') || name.startsWith(c + '.')) clash = true;
    if (clash) continue;
    const segs = p.slice();
    if (segs.length > 1 && chance(0.08)) { const j = ri(0, segs.length - 2); segs.splice(j, 2, segs[j] + '.' + segs[j + 1]); }
    let t = o;
    let ok = true;
    for (let j = 0; j < segs.length - 1; j++) {
      const v = t[segs[j]];
      if (v === undefined) t[segs[j]] = {};
      else if (typeof v !== 'object' || v === null || Array.isArray(v)) { ok = false; break; }
      t = t[segs[j]];
    }
    const last = segs[segs.length - 1];
    if (!ok || Object.prototype.hasOwnProperty.call(t, last)) continue;
    const lk = leafKind === 'mix' ? pick(['', 'num', 'text', 'arr', '', 'empty']) : leafKind;
    if (lk === 'empty' || (kind === 'mixed' && chance(0.05))) { t[last] = {}; continue; } // names no column
    cols.add(name);
    t[last] = leaf(lk);
  }
  return o;
}
function shuffleKeys(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  const ks = Object.keys(v);
  for (let i = ks.length - 1; i > 0; i--) { const j = ri(0, i); [ks[i], ks[j]] = [ks[j], ks[i]]; }
  return ks.map((k) => [k, shuffleKeys(v[k])]); // entries list keeps any order, integer-like keys too
}

// ---- writer with whitespace and escape styles ----
function escStr(s, escapes) {
  let o = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '"') o += escapes && chance(0.3) ? '\\u0022' : '\\"';
    else if (ch === '\\') o += escapes && chance(0.3) ? '\\u005C' : '\\\\';
    else if (c < 0x20) {
      const short = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' }[c];
      o += short && !(escapes && chance(0.4)) ? short : '\\u' + c.toString(16).padStart(4, '0');
    } else if (escapes && chance(0.25)) {
      if (ch === '/' && chance(0.5)) o += '\\/';
      else if (c > 0xffff) {
        const h = 0xd800 + ((c - 0x10000) >> 10), l = 0xdc00 + ((c - 0x10000) & 0x3ff);
        const u = (x) => '\\u' + (chance(0.5) ? x.toString(16) : x.toString(16).toUpperCase()).padStart(4, '0');
        o += u(h) + u(l);
      } else {
        const hx = c.toString(16).padStart(4, '0');
        o += '\\u' + (chance(0.5) ? hx : hx.toUpperCase());
      }
    } else o += ch;
  }
  return o + '"';
}
function ws(style, ind) {
  if (style === 'compact') return '';
  if (style === 'lf') return '\n' + '  '.repeat(ind);
  if (style === 'crlf') return '\r\n' + '\t'.repeat(ind);
  return pick(['', ' ', '\t', '\n', '\r\n', '  ', ' \r\n\t ', '']);
}
// arrays: JSON.stringify text with optional whitespace between tokens only
function arrText(a, style) {
  const t = JSON.stringify(a);
  if (style === 'compact') return t;
  let o = '';
  let inStr = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { o += c; if (c === '\\') o += t[++i]; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    if ('[]{},:'.includes(c) && chance(0.5)) o += ws(style === 'irregular' ? 'irregular' : 'irregular', 0) + c + ws('irregular', 0);
    else o += c;
  }
  return o;
}
function write(v, style, escapes, ind) {
  if (Array.isArray(v) && v.length && Array.isArray(v[0]) && v.isEntries) {
    // unreachable: entries handled in writeObj
  }
  if (v === null || typeof v !== 'object') return typeof v === 'string' ? escStr(v, escapes) : JSON.stringify(v);
  return arrText(v, style);
}
function writeObj(entries, style, escapes, ind) {
  if (entries.length === 0) return '{' + (style === 'irregular' ? ws(style, ind) : '') + '}';
  let o = '{';
  entries.forEach(([k, v], i) => {
    o += ws(style, ind + 1) + escStr(k, escapes) + (style === 'compact' ? ':' : style === 'irregular' ? ws(style) + ':' + ws(style) : ': ');
    o += Array.isArray(v) && (v.length === 0 || Array.isArray(v[0]) === false || true) && v.__entries ? '' : '';
    o += v && v.__entries ? writeObj(v.list, style, escapes, ind + 1) : write(v, style, escapes, ind + 1);
    if (i < entries.length - 1) o += ',';
  });
  return o + ws(style, ind) + '}';
}
function wrapEntries(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  return { __entries: true, list: shuffleKeys(v).map(([k]) => [k, wrapEntries(v[k])]) };
}

const KINDS = ['log', 'sparse', 'arr', 'deep', 'keys', 'long', 'mixed', 'num', 'api', 'text', 'practice'];
export function genCase(kind, seed, scale = 1) {
  S = seed | 0 || 1;
  for (let i = 0; i < 10; i++) rnd();
  const style = pick(['compact', 'lf', 'crlf', 'irregular']);
  const escapes = chance(0.35);
  const rows = [];
  const target = { log: 5000, sparse: 1100, arr: 400, deep: 1100, keys: 1200, long: 100, mixed: 1100, num: 2400, api: 900, text: 2500, practice: 1000 }[kind];
  const n = Math.max(1, Math.round(target * scale * (0.5 + rnd())));
  // [path count, min depth, max depth, min fields, max fields, leaf kind, key style]
  const P = { log: [20, 1, 2, 0, 4, '', ''], sparse: [300, 1, 4, 2, 8, '', ''], arr: [30, 1, 2, 3, 8, 'arr', ''], deep: [0, 0, 0, 0, 0, '', ''],
    keys: [100, 1, 3, 5, 15, '', 'odd'], long: [30, 1, 2, 3, 12, 'long', 'long'], mixed: [200, 1, 3, 0, 8, 'mix', ''], num: [60, 2, 3, 5, 12, 'num', ''],
    api: [90, 1, 3, 10, 30, '', ''], text: [40, 1, 2, 5, 15, 'text', 'odd'], practice: [900, 1, 4, 3, 20, 'mix', 'odd'] }[kind];
  let paths = Array.from({ length: P[0] }, () => Array.from({ length: ri(P[1], P[2]) }, () => key(P[6] && chance(0.3) ? P[6] : '')));
  if (kind === 'deep') {
    const chains = Array.from({ length: 3 }, () => Array.from({ length: 31 }, () => key('')));
    paths = Array.from({ length: 40 }, () => { const ch = pick(chains); return ch.slice(0, ri(1, 30)).concat(key('')); });
  }
  for (let r = 0; r < n; r++) {
    let row;
    if (kind === 'log') {
      row = { ts: '2026-12-' + ri(10, 28) + 'T' + ri(10, 23) + ':00:00Z', level: pick(['info', 'warn', 'error']), msg: str(chance(0.1) ? 200 : 30), service: pick(WORDS) };
      row.context = pathRow(paths, ri(0, 4), '', kind);
    } else if (kind === 'deep') row = pathRow(paths, ri(2, 8), '', kind);
    else row = pathRow(paths, ri(P[3], P[4]), P[5], kind);
    if (chance(0.01)) row = {};
    rows.push(row);
  }
  let o = '[';
  rows.forEach((row, i) => {
    o += ws(style, 1) + writeObj(wrapEntries(row).list, style, escapes, 1);
    if (i < rows.length - 1) o += ',';
  });
  o += ws(style, 0) + ']' + (chance(0.5) ? '\n' : '');
  return o;
}

if (process.argv[1] && process.argv[1].endsWith('gen.mjs')) {
  const [dir, count = '20', seed = '1', scale = '1'] = process.argv.slice(2);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < +count; i++) {
    const kind = KINDS[i % KINDS.length];
    writeFileSync(`${dir}/g${String(i).padStart(3, '0')}-${kind}.in`, genCase(kind, +seed * 1000 + i, +scale));
  }
}
