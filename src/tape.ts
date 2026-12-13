// The tape: what the desk remembers about every coin from the replay's events. Per mint it keeps
// the birth slot, the real SOL reserve now and its peak, how many distinct wallets bought, the last
// trade's side and fee bps, and whether the curve completed. All of it comes from recorded
// TradeEvents, never from the bot's own fills, so the gates read the market, not our footprint.

import type { ChainEvent } from '../vendor/makefun-bot.ts';
import { FALLBACK_FEE_BPS } from './curve.ts';

export interface Coin {
  readonly mint: string;
  readonly bornSlot: number;
  /** Real SOL reserve after the latest recorded trade (lamports). */
  reserve: bigint;
  /** Highest real SOL reserve any recorded trade left (lamports). */
  peak: bigint;
  /** The peak as it stood before the batch being answered (a rung is crossed when peakBefore < level <= reserve). */
  peakBefore: bigint;
  /** Slot of the trade that set the peak. */
  peakSlot: number;
  trades: number;
  buyers: number;
  /** Curve fee bps (protocol + creator) the latest trade reported. */
  feeBps: bigint;
  lastSlot: number;
  /** A recorded buy landed on this coin in the batch being answered. */
  boughtNow: boolean;
  /** A recorded sell landed on this coin in the batch being answered. */
  soldNow: boolean;
  /** Largest single recorded sell in the batch, lamports. */
  bigSellNow: bigint;
  complete: boolean;
  /** The wallet that created the coin, and whether it has sold since. */
  readonly creator: string;
  creatorSold: boolean;
  sells: number;
  /** Slot the reserve first reached each of LEVELS_SOL. */
  readonly firstAt: Map<number, number>;
  /** The latest trades, newest last (at most RECENT): slot, signed SOL (+ buy, - sell), wallet. */
  readonly recent: { slot: number; sol: number; user: string }[];
}

/** Reserve levels (SOL) whose first-touch slot the tape keeps: how fast a curve climbed. */
export const LEVELS_SOL = [5, 10, 20, 30, 40, 50, 60, 70];
const RECENT = 96;

/** Flow over the trades of the last `slots` slots: net SOL, buys, sells, distinct buyers. */
export function flow(c: Coin, nowSlot: number, slots: number): { net: number; buys: number; sells: number; wallets: number } {
  let net = 0;
  let buys = 0;
  let sells = 0;
  const w = new Set<string>();
  for (let i = c.recent.length - 1; i >= 0; i--) {
    const t = c.recent[i]!;
    if (t.slot < nowSlot - slots) break;
    net += t.sol;
    if (t.sol > 0) {
      buys++;
      w.add(t.user);
    } else sells++;
  }
  return { net, buys, sells, wallets: w.size };
}

export class Tape {
  readonly coins = new Map<string, Coin>();
  /** Per mint, tokens each wallet holds from its recorded curve trades (whole tokens). */
  readonly #holdings = new Map<string, Map<string, number>>();

  /**
   * How concentrated the coin's float is: the largest wallet's share of the tokens bought off the
   * curve and still held, and the creator's. A coin whose float sits in one wallet can be dumped
   * through any stop in one trade.
   */
  concentration(mint: string): { top: number; creator: number } {
    const held = this.#holdings.get(mint);
    const c = this.coins.get(mint);
    if (held === undefined || c === undefined) return { top: 0, creator: 0 };
    let total = 0;
    let top = 0;
    for (const v of held.values()) {
      total += v;
      if (v > top) top = v;
    }
    if (total <= 0) return { top: 0, creator: 0 };
    return { top: top / total, creator: (held.get(c.creator) ?? 0) / total };
  }
  /** Mints touched by the batch being answered, in event order. */
  touched: string[] = [];

  /** Fold one batch's events in; returns the mints they touched. */
  read(events: readonly ChainEvent[]): string[] {
    for (const m of this.touched) {
      const c = this.coins.get(m);
      if (c) {
        c.boughtNow = false;
        c.soldNow = false;
        c.bigSellNow = 0n;
      }
    }
    const seen = new Set<string>();
    const touched: string[] = [];
    for (const e of events) {
      if (e.event === 'CreateEvent') {
        this.coins.set(e.mint, {
          mint: e.mint,
          bornSlot: e.slot,
          reserve: 0n,
          peak: 0n,
          peakBefore: 0n,
          peakSlot: e.slot,
          trades: 0,
          buyers: 0,
          feeBps: FALLBACK_FEE_BPS,
          lastSlot: e.slot,
          boughtNow: false,
          soldNow: false,
          bigSellNow: 0n,
          complete: false,
          creator: e.user,
          creatorSold: false,
          sells: 0,
          firstAt: new Map(),
          recent: [],
        });
        this.#holdings.set(e.mint, new Map());
      } else {
        const c = this.coins.get(e.mint);
        if (c === undefined) continue;
        if (!seen.has(e.mint)) c.peakBefore = c.peak;
        if (e.event === 'CompleteEvent') {
          c.complete = true;
        } else {
          c.reserve = BigInt(e.real_quote_reserves);
          if (c.reserve > c.peak) {
            c.peak = c.reserve;
            c.peakSlot = e.slot;
          }
          c.trades += 1;
          c.lastSlot = e.slot;
          const fee = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
          if (fee > 0n) c.feeBps = fee;
          const solNow = Number(c.reserve) / 1e9;
          for (const L of LEVELS_SOL) if (solNow >= L && !c.firstAt.has(L)) c.firstAt.set(L, e.slot);
          const amt = Number(e.sol_amount) / 1e9;
          c.recent.push({ slot: e.slot, sol: e.is_buy ? amt : -amt, user: e.user });
          if (c.recent.length > RECENT) c.recent.shift();
          if (!e.is_buy) {
            c.sells += 1;
            if (e.user === c.creator) c.creatorSold = true;
          }
          const held = this.#holdings.get(e.mint)!;
          const tokens = Number(e.token_amount) / 1e6;
          const before = held.get(e.user);
          if (e.is_buy) {
            c.boughtNow = true;
            if (before === undefined) c.buyers += 1;
            held.set(e.user, (before ?? 0) + tokens);
          } else {
            held.set(e.user, Math.max(0, (before ?? 0) - tokens));
            c.soldNow = true;
            const out = BigInt(e.sol_amount);
            if (out > c.bigSellNow) c.bigSellNow = out;
          }
        }
      }
      if (!seen.has(e.mint)) {
        seen.add(e.mint);
        touched.push(e.mint);
      }
    }
    this.touched = touched;
    return touched;
  }
}
