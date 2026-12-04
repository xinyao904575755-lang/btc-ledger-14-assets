# Strategy: BTC Ledger bot

## The problem

The bot starts with 1 BTC and trades ETH, SOL and RAY quoted in BTC on
15-minute candles (288 steps, 72 hours). Every trade pays a 0.3% fee and
must be 20–100% of total holdings. The score is final BTC × (1 − worst
drawdown), so a strategy must both gain and avoid giving back. Holding BTC
scores exactly 1.0 but takes no prize (no filled trade), and the house
momentum baseline scores 0.6209 — it churns 440 trades and pays 0.232 BTC in
fees. Fees punish churn: a good entry here makes few, high-conviction trades.

## The bot

Per asset, three exponential moving averages of the log close:

- fast EMA, span 12 steps (3 hours)
- slow EMA, span 16 steps (4 hours)
- long EMA, span 96 steps (24 hours)

**Entry (flat):** buy 33% of total holdings when the fast EMA is more than
0.2% above the slow EMA (`spread > 0.002`) and the close is above the long
EMA. The long EMA is the regime filter: no buying into a day-long downtrend.

**Exit (holding):** sell 100% when any of these fires:

- the fast EMA falls more than 0.05% below the slow EMA — the trend turned;
- the close falls more than 0.2% below the long EMA — the regime broke;
- the close drops more than 4% under the highest close since entry —
  trailing stop, the drawdown brake.

**Guards:** no trade before step 8 (EMAs need warm-up); two steps of
cooling-off after a sell, so a whipsaw exit cannot re-enter on the next
candle; at most three positions of 33% each, so at most 99% of holdings is
ever deployed and the rest stays in BTC.

The exit is deliberately a touch quicker than the entry: a turn in the fast
EMA ends a position before the slow one confirms it, while the long-EMA
break needs a clearer move, so a marginal dip does not shake a position out.
That asymmetry came out of the tuning below (v2).

## Why this shape

The practice window (2026-12-01 to 2026-12-04) is mostly chop for the first
two days, then a strong rally in the last ~18 hours as BTC flushed and alts
outperformed it (+9.5% ETH, +7.1% SOL, +9.9% RAY vs BTC over the window).
A strategy that buys the rally early and sits through the chop wins; one
that trades every 15-minute wiggle loses to fees. The EMA cross with a
0.2% spread threshold is slow enough to ignore chop and fast enough to
catch a multi-hour rally within a few steps of its start.

## Tuning evidence (offline replica of the house engine, exact integer math)

All numbers are the practice window unless noted. The replica was verified
against the kit's own grader: the shipped `main.ts` reproduces its score
exactly (see below).

| Config | Practice score | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| House momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |
| Buy-and-hold 33% each from step 0 | 1.0544 | 1.0809 | 2.45% | 3 |
| v1 (exit: spread −0.1%, long gap 0.1%) | 1.0378 | 1.0584 | 1.94% | 5 |
| **v2 shipped (exit: spread −0.05%, long gap 0.2%)** | **1.0397** | **1.0603** | **1.94%** | **5** |

Robustness checks for the shipped v2 (same parameters, no retuning):

- Time-reversed window (a downtrend proxy: the rally becomes a plunge):
  score 0.9919, 4 trades — it stays mostly in BTC instead of riding the
  slide down (buy-and-hold scores 0.8216 there).
- First half (chop): 0.9911, 1 trade. Second half (rally): 1.0419, 3 trades.
- Parameter sensitivity is flat around the chosen point: buy spread
  0.0015–0.0025, trailing stop 0.03–0.10 and warm-up 4–32 steps all score
  within ~0.01 of the shipped values, so the result is not a knife-edge fit
  to one threshold.

## Revision history

- **v1:** EMA cross 12/16/96, buy spread 0.2%, sell spread 0.1%, long-EMA
  exit gap 0.1%, trailing stop 4%, 33% per buy. Practice 1.0378.
- **v2 (shipped):** exit tuned — sell spread 0.1% → 0.05% (exit sooner when
  the fast EMA turns) and long-EMA exit gap 0.1% → 0.2% (require a clearer
  break of the day trend). Practice 1.0397, reversed window 0.9911 → 0.9919,
  halves unchanged. A Donchian-breakout variant was tried and rejected: it
  scored 0.9923 on the practice window once the evaluation data was fixed
  (it had looked better only because of a timestamp bug in the test harness
  that broke fill tracking).

## Determinism

No randomness, no clock, no network, no file I/O. The bot is a pure
function of the candle lines it has seen: the same window always gives the
same answers. The kit's grader runs every entry twice and requires the two
action logs to match byte for byte; this bot's two runs reproduce exactly
(`L1 regrade reproduced byte for byte`), and a second grading invocation
gives the same `action_log_sha256`.
