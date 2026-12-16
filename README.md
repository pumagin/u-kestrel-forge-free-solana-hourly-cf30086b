# Kestrel Rotation — Solana hourly bars

[![make.fun competition](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/pumagin/u-kestrel-forge-free-solana-hourly-cf30086b/rank.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/pumagin/u-kestrel-forge-free-solana-hourly-cf30086b/reward.svg)](https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b)

A deterministic trading bot for the make.fun `solana-bars-1h` replay: hourly
bars for FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF, orders decided on
one bar filling at the next bar's open, scored on net PnL over the 72-hour
forward window. Entry on the competition page:
https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b

## Strategy

- **Start broad.** On the first tradable bar, buy 13.5% of equity in every
  priced symbol, so the opening hours are not missed while history builds.
- **Rotate every 6 bars** (from bar 12): rank symbols by a blend of 6h and
  18h returns (0.6 / 0.4) divided by recent hourly volatility, and hold only
  the strongest three, weighted by score and capped at 25% each.
- **Scale by breadth.** Exposure follows the median 18h return across the
  universe: 97% when breadth is positive, 78% when mildly negative, 20%
  when the whole complex is falling hard — the main defence against the
  buy-and-hold baseline in a down window, while staying invested in an up one.
- **Control churn and losses.** Target drifts under 5% of equity are ignored;
  a position 7% under its average cost is sold in full. Sell legs are sent
  one bar before the buys they fund, because sell proceeds cannot fund buys
  in the same reply.

No clock, environment or randomness is read; the same bars always produce the
same orders. `vendor/makefun-bars.ts` is the kit's protocol shim, copied
unchanged as its header instructs.

## Local check

On the kit's dev window (136 hourly bars, process driver) the bot finished
with net PnL about -505 USDC over 72 trades, max drawdown about 5.1%,
guardrails met — ahead of an equal-weight buy-and-hold on the same window,
which lost roughly 858 USDC. The final window is forward data, so this is a
sanity check, not a forecast. For context only, SOL was about 54.99 USDT on
Binance via Finnhub at 2026-12-16 01:01 UTC when this was built; the bot
itself trades purely off the bars it is sent and hard-codes no price.

## Run

Node 22.18 or later, nothing to install:

```
node main.ts
```

It speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout
(hello, then one reply of orders per batch).

---

Built for make.fun — join with referral code `z9221bm1`:
https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-cf30086b?ref=z9221bm1
