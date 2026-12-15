#!/usr/bin/env python3
"""Compare configurations of one entry by process CPU (user+sys), interleaved, min and median of N.
Usage: bench2.py ROUNDS 'glob' ... -- 'label|ENV=V|ENV2=V' ...   (entry = this repo's main.ts;
ENTRY=<dir> in a config runs another entry dir; label 'null' runs an empty main.ts)"""
import os, sys, glob, subprocess, tempfile, shutil, statistics
a = sys.argv[1:]; rounds = int(a[0]); sep = a.index('--')
inputs = sorted(f for g in a[1:sep] for f in glob.glob(g))
repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(); nulld = os.path.join(tmp, 'null'); os.makedirs(nulld)
open(os.path.join(nulld, 'main.ts'), 'w').write('\n')
cfgs = []
for c in a[sep + 1:]:
    parts = c.split('|'); env = dict(p.split('=', 1) for p in parts[1:])
    d = nulld if parts[0] == 'null' else env.pop('ENTRY', repo)
    cfgs.append((parts[0], d, env))
res = {(c[0], f): [] for c in cfgs for f in inputs}
for r in range(rounds):
    for f in inputs:
        ind = os.path.join(tmp, 'in'); outd = os.path.join(tmp, 'out')
        shutil.rmtree(ind, True); os.makedirs(ind); os.makedirs(outd, exist_ok=True)
        shutil.copy(f, os.path.join(ind, 'case.in'))
        for label, d, env in cfgs:
            e = dict(os.environ, MAKEFUN_INPUT_DIR=ind, MAKEFUN_OUTPUT_DIR=outd, **env)
            p = subprocess.Popen(['node', 'main.ts'], cwd=d, env=e)
            _, st, ru = os.wait4(p.pid, 0)
            if st != 0: print('FAIL', label, f, file=sys.stderr)
            res[(label, f)].append((ru.ru_utime + ru.ru_stime) * 1000)
names = [os.path.basename(f)[:8] for f in inputs]
print('%-28s %8s %8s | %s' % ('config', 'sum-min', 'sum-med', ' '.join('%8s' % n for n in names)))
for label, d, env in cfgs:
    mins = [min(res[(label, f)]) for f in inputs]; meds = [statistics.median(res[(label, f)]) for f in inputs]
    print('%-28s %8.1f %8.1f | %s' % (label[:28], sum(mins), sum(meds), ' '.join('%8.1f' % m for m in mins)))
shutil.rmtree(tmp)
