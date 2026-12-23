# Futures Trade Analysis

A backtesting and trade review platform for Nasdaq-100 futures (NQ). It tests a rule-based opening-range strategy, measures whether the results are better than luck, and scores the trader's own judgment in a blind test.

![Dashboard](docs/screenshot.png)

*The screenshot and demo use synthetic prices.*

## What it does

- **Event-driven engine** (`trade_analysis/engine.py`): reads closed 5-minute bars only, one position at a time, with stops, targets, a trailing profit lock, slippage and commissions.
- **Statistics, not just profit**: compares every version with random entries that use the same stop, target and trade count, and bootstraps whole nights for a 95% range.
- **Dashboard** (`docs/`): plain JavaScript and Canvas, no framework. Trade journal, chart replay, pattern breakdowns and a Monte Carlo projection.
- **Blind test**: shows 35 setups cut off at the moment of entry, records take or pass, then scores the picks against chance.
- **Tests**: known-answer trades, a no-lookahead check on every signal, and position limits.

## The strategy

1. Mark the high and low of the 14:00 to 17:00 ET candle.
2. From 18:00 to 03:00 ET, wait for price to reach one of those lines.
3. **Breakout:** price breaks a line, returns to it, rejects it, and a confirmation candle closes.
4. **Consolidation:** price rejects a line or closes back inside the range.
5. Stop up to 20 points, target 6 times the risk. At +25 points, the stop moves to +5.

## Results

34 real nights, November 2 to December 22, 2026, one contract, costs included.

| Version | Trades | Won | Net | Max drawdown |
|---|---|---|---|---|
| Take every setup, 20 pt stop | 124 | 46% | +$9,992 | $5,918 |
| Wait for a price where the stop fits past the wick | 58 | 47% | +$8,054 | $4,281 |
| Skip if the stop doesn't fit | 12 | 33% | +$846 | $1,672 |

**This is not evidence of a reliable edge.**

- The sample is small. For the 58-trade version, the bootstrap range for net result runs from about -$3,700 to +$20,500, and random entries did as well about 7% of the time.
- Results depend on what happens inside a 5-minute bar. A replay on 1-minute data agreed on 24 of the 26 trades it covered across three entry versions, but a less favorable assumption removes the profit.
- One entry filter was removed after a first run, so these nights are not a clean out-of-sample test.
- In the blind test, the trader's picks did not clearly beat chance.

The price data is licensed, so it is not included. The repo ships with random-walk data, where the strategy should show no edge.

## Run it

```bash
pip install -r requirements.txt
python -m pytest -q

python -m trade_analysis report data/sample.csv     # results with a random-entry baseline
python -m trade_analysis export data/sample.csv     # rebuild the dashboard data
python -m http.server --directory docs          # open http://localhost:8000
```

To use your own data, pass a CSV of 5-minute bars with `t` (unix seconds), `o`, `h`, `l`, `c`, covering the full overnight session. Use `--skip 2026-12-14` to leave out contract roll nights.

## Notes

Built with AI assistance (Claude). For research only, not financial advice.
