// Survivor desk: a deterministic paper-trading bot for make.fun's pumpfun-replay template
// (agent-fun/replay/v2), ranked on net PnL over one unseen six-hour window of pump.fun curves.
// It reads the replay on stdin and answers each batch with orders on stdout: no network, no
// clock, no randomness, so its two graded executions match byte for byte.
//
// What it trades (src/desk.ts): coins that survived, meaning curves old enough and deep enough
// that they pulled back under their peak and are drawing buys again. It rides them toward the
// completion, where the replay closes the position at the top of the curve. Cheap probes
// (src/quota.ts) meet the 20-coin round-trip bar. Per-coin and total exposure caps hold on every
// buy, and a drawdown governor stops new risk.

import { runBot } from './vendor/makefun-bot.ts';
import { Desk, type DeskParams } from './src/desk.ts';

/** The settings. Each value is the lab's pick on in-sample windows (README, "How the settings were chosen"). */
export const PARAMS: DeskParams = {
  sleeves: [
    // Rung: a coin at least 150 slots old whose reserve first crosses 40 SOL on a buy.
    {
      gate: 'rung',
      minAgeSlots: 150,
      maxAgeSlots: 0,
      levelSol: 40,
      maxPeakSol: 0,
      dipSol: 0,
      maxDipSol: 0,
      minReserveSol: 0,
      minBuyers: 0,
      maxTopShare: 0.45,
      openSol: 1.5,
      buildSlots: 40,
      addSol: 0,
      addStepSol: 8,
      maxAdds: 0,
      buySlipBps: 1500,
      stopFrac: 0.7,
      tpMult: 1.5,
      trailArm: 0,
      trailFrac: 0,
      maxHoldSlots: 0,
    },
    // Survivor dip: a curve that peaked at 60+ SOL, now 15+ SOL under it, drawing a buy.
    {
      gate: 'dip',
      minAgeSlots: 150,
      maxAgeSlots: 0,
      levelSol: 60,
      maxPeakSol: 0,
      dipSol: 15,
      maxDipSol: 0,
      minReserveSol: 5,
      minBuyers: 0,
      maxTopShare: 0,
      openSol: 2.5,
      buildSlots: 40,
      addSol: 0,
      addStepSol: 8,
      maxAdds: 0,
      buySlipBps: 1500,
      stopFrac: 0.75,
      tpMult: 1.3,
      trailArm: 0,
      trailFrac: 0,
      maxHoldSlots: 0,
    },
  ],
  guard: { perCoinSol: 3, totalSol: 7, maxRides: 3, ddHalt: 0.25 },
  quota: {
    coins: 23,
    probeSol: 0.0105,
    probeSlipBps: 500,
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
