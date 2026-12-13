// The quota: the minimum bar asks for a round trip of at least 0.01 SOL on each of 20 coins, so the
// desk runs cheap probes until enough coins have closed one. A probe buys `probeSol` (0.0105 SOL,
// fees included, so the buy clears the 0.01 SOL bar) of a coin that is drawing buys with a modest
// reserve, holds it `probeHoldSlots` and sells it all. Each costs about 0.0005 SOL in fees.

import type { Tape } from './tape.ts';
import { lamports } from './curve.ts';

export interface QuotaParams {
  /** Coins with a closed round trip to aim for (the bar is 20; a margin covers failed txs). */
  coins: number;
  probeSol: number;
  probeSlipBps: number;
  probeHoldSlots: number;
  /** Probes open at once. */
  maxConcurrent: number;
  probeMinReserveSol: number;
  probeMaxReserveSol: number;
  probeMinAgeSlots: number;
  probeMinBuyers: number;
}

/** The first coin this batch touched that a probe may take, or null. */
export function pickProbe(tape: Tape, touched: readonly string[], slot: number, q: QuotaParams, taken: (mint: string) => boolean): string | null {
  const lo = lamports(q.probeMinReserveSol);
  const hi = lamports(q.probeMaxReserveSol);
  for (const mint of touched) {
    const c = tape.coins.get(mint);
    if (c === undefined || c.complete || !c.boughtNow || taken(mint)) continue;
    if (c.reserve < lo || c.reserve > hi) continue;
    if (slot - c.bornSlot < q.probeMinAgeSlots || c.buyers < q.probeMinBuyers) continue;
    return mint;
  }
  return null;
}
