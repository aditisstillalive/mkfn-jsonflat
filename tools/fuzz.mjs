// Compare flatten.cjs against tools/ref.mjs byte for byte: on given files, or on generated cases.
// Usage: node tools/fuzz.mjs [files...]   |   node tools/fuzz.mjs --gen <count> [seed] [scale]
// JSONFLAT_IMPL=<path> tests another implementation with the same exports.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { flatten } from './ref.mjs';
import { genCase } from './gen.mjs';

process.env.JSONFLAT_MAIN = '0'; // load the module without running its main()
const IMPL = createRequire(import.meta.url)(process.env.JSONFLAT_IMPL || '../flatten.cjs');
const { flattenBuffer } = IMPL;
if (IMPL.warmUp) IMPL.warmUp(); // test the compiled code the entry really runs
const KINDS = ['log', 'sparse', 'arr', 'deep', 'keys', 'long', 'mixed', 'num', 'api', 'text', 'practice'];

let bad = 0;
let n = 0;
function check(name, buf) {
  n++;
  const want = Buffer.from(flatten(buf.toString('utf8')), 'utf8');
  const got = flattenBuffer(buf);
  if (!want.equals(got)) {
    bad++;
    let i = 0;
    while (i < want.length && want[i] === got[i]) i++;
    const around = (x) => JSON.stringify(Buffer.from(x.subarray(Math.max(0, i - 60), i + 60)).toString());
    console.log(`MISMATCH ${name} at byte ${i}\n want: ${around(want)}\n got:  ${around(got)}`);
  }
}

const a = process.argv.slice(2);
if (a[0] === '--gen') {
  const count = +(a[1] || 50);
  const seed = +(a[2] || 7);
  const scale = +(a[3] || 0.2);
  for (let i = 0; i < count; i++) {
    check(`gen seed=${seed} i=${i}`, Buffer.from(genCase(KINDS[i % KINDS.length], seed * 100003 + i, scale), 'utf8'));
  }
} else for (const f of a) check(f, readFileSync(f));
console.log(`${n - bad}/${n} identical`);
process.exit(bad ? 1 : 0);
