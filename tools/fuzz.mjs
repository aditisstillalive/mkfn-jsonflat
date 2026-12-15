// Compare flatten.cjs against tools/ref.mjs: on given files, or on freshly generated cases.
// Usage: node tools/fuzz.mjs [files...]   |   node tools/fuzz.mjs --gen <count> [seed] [scale]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { flatten } from './ref.mjs';
import { genCase } from './gen.mjs';
process.env.JSONFLAT_MAIN = '0';
const IMPL = createRequire(import.meta.url)(process.env.JSONFLAT_IMPL || '../flatten.cjs');
const { flattenBuffer } = IMPL;
if (IMPL.warmUp) IMPL.warmUp();
const KINDS = ['log', 'sparse', 'arr', 'deep', 'keys', 'long', 'mixed', 'num', 'api', 'text', 'practice'];
let bad = 0, n = 0;
function check(name, buf) {
  n++;
  const want = Buffer.from(flatten(buf.toString('utf8')), 'utf8');
  const got = flattenBuffer(buf);
  if (!want.equals(got)) {
    bad++;
    let i = 0; while (i < want.length && want[i] === got[i]) i++;
    console.log(`MISMATCH ${name} at byte ${i}\n want: ${JSON.stringify(want.subarray(Math.max(0, i - 60), i + 60).toString())}\n got:  ${JSON.stringify(Buffer.from(got.subarray(Math.max(0, i - 60), i + 60)).toString())}`);
  }
}
const a = process.argv.slice(2);
if (a[0] === '--gen') {
  const count = +(a[1] || 50), seed = +(a[2] || 7), scale = +(a[3] || 0.2);
  for (let i = 0; i < count; i++) check(`gen seed=${seed} i=${i}`, Buffer.from(genCase(KINDS[i % KINDS.length], seed * 100003 + i, scale), 'utf8'));
} else for (const f of a) check(f, readFileSync(f));
console.log(`${n - bad}/${n} identical`);
process.exit(bad ? 1 : 0);
