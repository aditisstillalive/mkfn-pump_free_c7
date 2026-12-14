# Survivor pyramid desk: pump.fun 6h paper replay bot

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
| Gate | `src/desk.ts` | The pyramid sleeve. A coin at least 200 slots old whose reserve first crosses 30 SOL on a recorded buy, with no wallet holding over 45% of its float. The desk also runs rung and survivor-dip gates as further sleeves; this pass uses one. |
| Pyramid | `src/desk.ts` | Opens 0.5 SOL. Each time the reserve climbs another 8 SOL above the last entry, it adds 1.5 SOL, at most three times. A loser costs the small opening, and a runner carries up to 4.5 SOL toward the completion. |
| Builder | `src/desk.ts` | Every opening and add goes out as clips under the 1%-of-reserve cap. Each clip is clamped to per-coin room, total room, the size cap and free cash. |
| Exits | `src/desk.ts` | **Trail:** once the marked value reaches 1.3x cost, sell on a 40% fall from its best. **Stop:** sell below 0.65x cost. **Completion:** the replay closes the position at the curve's top. Sells go out before buys in every batch. |
| Guard | `src/desk.ts` | At most 5 SOL in one coin, 4.5 SOL committed across rides and 3 rides at once. Adds are capped like openings. Probes sit outside the 4.5 SOL cap on purpose (at most 2 x 0.0105 SOL), so a runner using the whole ride budget never blocks the 20-coin bar. New risk stops once the marked account is 25% under its high, including the rest of an opening's clips. A ride whose opening buy never fills (rejected or failed tx) closes at once and frees its slot; a probe that never fills frees its coin for a retry. |
| Quota | `src/quota.ts` | Probes of 0.0105 SOL round-trip 23+ coins, so the 20-coin bar is met in every window for about 0.02 SOL. |

## How the settings were chosen

The lab (`tools/lab.ts`) runs the desk through the house's own replay engine and metrics (the kit's
`harness-src`), so fills, fees, the 2-slot latency, failed txs and completion closes are the
grader's. On the dev day, the lab and `grade-local` give the same net PnL. The data is the dev
kit's 24-hour day plus the published final windows of 16 closed pumpfun-replay bounties
(`tools/windows.ts`): 25 six-hour windows in all.

1. **Split first.** The split was fixed before any screening: November (16 windows: the dev day's
   four slices and every final up to 2026-12-03) and December (9 windows, finals from 2026-12-08
   on). December stayed unread until pass 1 was picked.
2. **Signal study** (`tools/signals.ts`). Every rung crossing and every aged dip, ridden with
   latency and fees. Each family is close to fair: early rungs, late rungs ridden to completion and
   young dips all lose. A top-10 place takes about +0.5 to +1.9 SOL, and holding cash plus probes
   always ends just under zero.
3. **Pass 1 failed out of sample.** Pass 1 was a flat-stake rung-at-40 sleeve plus a survivor-dip
   sleeve. It made +17.74 on November and -4.58 on December, and so did the three alternatives
   fixed alongside it (-0.95 to -7.21).
4. **Pass 2: pyramids.** The December finals' top titles are pyramids. Opening small and adding
   only as the curve climbs turns a near-fair bet into a convex one. That family is positive on
   both halves, over a broad region:

| Pyramid (open 0.5, +1.5 per 8 SOL, x3) | November (16) | December (9) | Max DD |
| --- | --- | --- | --- |
| Entry 25-30 SOL, step 8-12, add 1-1.5 | +3.1 .. +7.7 | +4.3 .. +12.4 | <= 0.36 |
| Age 150-250 slots, stop 0.6-0.7 | +7.8 .. +14.2 | +7.2 .. +12.1 | <= 0.34 |
| Age 100 (rejected) | -0.8 .. +9.3 | +9.8 .. +16.6 | 0.53: over the bar |
| Age 400 (rejected) | +10.1 .. +11.9 | -2.5 .. -0.6 | |
| With the pass 1 dip sleeve added (rejected) | +16.0 | +9.6 | worst window -2.73 |
| **Pick: entry 30, step 8, age 200, stop 0.65** | **+11.72** | **+10.75** | **0.34** |

The pick sits mid-plateau. Age 100 crosses the drawdown bar and age 400 fails in December, so
age 200 is the middle of the safe band. December informed the family choice, so it is no longer a
clean held-out test. The numbers above are estimates from 25 windows, not promises.

Pass 2 per window (SOL): eight windows make +2.5 to +4.9, and the rest sit between +0.7 and -1.7.
That is the intended shape for a top-10 bar near +1 SOL.

| | Total | Windows > 0 | Windows >= +1 | Worst | Max DD | Coins (min) |
| --- | --- | --- | --- | --- | --- | --- |
| 25 six-hour windows | +22.46 | 11/25 | 8/25 | -1.71 | 0.34 | 23 |

On the kit's grader (`grade-local --driver docker`, the 24-hour dev day), pass 2 makes -2.37 SOL.
The lab gives the same figure. It meets the guardrails (28 coins, drawdown 0.28), and the regrade
reproduces byte for byte. Pass 1 made -3.35 there.

`grade-local --stress 20` rebuilds 20 copies of that dev day from its own blocks of trades. Pass 2
makes money on 3 of them (+0.01 to +0.94) and loses on 17, with a median near -2.3 SOL and a worst
of -3.08. Every copy stays inside the drawdown bar. The early-November day is a regime where this
family loses, as the dev slices show. The 25 six-hour finals (November and December) are the
better guide to a 2026-12-16 window, but both views are recorded here.

Under other failed-tx seeds (1, 2, 3, 99, 12345), the 26-window total stays between +22.8 and
+24.3 SOL, and the max drawdown stays at 0.34.

### Review fixes (pass 2.1)

An independent review asked for five changes, and all five are in:

- Probes stay outside the 4.5 SOL total cap, now said so in the code comments and here.
- A probe whose buy never fills frees its coin for a retry. Probe slippage is now 1000 bps.
- The probe need counts open probes, not open rides.
- The drawdown governor also stops the rest of an opening's clips.
- A filled buy marks its book as held, so a completion inside the same batch still counts as a
  round trip.

| | November (16) | December (9) | 25 windows | Windows > 0 | Worst | Max DD | Coins (min) | Dev day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pass 2 | +11.72 | +10.74 | +22.46 | 11/25 | -1.71 | 0.34 | 23 | -2.37 |
| Pass 2.1 | +8.37 | +10.75 | +19.12 | 10/25 | -2.55 | 0.34 | 24 | -2.57 |
| Pass 2.2 | +8.37 | +10.75 | +19.12 | 10/25 | -2.55 | 0.34 | 24 | -2.57 |

On failed-tx seeds 1, 2 and 3, the 26-window totals for pass 2.1 are +20.96, +20.41 and +20.06,
against +24.19, +24.31 and +23.72 for pass 2. Undo both the probe retry and the wider probe
slippage and pass 2's figures come back to the lamport; undoing any other single fix changes
nothing. The docker `grade-local` on the dev day gives -2.567 SOL, the lab's figure, with 29 coins
and drawdown 0.29.

Pass 2.2 keeps a coin whose probe never filled barred from rides, as pass 2 did, while still letting
it be probed again. Every window comes out the same as pass 2.1 (and on seeds 1-3), so that was not
the cause. A trace of the extra ride in `dev-s1` shows the real one: every probed coin, filled or
not, is barred from rides, and the wider slippage changes which earlier probes fill, so a different
set of coins gets probed. In pass 2 that coin had been probed; in pass 2.1 it was not, and it later
opened as a ride.

The bar itself is worth a lot. A scratch variant that lets probed coins open rides drops to +5.7
SOL over the 26 windows (+10.5 to +11.2 on seeds 1-3), with 107 rides instead of 85. Coins that pass
the probe filter (2-30 SOL reserve, 150+ slots old, 8+ buyers) and later cross 30 SOL make poor
rides. Which of them the probes happen to touch is path-dependent, and that is the November gap
between pass 2 and pass 2.x.

## Layout

- `main.ts`: the entrypoint (`node /bot/main.ts`) and the chosen settings
- `src/desk.ts`: sleeves, pyramid builder, exits, guard
- `src/tape.ts`: per-coin tape
- `src/quota.ts`: probes for the 20-coin bar
- `src/curve.ts`: bonding-curve marking
- `vendor/makefun-bot.ts`: the kit's SDK shim, byte-identical
- `tools/`: research only, never run by the entry (`windows.ts`, `lab.ts`, `signals.ts`,
  `study.ts`, `both.sh`)

## License

MIT, see [LICENSE](LICENSE).
