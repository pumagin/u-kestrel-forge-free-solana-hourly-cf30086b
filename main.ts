// Kestrel Rotation: a regime-scaled, volatility-normalised momentum rotation
// for the solana-bars-1h replay (hello / batch / orders, one reply per bar).
//
// Idea, in one paragraph: start broadly invested so the first hours are not
// missed, then every six hourly bars rank the universe by a blend of 6h and
// 18h returns divided by recent hourly volatility, keep only the strongest
// three names, and scale total exposure by market breadth (the median 18h
// return): near-full when breadth is positive, about three quarters when it
// is mildly negative, and only a fifth when the whole complex is falling
// hard. A 5%-of-equity no-trade band keeps fee churn down, a 7% loss versus
// average cost exits a name outright, and sells are sent one bar before the
// buys they fund because sell proceeds cannot fund buys in the same reply.
//
// Everything is deterministic: no clock, no environment, no randomness. The
// only inputs are the bars and account state the harness sends.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const SLIPPAGE_BPS = 800;
const INITIAL_WEIGHT = 0.135; // per symbol on the first tradable bar
const REBALANCE_EVERY = 6; // bars
const FIRST_REBALANCE = 12; // tradable bars of history before rotating
const KEEP = 3; // strongest names held after a rotation
const BAND = 0.05; // ignore target drifts under 5% of equity; wider tested worse on dev
const STOP_LOSS = 0.07; // exit a position 7% under its average cost
const MAX_WEIGHT = 0.25; // matches the harness cap, applied to targets too

const closes = new Map<string, number[]>();
let pendingTargets: Map<string, number> | null = null;
let started = false;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function retOver(history: number[], bars: number): number {
  if (history.length < 2) return 0;
  const back = Math.min(bars, history.length - 1);
  const then = history[history.length - 1 - back]!;
  return then > 0 ? history[history.length - 1]! / then - 1 : 0;
}

function hourlyVol(history: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, history.length - 18); i < history.length; i++) {
    if (history[i - 1]! > 0 && history[i]! > 0) rets.push(Math.log(history[i]! / history[i - 1]!));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance);
}

await runBars({
  onBatch(state, batch) {
    // Record every close first: warm-up bars are history, never orders.
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const price = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      const history = closes.get(bar.symbol) ?? [];
      history.push(price);
      closes.set(bar.symbol, history);
    }
    if (state.warmingUp) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
    if (symbols.length === 0) return [];
    const equityUsd = Number(state.equity) / 1e6;
    const cashUsd = Number(state.cash) / 1e6;
    const minNotionalUsd = Number(BigInt(state.hello.fees.min_notional_quote_units)) / 1e6;
    const tradableSeq = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];

    const positionUsd = (symbol: string): number => {
      const pos = state.positions.get(symbol);
      return pos ? Number(state.value(symbol, pos.qty)) / 1e6 : 0;
    };
    const buy = (symbol: string, usd: number): void => {
      const spend = Math.min(usd, cashUsd - orders.reduce((a, o) => a + (o.side === 'buy' ? Number(o.notional_quote_units) / 1e6 : 0), 0));
      if (spend < Math.max(minNotionalUsd, 10)) return;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(spend * 1e6)),
        max_slippage_bps: SLIPPAGE_BPS,
      });
    };
    const sellFraction = (symbol: string, fraction: number): void => {
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty === 0n || fraction <= 0) return;
      const qty = fraction >= 0.999 ? pos.qty : (pos.qty * BigInt(Math.floor(fraction * 1e6))) / 1_000_000n;
      if (qty === 0n) return;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
    };

    // First tradable bar: broad, near-full investment across the universe.
    if (!started) {
      started = true;
      for (const symbol of symbols) buy(symbol, equityUsd * INITIAL_WEIGHT);
      return orders;
    }

    // Hard stop: a name 7% under average cost is sold in full, that bar only.
    let stopped = false;
    for (const symbol of symbols) {
      const pos = state.positions.get(symbol);
      if (!pos || pos.cost === 0n) continue;
      if (positionUsd(symbol) < (Number(pos.cost) / 1e6) * (1 - STOP_LOSS)) {
        sellFraction(symbol, 1);
        stopped = true;
      }
    }
    if (stopped) {
      pendingTargets = null;
      return orders;
    }

    // The bar after a sell leg: spend the freed cash toward the targets.
    if (pendingTargets !== null) {
      const targets = pendingTargets;
      pendingTargets = null;
      for (const symbol of symbols) {
        const want = (targets.get(symbol) ?? 0) * equityUsd;
        const have = positionUsd(symbol);
        if (want > have + BAND * equityUsd) buy(symbol, want - have);
      }
      return orders;
    }

    if (tradableSeq < FIRST_REBALANCE || tradableSeq % REBALANCE_EVERY !== 0) return [];

    // Rank by volatility-normalised blended momentum.
    const scores = new Map<string, number>();
    for (const symbol of symbols) {
      const history = closes.get(symbol) ?? [];
      const blend = 0.6 * retOver(history, 6) + 0.4 * retOver(history, 18);
      scores.set(symbol, blend / (hourlyVol(history) * 4 + 0.004));
    }
    const ranked = [...symbols].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)).slice(0, KEEP);

    // Breadth sets exposure: positive median 18h return, near-full; a broad
    // slide, mostly cash; in between, three quarters.
    const breadth = median(symbols.map((s) => retOver(closes.get(s) ?? [], 18)));
    const exposure = breadth > 0.005 ? 0.97 : breadth > -0.02 ? 0.78 : 0.2;

    const raw = new Map(ranked.map((s) => [s, Math.max(0.15, (scores.get(s) ?? 0) + 1)]));
    const rawTotal = [...raw.values()].reduce((a, b) => a + b, 0);
    const targets = new Map(ranked.map((s) => [s, Math.min(MAX_WEIGHT, (exposure * (raw.get(s) ?? 0)) / rawTotal)]));

    // Sell leg first when anything is overweight; buys wait one bar.
    let sold = false;
    for (const symbol of symbols) {
      const have = positionUsd(symbol);
      const want = (targets.get(symbol) ?? 0) * equityUsd;
      if (have > want + BAND * equityUsd && have > 0) {
        sellFraction(symbol, Math.min(1, (have - want) / have));
        sold = true;
      }
    }
    if (sold) {
      pendingTargets = targets;
      return orders;
    }
    for (const symbol of ranked) {
      const want = (targets.get(symbol) ?? 0) * equityUsd;
      const have = positionUsd(symbol);
      if (want > have + BAND * equityUsd) buy(symbol, want - have);
    }
    return orders;
  },
});
