// Research only, never run by the entry. Every rung crossing in the chosen windows, with the tape's
// features at that moment and what a small ride from it would have returned: entry on the curve as
// it stood 2 slots after the signal (the replay's latency), exit at a value stop (filled 2 slots
// after it trips), a take-profit, at the completion (the curve's top), or at the window's end;
// curve fees both ways. Small stake, so no self-impact. It ranks features for the gate; the engine
// lab (tools/lab.ts) is what judges a gate.
//
//   node tools/signals.ts <win dir> [split=in] [stop=0.8] [tp=0]

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { Tape, flow, type Coin } from '../src/tape.ts';
import type { ChainEvent } from '../vendor/makefun-bot.ts';

const [winDir, split = 'in', stopArg = '0.8', tpArg = '0'] = process.argv.slice(2);
const STOP = Number(stopArg);
const TP = Number(tpArg);
// DIP=<sol>:<age slots> in the environment switches to dip signals: peak >= rung, reserve >= <sol> under it.
const DIP = process.env.DIP ?? '';
const [DIP_SOL, DIP_AGE] = DIP ? DIP.split(':').map(Number) as [number, number] : [0, 0];
const RUNGS = process.env.RUNGS ? process.env.RUNGS.split(",").map(Number) : DIP ? [20, 30, 40, 50, 60, 70] : [20, 25, 30, 35, 40, 50];
const LATENCY = 2;
const FEE = 0.0125;

interface Sig {
  win: string;
  mint: string;
  slot: number;
  rung: number;
  f: Record<string, number>;
  ret?: number;
  exit?: string;
}

const index: { name: string; split: string }[] = JSON.parse(readFileSync(join(winDir!, 'index.json'), 'utf8'));
const sigs: Sig[] = [];

for (const w of index.filter((x) => split === 'all' || x.split === split || x.name === split)) {
  const events: ChainEvent[] = gunzipSync(readFileSync(join(winDir!, `${w.name}.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l)
    .map((l) => JSON.parse(l));
  // Per mint path of (slot, price = vq/vt, real quote), for the outcome walk.
  const path = new Map<string, { slot: number; px: number; rq: number }[]>();
  const completeAt = new Map<string, number>();
  for (const e of events) {
    if (e.event === 'TradeEvent') {
      let p = path.get(e.mint);
      if (!p) path.set(e.mint, (p = []));
      p.push({ slot: e.slot, px: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves), rq: Number(e.real_quote_reserves) / 1e9 });
    } else if (e.event === 'CompleteEvent') completeAt.set(e.mint, e.slot);
  }
  const tape = new Tape();
  const fired = new Set<string>();
  let i = 0;
  while (i < events.length) {
    const slot = events[i]!.slot;
    let j = i;
    while (j < events.length && events[j]!.slot === slot) j++;
    const touched = tape.read(events.slice(i, j));
    i = j;
    for (const mint of touched) {
      const c = tape.coins.get(mint);
      if (!c || c.complete || !c.boughtNow) continue;
      if (DIP) {
        // rung = peak level; a dip of at least DIP_SOL under a peak of at least that level, on a coin old enough.
        for (const L of RUNGS) {
          const lv = BigInt(L) * 1_000_000_000n;
          if (c.peak < lv || c.peak - c.reserve < BigInt(DIP_SOL) * 1_000_000_000n || slot - c.bornSlot < DIP_AGE || fired.has(`${mint}:${L}`)) continue;
          fired.add(`${mint}:${L}`);
          sigs.push({ win: w.name, mint, slot, rung: L, f: features(c, slot, tape) });
        }
        continue;
      }
      for (const L of RUNGS) {
        const lv = BigInt(L) * 1_000_000_000n;
        if (!(c.peakBefore < lv && c.reserve >= lv) || fired.has(`${mint}:${L}`)) continue;
        fired.add(`${mint}:${L}`);
        sigs.push({ win: w.name, mint, slot, rung: L, f: features(c, slot, tape) });
      }
    }
  }
  for (const s of sigs.filter((x) => x.win === w.name)) outcome(s, path.get(s.mint) ?? [], completeAt.get(s.mint));
}

function features(c: Coin, slot: number, tape: Tape): Record<string, number> {
  const conc = tape.concentration(c.mint);
  const f10 = flow(c, slot, 10);
  const f50 = flow(c, slot, 50);
  const f150 = flow(c, slot, 150);
  const t = (a: number, b: number) => (c.firstAt.has(a) && c.firstAt.has(b) ? c.firstAt.get(b)! - c.firstAt.get(a)! : -1);
  return {
    top: conc.top,
    creatorShare: conc.creator,
    age: slot - c.bornSlot,
    buyers: c.buyers,
    trades: c.trades,
    sellShare: c.sells / Math.max(1, c.trades),
    creatorSold: c.creatorSold ? 1 : 0,
    t5to20: t(5, 20),
    t20to30: t(20, 30),
    net10: f10.net,
    net50: f50.net,
    net150: f150.net,
    wal50: f50.wallets,
    buys50: f50.buys,
    sells50: f50.sells,
  };
}

function outcome(s: Sig, p: { slot: number; px: number; rq: number }[], done: number | undefined): void {
  const at = (slot: number) => {
    let k = -1;
    for (let q = 0; q < p.length && p[q]!.slot <= slot; q++) k = q;
    return k;
  };
  const e = at(s.slot + LATENCY);
  if (e < 0) return;
  const entry = p[e]!.px;
  if (done !== undefined && done <= s.slot + LATENCY) return; // completed before the buy could land: rejected, costs nothing
  let k = e + 1;
  for (; k < p.length; k++) {
    const r = p[k]!.px / entry;
    if (TP > 0 && r >= TP) {
      const x = at(p[k]!.slot + LATENCY);
      s.ret = (p[x]!.px / entry) * (1 - FEE) ** 2 - 1;
      s.exit = 'tp';
      return;
    }
    if (STOP > 0 && r < STOP) {
      const x = at(p[k]!.slot + LATENCY);
      s.ret = (p[x]!.px / entry) * (1 - FEE) ** 2 - 1;
      s.exit = 'stop';
      return;
    }
  }
  s.ret = (p[p.length - 1]!.px / entry) * (1 - FEE) ** 2 - 1;
  s.exit = done !== undefined ? 'complete' : 'end';
}

// ---------------------------------------------------------------- report

const done = sigs.filter((s) => s.ret !== undefined);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
console.log(`signals ${sigs.length}, with outcome ${done.length}; stop ${STOP} tp ${TP}`);
for (const L of RUNGS) {
  const g = done.filter((s) => s.rung === L);
  const ex = (k: string) => g.filter((s) => s.exit === k).length;
  console.log(`rung ${L}: n ${g.length} mean ${mean(g.map((s) => s.ret!)).toFixed(3)} complete ${ex('complete')} stop ${ex('stop')} tp ${ex('tp')} end ${ex('end')} wins ${g.filter((s) => s.ret! > 0).length}`);
}
const keys = Object.keys(done[0]?.f ?? {});
for (const L of [25, 30, 40]) {
  const g = done.filter((s) => s.rung === L);
  if (g.length < 8) continue;
  console.log(`\nrung ${L}: mean return by feature quartile (n ${g.length})`);
  for (const k of keys) {
    const v = g.map((s) => s.f[k]!).sort((a, b) => a - b);
    const cuts = [0.25, 0.5, 0.75].map((q) => v[Math.floor(q * (v.length - 1))]!);
    const bucket = (x: number) => (x <= cuts[0]! ? 0 : x <= cuts[1]! ? 1 : x <= cuts[2]! ? 2 : 3);
    const parts = [0, 1, 2, 3].map((b) => {
      const r = g.filter((s) => bucket(s.f[k]!) === b).map((s) => s.ret!);
      return `${mean(r).toFixed(2)}(${r.length})`;
    });
    console.log(`  ${k.padEnd(12)} cuts ${cuts.map((c) => +c.toFixed(2)).join('/').padEnd(22)} ${parts.join('  ')}`);
  }
}

// LIST=<rung> prints every signal at that rung (age >= LIST_AGE, default 150) with its features and return.
if (process.env.LIST) {
  const L = Number(process.env.LIST);
  const minAge = Number(process.env.LIST_AGE ?? 150);
  for (const s of done.filter((x) => x.rung === L && x.f.age! >= minAge)) {
    console.log(`${s.win.padEnd(11)} ${s.mint.slice(0, 8)} ret ${s.ret!.toFixed(2).padStart(6)} ${s.exit!.padEnd(8)} ` + Object.entries(s.f).map(([k, v]) => `${k}=${+v.toFixed(2)}`).join(' '));
  }
}
