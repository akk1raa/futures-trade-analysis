from dataclasses import replace

import numpy as np
import pytest

from trade_analysis.data import NY, make_sample
from trade_analysis.engine import Cfg, manage, nights, run, signals

FREE = Cfg(slip=0, comm=0)


def bars(rows):
    a = np.array(rows, float)
    return tuple(a[:, i] for i in range(4)) + (np.arange(len(a)) * 300., np.full(len(a), 1200))


def long_trade(rows, **changes):
    """Long from 100, 10 points of risk, target 160."""
    return manage(bars(rows), 0, 1, 100, 10, 160, len(rows), replace(FREE, **changes))[:3]


@pytest.fixture(scope='module')
def market():
    d = make_sample(days=30)
    import pandas as pd
    d['et'] = pd.to_datetime(d.t, unit='s', utc=True).dt.tz_convert(NY)
    return nights(d)


def test_stop_and_target():
    assert long_trade([[100, 105, 89, 95]]) == (90, 0, 'stop')
    assert long_trade([[100, 161, 99, 160]]) == (160, 0, 'target')


def test_gap_through_stop_fills_at_open():
    assert long_trade([[80, 161, 79, 160]])[0] == 80


def test_profit_lock_needs_25_points():
    assert long_trade([[100, 124, 99, 120], [120, 121, 100, 101], [101, 101, 80, 85]])[2] == 'stop'
    assert long_trade([[100, 126, 99, 120], [120, 121, 100, 101]]) == (105, 1, 'lock')


def test_short_mirrors_long():
    assert manage(bars([[100, 101, 74, 76], [76, 96, 75, 95]]), 0, -1, 100, 10, 40, 2, FREE)[:3] == (95, 1, 'lock')


def test_order_inside_a_bar_matters():
    wide = [[100, 170, 85, 100]]
    assert long_trade(wide, path='worst')[2] == 'stop'
    assert long_trade(wide, path='best')[2] == 'target'


def test_no_lookahead(market):
    """Cutting the data right after a signal must not change the signal."""
    ns, A = market
    checked = 0
    for n in ns:
        for s in signals(n, A, Cfg()):
            cut = tuple(a[:s[0] + 1] for a in A)
            assert s in signals(dict(n, end=s[0] + 1), cut, Cfg())
            checked += 1
    assert checked > 50


def test_one_position_at_a_time_and_trade_cap(market):
    ns, A = market
    t, _ = run(ns, A, Cfg(entry='fixed', max_trades=3))
    assert t.groupby('date').size().max() <= 3
    for _, g in t.groupby('date'):
        assert (g.entry_t.values[1:] >= g.exit_t.values[:-1]).all()
    assert (t.risk <= 20).all()
