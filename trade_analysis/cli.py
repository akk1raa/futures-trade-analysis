"""Command line: make sample data, print a report, export results for the dashboard."""
import argparse
import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd

from .data import load_csv, make_sample
from .engine import Cfg, nights, run, stats

VERSIONS = {'all': Cfg(entry='fixed', max_trades=7), 'limit': Cfg(entry='limit'), 'fixed': Cfg(entry='fixed'), 'fits': Cfg(entry='fits')}


def random_baseline(ns, A, trades, n_sims=500, seed=1):
    """Average R of random entries: same nights, trade counts, stop, target and lock."""
    m, rng, per = A[5], np.random.default_rng(seed), trades.groupby('date').size()
    cfg, out = replace(Cfg(entry='fixed'), max_trades=int(per.max())), []
    for _ in range(n_sims):
        sig = {}
        for n in ns:
            k = int(per.get(n['date'], 0))
            pool = [i for i in range(n['i0'], n['end'] - 1) if not 1080 <= m[i] < 1165]
            sig[n['date']] = [(int(i), int(rng.choice([1, -1])), 'consolidation', 0.) for i in sorted(rng.choice(pool, k, replace=False))]
        out.append(run(ns, A, cfg, sig)[0].R.mean())
    return np.array(out)


def bootstrap(ns, trades, n_sims=10000, seed=1):
    """95% range for the net result, resampling whole nights so trades from one night stay together."""
    by = trades.groupby('date').usd.sum().reindex([n['date'] for n in ns]).fillna(0).values
    rng = np.random.default_rng(seed)
    return np.percentile(rng.choice(by, (n_sims, len(by))).sum(axis=1), [2.5, 97.5])


def report(ns, A):
    rows = []
    for name, cfg in VERSIONS.items():
        t, _ = run(ns, A, cfg)
        if not len(t):
            continue
        s, base, (lo, hi) = stats(t, len(ns)), random_baseline(ns, A, t), bootstrap(ns, t)
        rows.append({'version': name, 'trades': s['n'], 'win %': s['win'], 'net $': s['usd'], '95% low': round(lo), '95% high': round(hi),
                     'max drawdown $': s['dd'], 'losing streak': s['streak'], 'random does as well %': round((base >= t.R.mean()).mean() * 100, 1)})
    print(f'{len(ns)} nights, 1 contract, fees and slippage included\n')
    print(pd.DataFrame(rows).to_string(index=False))


def four_hour(d, A, n):
    O, H, L, C, t = A[:5]
    groups = {}
    for i in range(max(0, n['i0'] - 18 * 48), n['i0']):
        et = d.et.iloc[i]
        groups.setdefault(((et + pd.Timedelta(hours=6)).date(), int((et.hour * 60 + et.minute - 1080) % 1440 // 240)), []).append(i)
    bars = [[float(O[v[0]]), float(H[v].max()), float(L[v].min()), float(C[v[-1]])] for v in groups.values()]
    return dict(date=n['date'], b=bars[-18:], q=[k[1] for k in groups][-18:])


def export(d, ns, A, out):
    O, H, L, C, t = A[:5]
    out, trades, caps = Path(out), [], []
    for name, cfg in VERSIONS.items():
        T, _ = run(ns, A, cfg)
        for r in T.itertuples():
            trades.append(dict(id=f'{name}-{r.entry_t}', mode=name, date=r.date, kind=r.kind, dir=int(r.dir), bias=int(r.bias), t=int(r.entry_t), entry=float(r.entry),
                               risk=round(float(r.risk), 2), target=float(r.target), exit=float(r.exit), xt=int(r.exit_t), why=r.why, mfe=round(float(r.mfe)), usd=float(r.usd), R=round(float(r.R), 2)))
        if name != 'all':
            caps += [dict(mode=name, max=k, **stats(run(ns, A, replace(cfg, max_trades=k))[0], len(ns))) for k in range(2, 8)]
    last = {}
    for x in trades:
        last[x['date']] = max(last.get(x['date'], 0), x['xt'])
    bars = []
    for n in ns:
        a, z = n['i0'] - 36, min(max(n['end'], int(np.searchsorted(t, last.get(n['date'], 0))) + 7), n['flat'], len(t))
        bars.append(dict(date=n['date'], hi=float(n['hi']), lo=float(n['lo']), bias=n['bias'], t0=[int(x) for x in t[a:z]], b=[[float(O[i]), float(H[i]), float(L[i]), float(C[i])] for i in range(a, z)]))
    pool = [x for x in trades if x['mode'] == 'all']
    pick = np.random.default_rng(3).permutation(len(pool))[:35]
    blind = [dict(pool[i], id=f"b-{pool[i]['t']}") for i in pick]
    h4 = [four_hour(d, A, n) for n in ns if n['date'] in {x['date'] for x in blind}]
    num = lambda x: x.item() if hasattr(x, 'item') else str(x)
    for f, rows in (('bt-nights', bars), ('bt-trades', trades), ('bt-caps', caps), ('bt-blind', blind), ('bt-h4', h4)):
        (out / f'{f}.json').write_text('[\n' + ',\n'.join(json.dumps(r, separators=(',', ':'), default=num) for r in rows) + '\n]\n')
    print(f'wrote {len(bars)} nights and {len(trades)} trades to {out}')


def main():
    p = argparse.ArgumentParser(prog='trade_analysis', description=__doc__)
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('sample', help='write synthetic bars to a CSV')
    s.add_argument('csv')
    for name, text in (('report', 'print results with a random-entry baseline'), ('export', 'write JSON for the dashboard')):
        q = sub.add_parser(name, help=text)
        q.add_argument('csv')
        q.add_argument('--skip', nargs='*', default=[], help='nights to leave out, such as contract rolls (YYYY-MM-DD)')
        if name == 'export':
            q.add_argument('--out', default='docs')
    a = p.parse_args()
    if a.cmd == 'sample':
        make_sample().to_csv(a.csv, index=False)
        return print('wrote', a.csv)
    d = load_csv(a.csv)
    ns, A = nights(d, skip=tuple(a.skip))
    report(ns, A) if a.cmd == 'report' else export(d, ns, A, a.out)
