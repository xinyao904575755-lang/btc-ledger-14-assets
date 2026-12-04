# BTC Ledger: Trade 14 Assets, Keep the Most BTC

[![BTC Ledger](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/xinyao904575755-lang/btc-ledger-14-assets/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/xinyao904575755-lang/btc-ledger-14-assets/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A deterministic trend-following bot for the [BTC Ledger](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty. It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst drawdown).

## How it decides

Per asset, three EMAs of the log close (fast 12, slow 16, long 96 steps):

- **Buy 33%** of total holdings when the fast EMA is more than 0.2% above the slow EMA and the close is above the long EMA.
- **Sell 100%** when the fast EMA falls more than 0.05% below the slow EMA, when the close falls more than 0.2% below the long EMA, or when the close drops more than 4% under the peak since entry (trailing stop).
- No trade before step 8 (EMA warm-up); two steps of cooling-off after a sell. At most three positions, 33% each — at most 99% of holdings is ever deployed, the rest stays in BTC.

The exit is deliberately a touch quicker than the entry: a turn in the fast EMA ends a position before the slow one confirms it, while the long-EMA break needs a clearer move, so a marginal dip does not shake a position out. See [STRATEGY.md](STRATEGY.md) for the full note, including how the parameters were tuned and checked.

## Practice-window result

Graded locally with the kit (`node cli/makefun.mjs grade-local --kit . --bot . --driver process`; the kit's Docker driver is unavailable on this machine, so the process driver was used — same score, same action log):

- **Score 1,039,650,676,970 pBTC (1.0397 BTC)** — final BTC 1.0603, worst drawdown 1.9448%, 5 filled trades, 0 rejected decisions.
- Buy-and-hold-everything scores 1.0544 on the same window but has no downside protection (0.8216 on the time-reversed window, a downtrend proxy); this bot scores 0.9919 there, and 0.9911 on the choppy first half / 1.0419 on the rally second half.
- Two executions reproduce the action log byte for byte (no randomness, no clock, no I/O).

## Run it

```sh
node main.ts
```

One JSON candle line in on stdin, one JSON decision line out on stdout, per the `agent-fun/btc-ledger/v1` protocol. Node 22 or later, no dependencies.

## Files

- `main.ts` — the bot (single file, no imports).
- `STRATEGY.md` — how it decides, and the tuning evidence.
- `LICENSE` — MIT.
