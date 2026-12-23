"""Load 5-minute bars from CSV, or generate synthetic ones."""
import numpy as np
import pandas as pd

NY = 'America/New_York'


def load_csv(path):
    """Read a CSV with columns t (unix seconds, bar open), o, h, l, c. A 'time' column and long names also work."""
    d = pd.read_csv(path)
    d.columns = [x.strip().lower() for x in d.columns]
    d = d.rename(columns={'time': 't', 'open': 'o', 'high': 'h', 'low': 'l', 'close': 'c'})
    missing = {'t', 'o', 'h', 'l', 'c'} - set(d.columns)
    if missing:
        raise ValueError(f'missing columns: {sorted(missing)}')
    if not pd.api.types.is_numeric_dtype(d.t):
        d['t'] = pd.to_datetime(d.t, utc=True).map(lambda x: int(x.timestamp()))
    d = d.drop_duplicates('t').sort_values('t').reset_index(drop=True)
    if ((d.h < d[['o', 'c']].max(axis=1)) | (d.l > d[['o', 'c']].min(axis=1))).any():
        raise ValueError('some bars have a high or low that does not contain the open and close')
    d['et'] = pd.to_datetime(d.t, unit='s', utc=True).dt.tz_convert(NY)
    return d


def make_sample(start='2026-01-04', days=70, seed=7):
    """Random-walk bars on the futures timetable. There is no edge in this data by construction."""
    rng = np.random.default_rng(seed)
    ts = pd.date_range(start, periods=days * 288, freq='5min', tz=NY)
    m, wd = ts.hour * 60 + ts.minute, ts.dayofweek
    is_open = ~((m >= 1020) & (m < 1080)) & (wd != 5) & ~((wd == 4) & (m >= 1020)) & ~((wd == 6) & (m < 1080))
    ts, m = ts[is_open], m[is_open]
    vol = np.where((m >= 570) & (m < 960), 26., np.where((m >= 1080) | (m < 180), 13., 17.))
    price, rows = 21000., []
    for t, v in zip(ts, vol):
        path = price + np.cumsum(rng.standard_t(4, 12) * v / np.sqrt(24))
        path = np.round(np.concatenate([[price], path]) * 4) / 4
        rows.append((int(t.timestamp()), path[0], path.max(), path.min(), path[-1]))
        price = path[-1]
    return pd.DataFrame(rows, columns=['t', 'o', 'h', 'l', 'c'])
