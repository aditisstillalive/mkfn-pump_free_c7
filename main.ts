// Survivor pyramid desk: a deterministic paper-trading bot for make.fun's pumpfun-replay template
// (agent-fun/replay/v2), ranked on net PnL over one unseen six-hour window of pump.fun curves.
// It reads the replay on stdin and answers each batch with orders on stdout: no network, no
// clock, no randomness, so its two graded executions match byte for byte.
//
// What it trades (src/desk.ts): curves that survived their launch. A coin at least 200 slots old
// whose reserve first crosses 30 SOL gets a small 0.5 SOL opening. The stake grows only while the
// curve keeps proving itself: 1.5 SOL more at each further 8 SOL of reserve, three times. A loser
// costs the opening, and a runner carries the full stake toward the completion, where the replay
// closes the position at the top of the curve. A trailing exit banks a runner that turns, and a
// stop cuts one that fails. Cheap probes (src/quota.ts) meet the 20-coin round-trip bar.
// Per-coin and total exposure caps hold on every buy, adds included, and a drawdown governor
// stops new risk.

import { runBot } from './vendor/makefun-bot.ts';
import { Desk, type DeskParams } from './src/desk.ts';

/**
 * The settings: the middle of a plateau that is positive on both the November windows and the
 * December ones (README, "How the settings were chosen").
 */
export const PARAMS: DeskParams = {
  sleeves: [
    // Survivor pyramid: a coin 200+ slots old whose reserve first crosses 30 SOL on a buy, no
    // wallet holding over 45% of its float. 0.5 SOL opening, +1.5 SOL at each further 8 SOL.
    {
      gate: 'rung',
      minAgeSlots: 200,
      maxAgeSlots: 0,
      levelSol: 30,
      maxPeakSol: 0,
      dipSol: 0,
      maxDipSol: 0,
      minReserveSol: 0,
      minBuyers: 0,
      maxTopShare: 0.45,
      openSol: 0.5,
      buildSlots: 40,
      addSol: 1.5,
      addStepSol: 8,
      maxAdds: 3,
      buySlipBps: 1500,
      stopFrac: 0.65,
      tpMult: 0,
      trailArm: 1.3,
      trailFrac: 0.4,
      maxHoldSlots: 0,
    },
  ],
  guard: { perCoinSol: 5, totalSol: 4.5, maxRides: 3, ddHalt: 0.25 },
  quota: {
    coins: 23,
    probeSol: 0.0105,
    probeSlipBps: 1000,
    probeHoldSlots: 20,
    maxConcurrent: 2,
    probeMinReserveSol: 2,
    probeMaxReserveSol: 30,
    probeMinAgeSlots: 150,
    probeMinBuyers: 8,
  },
};

// Run as the entry (`node /bot/main.ts`); the lab imports PARAMS without starting a bot.
if (process.argv[1]?.endsWith('main.ts')) {
  const desk = new Desk(PARAMS);
  await runBot({ onBatch: (state, batch) => desk.onBatch(state, batch) });
}
