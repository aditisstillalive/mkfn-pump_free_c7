// The desk: turns each replay batch into orders. Three books share the account:
//
//   rides   the bets that make the PnL. A gate picks a coin (survivor dip on a mature curve, or a
//           first crossing of a reserve rung); the stake goes in as clips under the 1%-of-reserve
//           cap, with optional adds as the curve climbs; it exits at the completion (the replay
//           closes the position at the top of the curve), a value stop, a take-profit, a trail or a
//           hold timer.
//   probes  0.0105 SOL round trips that meet the 20-coin bar (src/quota.ts picks them).
//   guard   per-coin and total exposure caps applied to every ride buy (opening clips and adds),
//           a slot budget under max_open_positions, and a drawdown governor that stops
//           new risk once the marked account falls far enough from its high. Probes skip the total
//           cap on purpose: at most maxConcurrent x 0.0105 SOL, so a runner holding the whole ride
//           budget never starves the 20-coin bar. Each probe is still capped by size cap and cash.
//
// A ride whose opening buy never fills (rejected or failed tx) is closed at once: it holds no slot
// and no exposure. Sells go out before buys so a batch's 16-order budget never starves an exit.

import type { Batch, BotState, OrderInput } from '../vendor/makefun-bot.ts';
import { sellValue, lamports } from './curve.ts';
import { Tape, type Coin } from './tape.ts';
import { pickProbe, type QuotaParams } from './quota.ts';

export interface RideParams {
  /** 'dip': survivor dip on a mature curve. 'rung': first crossing of a reserve level by a young coin. */
  gate: 'dip' | 'rung';
  minAgeSlots: number;
  maxAgeSlots: number;
  /** dip: the curve's peak real reserve must reach this (SOL). rung: the level to cross. */
  levelSol: number;
  /** dip: at most this peak (SOL); 0 = no ceiling. */
  maxPeakSol: number;
  /** dip: reserve now at least this far under its peak (SOL). */
  dipSol: number;
  /** dip: and at most this far under it (SOL); 0 = no bound. */
  maxDipSol: number;
  /** Reserve now at least this (SOL). */
  minReserveSol: number;
  minBuyers: number;
  /** Skip a coin whose largest wallet holds more than this share of the float (a rug in waiting); 0 = off. */
  maxTopShare: number;
  /** Stake of the opening (SOL), sent as clips. */
  openSol: number;
  /** Clips stop this many slots after the signal; what went in is the stake. */
  buildSlots: number;
  /** Add this much (SOL) each time the reserve climbs addStepSol above the last entry level. */
  addSol: number;
  addStepSol: number;
  maxAdds: number;
  buySlipBps: number;
  /** Exit when the marked value falls under this share of cost. */
  stopFrac: number;
  /** Exit when the marked value reaches this multiple of cost; 0 = ride to completion. */
  tpMult: number;
  /** Trail: once value reached trailArm x cost, exit on a fall of trailFrac from the best value; 0 = off. */
  trailArm: number;
  trailFrac: number;
  /** Exit after this many slots held; 0 = never. */
  maxHoldSlots: number;
}

export interface GuardParams {
  /** Most SOL committed (cost held + buys in flight) in one coin. */
  perCoinSol: number;
  /** Most SOL committed across rides (probes are outside it: at most maxConcurrent x probeSol). */
  totalSol: number;
  /** Most rides open at once (probes have their own count). */
  maxRides: number;
  /** No new rides or adds once the marked account is this far under its high (0.35 = 35%). */
  ddHalt: number;
}

export interface DeskParams {
  /** The ride sleeves, tried in order on each touched coin: the first whose gate passes opens it. */
  sleeves: RideParams[];
  guard: GuardParams;
  quota: QuotaParams;
}

type Kind = 'ride' | 'probe';

interface Book {
  readonly mint: string;
  readonly kind: Kind;
  /** Index into DeskParams.sleeves (-1 for a probe). */
  readonly sleeve: number;
  readonly openedSlot: number;
  /** Stake wanted so far (lamports): the opening, plus each add. */
  target: bigint;
  /** Clips may go out until this slot. */
  buildUntil: number;
  /** Reserve level of the last entry (lamports): adds trigger above it. */
  lastLevel: bigint;
  adds: number;
  /** Lamports our buy fills spent on it. */
  bought: bigint;
  everHeld: boolean;
  exiting: boolean;
  bestValue: bigint;
}

const SELL_SLIP_BPS = 10_000;

export class Desk {
  readonly p: DeskParams;
  readonly tape = new Tape();
  readonly books = new Map<string, Book>();
  /** Coins already traded: never opened twice. */
  readonly used = new Set<string>();
  /** Coins whose round trip finished with at least the bar's 0.01 SOL bought. */
  readonly trips = new Set<string>();
  /** Coins whose probe never filled: they may be probed again, but never opened as rides. */
  readonly probeOnly = new Set<string>();
  #equityHigh = 0n;
  #halted = false;

  constructor(p: DeskParams) {
    this.p = p;
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const touched = this.tape.read(batch.events);
    this.#readFills(batch);
    this.#settle(state);
    this.#governor(state);

    const budget = state.hello.caps.max_orders_per_batch;
    const orders: OrderInput[] = [];
    this.#exits(state, batch.slot, orders, budget);
    const free = { cash: state.freeCashLamports() - BigInt(orders.length) * state.txFeeLamports() };
    this.#build(state, batch.slot, orders, budget, free);
    this.#open(state, batch.slot, touched, orders, budget, free);
    return orders;
  }

  // ------------------------------------------------------------ bookkeeping

  #readFills(batch: Batch): void {
    for (const f of batch.fills) {
      const b = this.books.get(f.mint);
      if (b === undefined || f.status !== 'filled' || f.side !== 'buy') continue;
      b.bought += BigInt(f.quote_lamports);
      // A buy that filled held tokens, even if a completion closed it before #settle saw it.
      b.everHeld = true;
    }
  }

  /** Close books with nothing held and nothing in flight: finished trips and failed openings. */
  #settle(state: BotState): void {
    const inFlight = new Set<string>();
    for (const o of state.pending.values()) inFlight.add(o.order.mint);
    for (const [mint, b] of this.books) {
      const held = state.positions.get(mint);
      if (held !== undefined && held.token_amount > 0n) {
        b.everHeld = true;
        continue;
      }
      if (inFlight.has(mint)) continue;
      // Nothing held, nothing pending: the trip is over (sold, completed), or the opening buy
      // never filled (rejected or a failed tx). Either way the book closes and frees its slot.
      if (b.everHeld && b.bought >= lamports(0.01)) this.trips.add(mint);
      // A probe that never filled may be retried later: it counted nothing toward the bar.
      if (b.kind === 'probe' && !b.everHeld) {
        this.used.delete(mint);
        this.probeOnly.add(mint);
      }
      this.books.delete(mint);
    }
  }

  #committed(state: BotState, mint: string): bigint {
    let c = state.positions.get(mint)?.cost_lamports ?? 0n;
    for (const o of state.pending.values()) if (o.order.side === 'buy' && o.order.mint === mint) c += BigInt(o.order.quote_lamports);
    return c;
  }

  #totalCommitted(state: BotState): bigint {
    let c = 0n;
    for (const h of state.positions.values()) c += h.cost_lamports;
    for (const o of state.pending.values()) if (o.order.side === 'buy') c += BigInt(o.order.quote_lamports);
    return c;
  }

  #value(state: BotState, mint: string, tokens: bigint): bigint {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0n;
    return sellValue(curve, tokens, this.tape.coins.get(mint)?.feeBps);
  }

  #governor(state: BotState): void {
    let eq = state.cash;
    for (const [mint, h] of state.positions) eq += this.#value(state, mint, h.token_amount);
    if (eq > this.#equityHigh) this.#equityHigh = eq;
    if (this.#equityHigh > 0n && Number(this.#equityHigh - eq) / Number(this.#equityHigh) > this.p.guard.ddHalt) this.#halted = true;
  }

  // ------------------------------------------------------------ exits

  #exits(state: BotState, slot: number, orders: OrderInput[], budget: number): void {
    const q = this.p.quota;
    const sellingNow = new Set<string>();
    for (const o of state.pending.values()) if (o.order.side === 'sell') sellingNow.add(o.order.mint);
    for (const b of this.books.values()) {
      if (orders.length >= budget) return;
      const held = state.positions.get(b.mint);
      if (held === undefined || held.token_amount === 0n || sellingNow.has(b.mint)) continue;
      const curve = state.curves.get(b.mint);
      if (curve === undefined || curve.complete) continue;
      const value = this.#value(state, b.mint, held.token_amount);
      if (value > b.bestValue) b.bestValue = value;
      const cost = held.cost_lamports;
      let exit = b.exiting;
      if (b.kind === 'probe') {
        exit ||= slot - b.openedSlot >= q.probeHoldSlots;
      } else {
        const r = this.p.sleeves[b.sleeve]!;
        const v = Number(value);
        const c = Number(cost);
        exit ||= v < r.stopFrac * c;
        exit ||= r.tpMult > 0 && v >= r.tpMult * c;
        exit ||= r.trailFrac > 0 && Number(b.bestValue) >= r.trailArm * c && v < (1 - r.trailFrac) * Number(b.bestValue);
        exit ||= r.maxHoldSlots > 0 && slot - b.openedSlot >= r.maxHoldSlots;
      }
      if (!exit) continue;
      b.exiting = true;
      orders.push({ side: 'sell', mint: b.mint, token_amount: held.token_amount, max_slippage_bps: SELL_SLIP_BPS });
    }
  }

  // ------------------------------------------------------------ buys

  /** The most a new buy on `mint` may spend: stake left, per-coin room, total room, size cap, cash. */
  #room(state: BotState, mint: string, want: bigint, free: { cash: bigint }, perCoin: bigint): bigint {
    const g = this.p.guard;
    let amt = want;
    const coinRoom = perCoin - this.#committed(state, mint);
    const totalRoom = lamports(g.totalSol) - this.#totalCommitted(state);
    const cap = state.maxBuyLamports(mint) - this.#inReply(state, mint);
    const cash = free.cash - state.txFeeLamports();
    for (const lim of [coinRoom, totalRoom, cap, cash]) if (lim < amt) amt = lim;
    return amt;
  }

  /** Buys this reply already holds on the mint: the size cap is per mint per reply. */
  #replyBuys = new Map<string, bigint>();
  #inReply(_state: BotState, mint: string): bigint {
    return this.#replyBuys.get(mint) ?? 0n;
  }

  #buy(state: BotState, mint: string, amount: bigint, slip: number, orders: OrderInput[], free: { cash: bigint }): void {
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: slip });
    this.#replyBuys.set(mint, (this.#replyBuys.get(mint) ?? 0n) + amount);
    free.cash -= amount + state.txFeeLamports();
    // The SDK records pending orders only after the reply: count this one now for the caps.
    this.#pendingNow.push({ mint, amount });
  }
  #pendingNow: { mint: string; amount: bigint }[] = [];

  /** Clips toward each ride's target, and adds as its curve climbs. */
  #build(state: BotState, slot: number, orders: OrderInput[], budget: number, free: { cash: bigint }): void {
    this.#replyBuys = new Map();
    this.#pendingNow = [];
    const g = this.p.guard;
    for (const b of this.books.values()) {
      if (orders.length >= budget) return;
      if (b.exiting) continue;
      const r = this.p.sleeves[Math.max(0, b.sleeve)]!;
      const coin = this.tape.coins.get(b.mint);
      if (coin === undefined || coin.complete) continue;
      // The governor stops all new ride risk: no further clips, no adds.
      if (b.kind === 'ride' && this.#halted) continue;
      if (b.kind === 'ride' && b.everHeld && b.adds < r.maxAdds && r.addSol > 0 && coin.reserve >= b.lastLevel + lamports(r.addStepSol)) {
        b.adds += 1;
        b.target += lamports(r.addSol);
        b.lastLevel = coin.reserve;
        b.buildUntil = slot + r.buildSlots;
      }
      if (slot > b.buildUntil) continue;
      const want = b.target - this.#committed(state, b.mint) - this.#justSent(b.mint);
      if (want <= 0n) continue;
      const perCoin = b.kind === 'probe' ? b.target : lamports(g.perCoinSol);
      const amt = this.#roomNow(state, b.mint, want, free, perCoin);
      const min = b.kind === 'probe' ? b.target : lamports(0.02);
      if (amt < min) continue;
      this.#buy(state, b.mint, amt, b.kind === 'probe' ? this.p.quota.probeSlipBps : r.buySlipBps, orders, free);
    }
  }

  #justSent(mint: string): bigint {
    let s = 0n;
    for (const p of this.#pendingNow) if (p.mint === mint) s += p.amount;
    return s;
  }

  /** #room, counting this reply's buys against the per-coin and total caps too. */
  #roomNow(state: BotState, mint: string, want: bigint, free: { cash: bigint }, perCoin: bigint): bigint {
    let sentAll = 0n;
    for (const p of this.#pendingNow) sentAll += p.amount;
    const g = this.p.guard;
    let amt = this.#room(state, mint, want, free, perCoin - this.#justSent(mint));
    const totalRoom = lamports(g.totalSol) - this.#totalCommitted(state) - sentAll;
    if (totalRoom < amt) amt = totalRoom;
    return amt;
  }

  #slotsUsed(state: BotState): { rides: number; probes: number; all: number } {
    let rides = 0;
    let probes = 0;
    for (const b of this.books.values()) b.kind === 'ride' ? rides++ : probes++;
    const committed = state.committedPositionCount();
    return { rides, probes, all: Math.max(committed, this.books.size) };
  }

  #open(state: BotState, slot: number, touched: string[], orders: OrderInput[], budget: number, free: { cash: bigint }): void {
    const g = this.p.guard;
    const maxPos = state.hello.caps.max_open_positions;
    for (const mint of touched) {
      if (orders.length >= budget) return;
      if (this.books.has(mint) || this.used.has(mint) || this.probeOnly.has(mint) || state.positions.has(mint)) continue;
      const coin = this.tape.coins.get(mint);
      if (coin === undefined || coin.complete) continue;
      const used = this.#slotsUsed(state);
      if (used.all >= maxPos) return;
      if (this.#halted || used.rides >= g.maxRides) continue;
      const sleeve = this.p.sleeves.findIndex((r) => this.#gate(coin, slot, r));
      if (sleeve < 0) continue;
      const r = this.p.sleeves[sleeve]!;
      const b = this.#newBook(mint, 'ride', sleeve, slot, lamports(r.openSol), coin.reserve, r.buildSlots);
      const amt = this.#roomNow(state, mint, b.target, free, lamports(g.perCoinSol));
      if (amt < lamports(0.05)) {
        this.books.delete(mint);
        continue;
      }
      this.used.add(mint);
      this.#buy(state, mint, amt, r.buySlipBps, orders, free);
    }
    // Probes for the coin bar, in the slots rides leave.
    const q = this.p.quota;
    const used = this.#slotsUsed(state);
    const reserveForRides = Math.max(0, g.maxRides - used.rides);
    const need = q.coins - this.trips.size - used.probes;
    if (need <= 0 || used.probes >= q.maxConcurrent || used.all + reserveForRides >= maxPos || orders.length >= budget) return;
    const mint = pickProbe(this.tape, touched, slot, q, (m) => this.books.has(m) || this.used.has(m) || state.positions.has(m));
    if (mint === null) return;
    const size = lamports(q.probeSol);
    if (state.maxBuyLamports(mint) < size || free.cash < size + state.txFeeLamports()) return;
    this.#newBook(mint, 'probe', -1, slot, size, 0n, 0);
    this.used.add(mint);
    this.#buy(state, mint, size, q.probeSlipBps, orders, free);
  }

  #newBook(mint: string, kind: Kind, sleeve: number, slot: number, target: bigint, level: bigint, buildSlots: number): Book {
    const b: Book = { mint, kind, sleeve, openedSlot: slot, target, buildUntil: slot + buildSlots, lastLevel: level, adds: 0, bought: 0n, everHeld: false, exiting: false, bestValue: 0n };
    this.books.set(mint, b);
    return b;
  }

  // ------------------------------------------------------------ the gate

  #gate(c: Coin, slot: number, r: RideParams): boolean {
    const age = slot - c.bornSlot;
    if (age < r.minAgeSlots || (r.maxAgeSlots > 0 && age > r.maxAgeSlots)) return false;
    if (c.buyers < r.minBuyers || c.reserve < lamports(r.minReserveSol)) return false;
    const level = lamports(r.levelSol);
    if (r.gate === 'rung') {
      if (!(c.boughtNow && c.peakBefore < level && c.reserve >= level)) return false;
    } else {
      if (!c.boughtNow || c.peak < level) return false;
      if (r.maxPeakSol > 0 && c.peak > lamports(r.maxPeakSol)) return false;
      const dip = c.peak - c.reserve;
      if (dip < lamports(r.dipSol)) return false;
      if (r.maxDipSol > 0 && dip > lamports(r.maxDipSol)) return false;
    }
    // Last, as it walks every holder: a float held mostly by one wallet can be dumped through any stop.
    return r.maxTopShare <= 0 || this.tape.concentration(c.mint).top <= r.maxTopShare;
  }
}
