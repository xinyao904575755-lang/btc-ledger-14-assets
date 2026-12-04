// BTC Ledger bot: trend-following on ETH / SOL / RAY quoted in BTC.
//
// Strategy (see STRATEGY.md for the full note): per asset, three EMAs of the
// log close (fast 12, slow 16, long 96 steps of 15 minutes). Buy 33% of total
// holdings when the fast EMA sits more than 0.2% above the slow EMA and the
// close is above the long EMA; sell the whole position when the fast EMA
// falls more than 0.05% below the slow EMA, when the close falls more than
// 0.2% below the long EMA, or when the close drops more than 4% under the
// peak since entry (trailing stop). No trade before step 8 (EMA warm-up);
// two steps of cooling-off after a sell. At most three positions, 33% each,
// so at most 99% of holdings is ever deployed and the rest stays in BTC.
// The exit is deliberately a touch quicker than the entry: a turn in the
// fast EMA ends a position before the slow one confirms it, while the
// long-EMA break needs a clearer move, so a marginal dip does not shake a
// position out.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way,
// nothing else on either stream:
//   - In: one closed 15-minute candle per line, quoted in BTC, keys in this
//     order and no spaces:
//       {"asset":"ETH","t":<close, ms since the epoch>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit;
//     volume is always "0". Each 15-minute step sends one line per asset in
//     the order ETH, SOL, RAY (an asset with no recorded candle gets no line,
//     and at a step where BTC has no candle no asset gets one).
//   - Out: exactly one decision per input line, for that line's asset,
//     written before the next line is sent:
//       {"action":"hold"}  |  {"action":"buy","pct":N}  |  {"action":"sell","pct":N}
//     (N a whole number 20 to 100). Any other answer counts as a hold. No
//     hello comes first and nothing comes after the last line: stdin ends.
//   - Read lines until end of input, then exit. A second line for one
//     candle, a line over 64 KiB, writing after the last line, exiting
//     before the last line is answered or over 1 MiB of stderr fails the run.
//
// What it keeps of the rules, only as far as its one question (does it hold
// this asset?) needs:
//   - An order decided on an asset's line fills at the open of that asset's
//     next candle, the next step's (t + 15 minutes). So when the asset's next
//     line closes at exactly t + 15 minutes the order filled: a buy leaves it
//     holding, a sell of 100% (floor(E x 100 / 100) worth, at least the whole
//     position) leaves it holding none. When the next line is later (the
//     asset had no candle at the next step) the order was rejected
//     (no_candle) and nothing changed. An order on the last step never
//     fills, and nothing more is read then.
//   - It does not track the BTC balance: a buy the replay rejects
//     (insufficient_btc, or zero_qty at the fill) still reads to it as held,
//     so its next down candle sends a sell 100 that the replay rejects
//     (no_position), a logged rejection and no trade. Both are rare: it holds
//     at most three positions, each bought with 33% of holdings, 99% at most.
//   - Prices are compared as integers (BigInt) for validation, and the EMAs
//     run on Math.log of the close as a double, exactly as the offline
//     tuning did. No randomness, no clock, no I/O: the same candles always
//     give the same answers, byte for byte.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot. One file, no import, erasable
// TypeScript (node 22 runs it as it is). Lines are split on "\n" alone,
// never on a lone "\r"; every line read is answered, an empty one or one it
// cannot read with a hold.

const STEP_MS = 15 * 60_000;
const FAST_SPAN = 12;
const SLOW_SPAN = 16;
const LONG_SPAN = 96;
const BUY_SPREAD = 0.002;
const SELL_SPREAD = 0.0005;
const LONG_EXIT_GAP = 0.002;
const STOP_DROP = 0.04;
const BUY_PCT = 33;
const SELL_PCT = 100;
const WARMUP_STEPS = 8;
const COOL_STEPS = 2;
const HOLD = { action: 'hold' } as const;

/** One asset's view: its three EMAs of the log close, whether it holds some,
 *  the peak log close since entry (the trailing stop's reference), the step
 *  until which rebuying is barred, and the order decided on its last line. */
interface AssetView {
  fast: number | null;
  slow: number | null;
  long: number | null;
  held: boolean;
  peak: number;
  coolUntil: number;
  pending: { side: 'buy' | 'sell'; t: number } | null;
}

const views = new Map<string, AssetView>();

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and
 * a last line with no newline is yielded too. Each is answered before the
 * next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/**
 * The decision for one candle line: buy BUY_PCT when the fast EMA is more
 * than BUY_SPREAD above the slow EMA and the close is above the long EMA
 * (and the asset is not held and not cooling off); sell SELL_PCT when held
 * and the fast EMA falls more than SELL_SPREAD below the slow EMA, the close
 * falls more than LONG_EXIT_GAP below the long EMA, or the close drops more
 * than STOP_DROP under the peak since entry; else hold. A line it cannot read (never sent by the
 * replay: not JSON, a price that is not a U64 decimal of at most 20 digits)
 * is answered hold, so it stays in lockstep whatever comes.
 */
function decide(line: string, step: number): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  let v = views.get(asset);
  if (v === undefined) {
    views.set(asset, (v = { fast: null, slow: null, long: null, held: false, peak: 0, coolUntil: -1, pending: null }));
  }
  // The order decided on this asset's previous line filled at this candle's
  // open only when this is the very next step.
  if (v.pending !== null && (t as number) === v.pending.t + STEP_MS) {
    v.held = v.pending.side === 'buy';
  }
  v.pending = null;
  const lc = Math.log(Number(close));
  const aFast = 2 / (FAST_SPAN + 1);
  const aSlow = 2 / (SLOW_SPAN + 1);
  const aLong = 2 / (LONG_SPAN + 1);
  if (v.fast === null || v.slow === null || v.long === null) {
    v.fast = lc;
    v.slow = lc;
    v.long = lc;
  } else {
    v.fast += aFast * (lc - v.fast);
    v.slow += aSlow * (lc - v.slow);
    v.long += aLong * (lc - v.long);
  }
  if (step < WARMUP_STEPS) return HOLD;
  const spread = v.fast - v.slow;
  if (v.held) {
    if (lc > v.peak) v.peak = lc;
    if (spread < -SELL_SPREAD || lc < v.long - LONG_EXIT_GAP || lc < v.peak - STOP_DROP) {
      v.pending = { side: 'sell', t: t as number };
      v.coolUntil = step + COOL_STEPS;
      v.peak = 0;
      return { action: 'sell', pct: SELL_PCT };
    }
    return HOLD;
  }
  if (step < v.coolUntil) return HOLD;
  if (spread > BUY_SPREAD && lc > v.long) {
    v.pending = { side: 'buy', t: t as number };
    v.peak = lc;
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

let step = 0;
let lastT: number | null = null;
for await (const line of stdinLines()) {
  // A new step starts when the close time moves on (all lines of one step
  // share a t); the step counter drives the warm-up and the cooling-off.
  let t: unknown = null;
  try {
    t = JSON.parse(line).t;
  } catch {
    t = null;
  }
  if (typeof t === 'number' && Number.isSafeInteger(t)) {
    if (lastT === null || t !== lastT) {
      if (lastT !== null) step += 1;
      lastT = t;
    }
  }
  // Wait for the pipe to take the answer before reading on: one line out per
  // line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line, step))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
