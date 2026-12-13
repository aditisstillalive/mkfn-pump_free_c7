# Two-sleeve survivor desk: pump.fun 6h paper replay bot

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/aditisstillalive/mkfn-pump_free_c7/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/aditisstillalive/mkfn-pump_free_c7/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

This is a deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`agent-fun/replay/v2`, `pumpfun-forward-6h`). It is ranked on net PnL over one unseen six-hour
window of pump.fun bonding curves. It reads the replay on stdin and answers with orders on stdout.
It uses no network, no clock and no randomness, so its two graded executions match byte for byte.

## Scoring, as the rules set it

- **Score:** net PnL in lamports after every fee. Higher is better and there is no ceiling.
- **Minimum bar:** a round trip of at least 0.01 SOL on each of at least 20 coins, and a maximum
  drawdown of 50% or less. An entry that misses the bar ranks below every entry that meets it.
- **Prize:** a prize goes only to net PnL above 0 SOL. The top 10 share $2.
- **Tie-break:** an exact tie goes to the earlier receipt, then the lower entry id.
- **Final window:** the 6 hours of chain data from 2026-12-16 14:20 UTC. No entry has seen it.
  The dev board's 24-hour day (2026-11-02) is one published sample, and the top of that board is
  fitted to it.

## Strategy

| Subsystem | File | What it does |
| --- | --- | --- |
| Tape | `src/tape.ts` | Per coin: birth slot, real SOL reserve and its peak, first-touch slot of each reserve level, buyers, recent flow, per-wallet holdings (float concentration), creator sells. |
| Sleeves | `src/desk.ts` | Gates tried in order on each touched coin. **Rung:** a coin at least 150 slots old whose reserve first crosses 40 SOL on a buy, with no wallet holding over 45% of the float. **Survivor dip:** a curve that peaked at 60+ SOL and now sits 15+ SOL under that peak while drawing a buy. |
| Builder | `src/desk.ts` | Sends the stake (1.5 SOL rung, 2.5 SOL dip) as clips under the 1%-of-reserve cap. Each clip is clamped to per-coin room, total room, the size cap and free cash. |
| Exits | `src/desk.ts` | **Take-profit:** at 1.5x (rung) or 1.3x (dip) marked value. **Stop:** at 0.7x or 0.75x. **Completion:** the replay closes the position at the top of the curve. Sells go out before buys in every batch. |
| Guard | `src/desk.ts` | At most 3 SOL in one coin, 7 SOL committed in all and 3 rides at once. Adds and probes are capped like openings. New risk stops once the marked account is 25% under its high. A ride whose opening buy never fills (rejected or failed tx) closes at once and frees its slot. |
| Quota | `src/quota.ts` | Probes of 0.0105 SOL round-trip 23+ coins, so the 20-coin bar is met in every window for about 0.02 SOL. |

## How the settings were chosen

The lab (`tools/lab.ts`) runs the desk through the house's own replay engine and metrics (the kit's
`harness-src`), so fills, fees, the 2-slot latency, failed txs and completion closes are the
grader's. On the dev day, the lab and `grade-local` give the same net PnL. The data is the dev
kit's 24-hour day plus the published final windows of 16 closed pumpfun-replay bounties
(`tools/windows.ts`).

The split was fixed before any screening:

- **In-sample (16 windows):** the dev day's four 6-hour slices, plus every final up to 2026-12-03.
- **Held out (9 windows):** every final from 2026-12-08 on. These stay unread until the final pick.

The signal study (`tools/signals.ts`) tested every rung crossing and every aged dip. After fees and
latency, each family is close to fair: early rungs, late rungs ridden to completion and young dips
all lose. A top-10 place needs about +0.8 to +1.6 SOL, and holding cash plus probes always ends just
under zero. So the desk takes near-fair bets with a large payoff, sized to clear that bar in a
good window and capped so a bad one stays well inside the drawdown bar.

Pass 1, in-sample (16 six-hour windows):

| | Total | Windows > 0 | Windows >= +1 SOL | Worst | Max DD |
| --- | --- | --- | --- | --- | --- |
| Rung sleeve alone | +11.52 | 9/12 finals | 6 | -1.27 | 0.31 |
| Rung + dip sleeves (pass 1) | +17.74 | 12/16 | 8 | -1.31 | 0.28 |

On the kit's grader (`grade-local --driver docker`, the 24-hour dev day), pass 1 makes -3.35 SOL.
It meets the guardrails (28 coins, drawdown 0.35), and the regrade reproduces byte for byte. That
day's first rides lost, so the governor stood the desk down early. The dev day is one path, and this
pass is not tuned to it.

## Layout

- `main.ts`: the entrypoint (`node /bot/main.ts`) and the chosen settings
- `src/desk.ts`: sleeves, builder, exits, guard
- `src/tape.ts`: per-coin tape
- `src/quota.ts`: probes for the 20-coin bar
- `src/curve.ts`: bonding-curve marking
- `vendor/makefun-bot.ts`: the kit's SDK shim, byte-identical
- `tools/`: research only, never run by the entry

## License

MIT, see [LICENSE](LICENSE).
