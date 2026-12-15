# mkfn-jsonflat

[![bounty](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/aditisstillalive/mkfn-jsonflat/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/aditisstillalive/mkfn-jsonflat/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

An entry for the make.fun bounty **Fastest Nested JSON Flattener to Dotted CSV**: flatten a JSON
array of objects into one CSV table with dotted column names, byte-exact, in the least CPU time.
Plain JavaScript on Node.js 22, standard library only.

## Layout

| file | role |
| --- | --- |
| `main.ts` | the entrypoint (`node main.ts`): one `require`, so Node's TypeScript stripper has almost nothing to strip |
| `flatten.cjs` | the flattener: a byte scanner over the input that never calls `JSON.parse` |
| `tools/ref.mjs` | plain reference (`JSON.parse`, a `Map` walk, `JSON.stringify`, default sort): the test oracle |
| `tools/gen.mjs` | seeded generator of inputs shaped like the ten sealed test kinds, in every whitespace and escape style |
| `tools/fuzz.mjs` | byte-for-byte comparison of `flatten.cjs` with the reference, on files or generated cases |
| `tools/edge.mjs` | hand-built extremes: 32-level nesting, `__proto__`/NUL keys, every escape, 3,000 columns, 4 MiB |
| `tools/bench.py` | whole-run CPU benchmark (user+sys of the process and its threads), configurations interleaved |

## How it works

1. **Scan.** One pass over the UTF-8 bytes. Each key is copied (escapes decoded only where present)
   onto a path buffer while an FNV-1a hash runs along the dotted path, so `{"a.b":1}` and
   `{"a":{"b":1}}` reach the same column without a JS string being made. Each leaf becomes a cell
   record `(column << 3 | kind, start, end)` that points into the input; its kind says how it is
   written (as is, quoted for a comma, with escapes to decode, or an array with or without
   whitespace and quotes), found while the scan passes over it.
2. **Header.** The column names are the only strings built; the engine's default string sort
   orders them (UTF-16 code units), and a `Map` turns names back into column ids.
3. **Write.** Each row's cells are put in column order (a short insertion sort) and their bytes
   copied straight into one output buffer: numbers, booleans and plain strings as they are, strings
   with escapes decoded on the way, arrays with the whitespace between tokens dropped and quotes
   doubled. Runs of empty cells are written with `TypedArray.prototype.fill`.

## Where the CPU goes, and the JIT plan

A run lasts tens of milliseconds and every thread's CPU counts, so the cost that matters most after
Node's own start is V8's optimizing compiler, not the scan itself. So:

* The hot functions first run on a tiny built-in input (`WARM`) that takes every branch, so their
  type feedback is complete. Each is then compiled by TurboFan **once, synchronously**, before the
  real input is read (`%OptimizeFunctionOnNextCall`, with `--allow-natives-syntax` turned on at run
  time). No time is spent in the slow tiers on real data, nothing deoptimizes or compiles twice, and
  no compiler thread runs beside slow code.
* Helpers for escapes and for arrays with whitespace are compiled only when the input has enough
  of them to repay the compile.
* TurboFan passes that cost more compile time than this short run earns back are turned off:
  inlining, loop peeling, load and store elimination, escape analysis.
* V8 flags are set through the `v8` binding: `require('v8')` would also load all of Node's streams
  (about 4 ms of CPU).

## Testing

```sh
node tools/fuzz.mjs --gen 300 7 0.15                        # 300 generated cases vs the reference
node tools/gen.mjs /tmp/gen 33 1 1.5 && node tools/fuzz.mjs /tmp/gen/*.in   # full-size cases
node tools/edge.mjs                                         # extremes
python3 tools/bench.py 9 '/tmp/gen/*.in' -- null mine      # CPU per run, against an empty main.ts
```

License: MIT.
