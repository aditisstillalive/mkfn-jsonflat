#!/usr/bin/env python3
"""CPU benchmark: run each entry dir's `node main.ts` on each input, many rounds, interleaved.
Prints median user+sys CPU ms per (entry, input) and the total over inputs, net of the first entry
if it is named 'null'. Usage: bench.py ROUNDS INPUT_DIR_GLOB... -- ENTRY_DIR..."""
import os, sys, glob, subprocess, tempfile, shutil, statistics
a = sys.argv[1:]
rounds = int(a[0]); sep = a.index('--')
inputs = sorted(f for g in a[1:sep] for f in glob.glob(g))
entries = a[sep + 1:]
tmp = tempfile.mkdtemp()
res = {(e, f): [] for e in entries for f in inputs}
for r in range(rounds):
    for f in inputs:
        ind = os.path.join(tmp, 'in'); outd = os.path.join(tmp, 'out')
        shutil.rmtree(ind, True); os.makedirs(ind); os.makedirs(outd, exist_ok=True)
        shutil.copy(f, os.path.join(ind, 'case.in'))
        for e in entries:
            env = dict(os.environ, MAKEFUN_INPUT_DIR=ind, MAKEFUN_OUTPUT_DIR=outd)
            p = subprocess.Popen(['node', 'main.ts'], cwd=e, env=env)
            _, st, ru = os.wait4(p.pid, 0)
            if st != 0: print('FAIL', e, f, file=sys.stderr)
            res[(e, f)].append((ru.ru_utime + ru.ru_stime) * 1000)
tot = {}
for e in entries:
    tot[e] = sum(statistics.median(res[(e, f)]) for f in inputs)
base = tot[entries[0]] if os.path.basename(entries[0].rstrip('/')) == 'null' else 0
for e in entries:
    per = ' '.join('%6.1f' % (statistics.median(res[(e, f)]) - (statistics.median(res[(entries[0], f)]) if base else 0)) for f in inputs)
    print('%-40s total %8.1f ms  net %8.1f  | %s' % (e[-40:], tot[e], tot[e] - base, per))
shutil.rmtree(tmp)
