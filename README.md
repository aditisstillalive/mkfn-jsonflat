# mkfn-jsonflat

[![bounty](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/aditisstillalive/mkfn-jsonflat/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/aditisstillalive/mkfn-jsonflat/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

An entry for the make.fun bounty **Fastest Nested JSON Flattener to Dotted CSV**: flatten a JSON
array of objects into one CSV table with dotted column names, byte-exact, in the least CPU.

## Layout

| file | role |
| --- | --- |
| `main.ts` | the entrypoint (`node main.ts`); one line, so Node's TypeScript stripper has almost nothing to strip |
| `flatten.cjs` | the flattener: a byte scanner over the input that never calls `JSON.parse` |
| `tools/ref.mjs` | plain reference (`JSON.parse` + `Map` walk + `JSON.stringify`), the oracle for testing |
| `tools/gen.mjs` | seeded generator of inputs shaped like the sealed test kinds, in every whitespace/escape style |
| `tools/fuzz.mjs` | byte-for-byte comparison of `flatten.cjs` against the reference |

## How it works

1. **Scan (pass 1).** One loop over the UTF-8 bytes. Each key is decoded (escapes only when present)
   onto a path buffer, and an FNV-1a hash is carried along the dotted path, so `{"a.b":1}` and
   `{"a":{"b":1}}` land in the same column without building a JS string. Each leaf becomes a cell
   record `(column, start, end, kind)` that points into the input.
2. **Header.** The only strings made are the column names, sorted with JavaScript's default
   UTF-16 order.
3. **Write (pass 2).** Each row's cells are put in column order and their bytes copied straight
   from input to one output buffer: numbers, booleans and plain strings as they are; strings with
   escapes decoded on the fly; arrays copied with inter-token whitespace dropped and quotes
   doubled. Quoting is decided from flags found during the scan.

## Testing

```sh
node tools/fuzz.mjs --gen 600 3 0.15      # 600 generated cases vs the reference
node tools/gen.mjs /tmp/gen 22 1 && node tools/fuzz.mjs /tmp/gen/*.in   # full-size cases
```

License: MIT.
