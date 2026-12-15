// Hand-built extremes, each checked against the reference: deep nesting at the 32-level bound,
// NUL and built-in-property keys, every escape form, empty objects, wide rows, 4 MiB inputs.
// Usage: node tools/edge.mjs   (JSONFLAT_IMPL=<path> tests another implementation)
import { createRequire } from 'node:module';
import { flatten } from './ref.mjs';

process.env.JSONFLAT_MAIN = '0';
const IMPL = createRequire(import.meta.url)(process.env.JSONFLAT_IMPL || '../flatten.cjs');
IMPL.warmUp?.();

const cases = {};
// 32 levels: the outer array is level 1, the row level 2, then 30 nested objects
let deep = '1';
for (let i = 30; i >= 1; i--) deep = `{"k${i}":${deep},"v${i}":"x${i}"}`;
cases.deep32 = `[${deep},{"k1":{"k2":[[[[[[1]]]]]]}}]`;
cases.oddKeys = JSON.stringify([
  { '__proto__': 1, constructor: 2, toString: { valueOf: 3 }, 'a\u0000b': 4, '\u0000': 5, 'x.y': 6 },
  { x: { y: 7 }, hasOwnProperty: null },
]);
cases.escapes =
  '[{"\\u0041\\u00e9\\u20AC\\uD83D\\uDE00\\"\\\\\\/\\b\\f\\n\\r\\t":"\\u0022\\u002c\\u000a\\u000d\\"\\\\\\/\\b\\f\\n\\r\\t\\ud83d\\ude00",' +
  ' "q":"\\u0022", "c":"\\u002c", "n":"a\\nb", "plain":"\\u0041"}]';
cases.emptyish = '[ {} , { "a" : { } } , { "b" : { "c" : { } } } , {"d":[]} , {"e":""} , {"f":null} ]';
cases.wide = JSON.stringify([Object.fromEntries(Array.from({ length: 3000 }, (_, i) => ['c' + i, i])), { c5: 'x' }, {}]);
cases.manyRows = JSON.stringify(Array.from({ length: 60000 }, (_, i) => ({ i, s: i % 7 ? 'a,b' : 'q"q', z: i % 3 ? null : [i, 'x'] })));
cases.longKey = JSON.stringify([{ ['k'.repeat(5000)]: { ['é'.repeat(3000)]: 'v'.repeat(100000) } }]);
// arrays hold JSON.stringify text (so é raw, never é) with any whitespace between tokens
cases.arraysWs = '[{"a":[ 1 , [ "x , y" , { "k" : "v\\"w" } ] , [ ] ],"b":\r\n[\t"é" ]}]';
cases.crlfIndented = JSON.stringify(JSON.parse(cases.emptyish.replace(/\s/g, '')), null, '\t').replace(/\n/g, '\r\n');
let big = '[';
for (let i = 0; big.length < 4_100_000; i++) {
  big += (i ? ',' : '') + JSON.stringify({ id: i, user: { name: 'n' + i, tags: ['a', 'b'] }, msg: 'line1\nline2, "q"', v: i / 7 });
}
cases.big4M = big + ']';

let bad = 0;
for (const [name, text] of Object.entries(cases)) {
  const want = Buffer.from(flatten(text), 'utf8');
  const t0 = performance.now();
  const got = IMPL.flattenBuffer(Buffer.from(text, 'utf8'));
  const ms = performance.now() - t0;
  const ok = want.equals(Buffer.from(got.buffer, got.byteOffset, got.length));
  if (!ok) bad++;
  const size = (x) => String(x).padStart(9);
  console.log(`${ok ? 'ok ' : 'BAD'} ${name.padEnd(14)} in ${size(text.length)} out ${size(want.length)} ${ms.toFixed(1)}ms`);
}
process.exit(bad ? 1 : 0);
