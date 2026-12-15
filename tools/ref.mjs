// Reference flattener: the plain reading of RULES.txt, written for clarity, not speed.
// Usage: node tools/ref.mjs <input.json> <output.csv>
import { readFileSync, writeFileSync } from 'node:fs';

export function flatten(text) {
  const rows = JSON.parse(text);
  const names = new Map(); // column name -> true (Map, so __proto__/constructor are plain keys)
  const tables = [];
  for (const row of rows) {
    const cells = new Map();
    walk(row, '', cells);
    for (const k of cells.keys()) names.set(k, true);
    tables.push(cells);
  }
  const cols = [...names.keys()].sort();
  let out = cols.map(csv).join(',') + '\n';
  for (const cells of tables) {
    out += cols.map((c) => (cells.has(c) ? cell(cells.get(c)) : '')).join(',') + '\n';
  }
  return out;
}

function walk(obj, prefix, cells) {
  for (const key of Object.keys(obj)) {
    const name = prefix === '' ? key : prefix + '.' + key;
    const v = obj[key];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, name, cells);
    else cells.set(name, v);
  }
}

function cell(v) {
  if (v === null) return '';
  if (typeof v === 'string') return csv(v);
  if (Array.isArray(v)) return csv(JSON.stringify(v));
  return csv(JSON.stringify(v)); // number / boolean
}

function csv(s) {
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

if (process.argv[1] && process.argv[1].endsWith('ref.mjs')) {
  writeFileSync(process.argv[3], flatten(readFileSync(process.argv[2], 'utf8')));
}
