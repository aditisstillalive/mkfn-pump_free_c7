// Research only, never run by the entry. Scores the desk on the cached six-hour windows
// (tools/windows.ts) with the house's own replay engine (the kit's harness-src: sim/engine.ts and
// sim/metrics.ts), so fills, fees, latency, failed txs and the completion closes are the grader's.
//
//   node tools/lab.ts --harness=<dir> --win=<dir> [--split=in|out|all|<name,name>] [--jobs=3]
//        [--set='<json patch of PARAMS>'] [--grid='{"ride.levelSol":[45,55], ...}'] [--seed=7]
//        [--coins]   (print per-coin PnL of each run)
//
// Per setting it prints every window's net PnL, then the summary the pick is made on: total, mean,
// median, windows above 0 and above +1 SOL (about a top-10 place on a full final board), the worst
// window, the worst drawdown, the fewest coins with a counted round trip, and the total without
// each window's best 3 coins.

import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { BotState, type Batch, type Hello } from '../vendor/makefun-bot.ts';
import { Desk, type DeskParams } from '../src/desk.ts';
import { PARAMS } from '../main.ts';

const args = new Map<string, string>();
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1]!, m[2] ?? 'true');
}
const harness = args.get('harness') ?? '';
const winDir = args.get('win') ?? '';
if (!harness || !winDir) throw new Error('--harness and --win are required');

interface WindowMeta {
  name: string;
  split: 'in' | 'out';
  end_slot: number;
  sample: { hash: 'sha256'; modulus: number; residue: number };
}

interface Result {
  setting: number;
  window: string;
  net: number;
  dd: number;
  coins: number;
  ex3: number;
  rides: number;
  perCoin?: [string, number][];
}

function deepSet(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] as Record<string, unknown>;
  o[keys[keys.length - 1]!] = value;
}

function merge(base: DeskParams, patch: Record<string, unknown>): DeskParams {
  const p = structuredClone(base) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (k.includes('.')) deepSet(p, k, v);
    else if (typeof v === 'object' && v !== null) Object.assign(p[k] as object, v);
  }
  return p as unknown as DeskParams;
}

function settings(): DeskParams[] {
  const base = merge(PARAMS, JSON.parse(args.get('set') ?? '{}'));
  const grid: Record<string, unknown[]> = JSON.parse(args.get('grid') ?? '{}');
  let out: Record<string, unknown>[] = [{}];
  for (const [k, vals] of Object.entries(grid)) out = out.flatMap((o) => vals.map((v) => ({ ...o, [k]: v })));
  return out.map((patch) => merge(base, patch));
}

function windows(): WindowMeta[] {
  const all: WindowMeta[] = JSON.parse(readFileSync(join(winDir, 'index.json'), 'utf8'));
  const split = args.get('split') ?? 'in';
  if (split === 'all') return all;
  if (split === 'in' || split === 'out') return all.filter((w) => w.split === split);
  const names = new Set(split.split(','));
  return all.filter((w) => names.has(w.name));
}

async function runWindow(w: WindowMeta, list: DeskParams[], withCoins: boolean): Promise<Result[]> {
  const { ReplayEngine } = await import(join(harness, 'sim/engine.ts'));
  const { makeHello } = await import(join(harness, 'sim/params.ts'));
  const { maxDrawdown9, countedRoundTrips } = await import(join(harness, 'sim/metrics.ts'));
  const text = gunzipSync(readFileSync(join(winDir, `${w.name}.ndjson.gz`))).toString('utf8');
  const events = text.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l));
  const dataset = { sha256: 'a'.repeat(64), events, end_slot: w.end_slot };
  const hello: Hello = makeHello({
    seed: args.get('seed') ?? '7',
    sample: w.sample,
    capital_lamports: '10000000000',
    caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
    latency_slots: 2,
    fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
  });
  const out: Result[] = [];
  for (let i = 0; i < list.length; i++) {
    const desk = new Desk(list[i]!);
    const state = new BotState(hello);
    let rides = 0;
    const engine = new ReplayEngine(dataset, hello, { schemaCheck: false });
    for (let b = engine.nextBatch() as Batch | null; b !== null; b = engine.nextBatch()) {
      state.applyBatch(b);
      const orders = state.toOrders(desk.onBatch(state, b));
      state.recordOrders(orders);
      engine.submit({ type: 'reply', seq: b.seq, orders });
    }
    const { run } = engine.finish();
    if (run.aborted) throw new Error(`${w.name}: aborted ${run.aborted}`);
    const net = Number(BigInt(run.final_account.cash_lamports) - BigInt(run.start_lamports)) / 1e9;
    const dd = Number(maxDrawdown9(run.equity.map((p: { equity_lamports: string }) => BigInt(p.equity_lamports)))) / 1e9;
    const coins = countedRoundTrips(run.round_trips, 10_000_000n).counted_mints;
    const per: [string, number][] = run.per_token.map((t: { mint: string; realized_pnl_lamports: string }) => [t.mint, Number(t.realized_pnl_lamports) / 1e9]);
    const best = per.map((x) => x[1]).sort((a, b) => b - a).slice(0, 3).filter((x) => x > 0);
    for (const t of run.round_trips) if (BigInt(t.bought_lamports) >= 100_000_000n) rides++;
    if (args.has('rejects')) {
      const why = new Map<string, number>();
      for (const f of run.resolutions) if (f.kind === 'order' && f.status !== 'filled') why.set(`${f.side}:${f.reason ?? f.status}`, (why.get(`${f.side}:${f.reason ?? f.status}`) ?? 0) + 1);
      console.error(`${w.name} setting ${i}: ${[...why].map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
    out.push({ setting: i, window: w.name, net, dd, coins, ex3: net - best.reduce((a, b) => a + b, 0), rides, ...(withCoins ? { perCoin: per.filter((x) => Math.abs(x[1]) > 0.05) } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------- worker / parent

if (args.has('worker')) {
  const list = settings();
  const names = args.get('worker')!.split(',');
  const all: WindowMeta[] = JSON.parse(readFileSync(join(winDir, 'index.json'), 'utf8'));
  for (const name of names) {
    const w = all.find((x) => x.name === name)!;
    const res = await runWindow(w, list, args.has('coins'));
    process.send!(res);
  }
  process.exit(0);
}

const list = settings();
const wins = windows();
const jobs = Math.max(1, Number(args.get('jobs') ?? 3));
const shards: string[][] = Array.from({ length: Math.min(jobs, wins.length) }, () => []);
wins.forEach((w, i) => shards[i % shards.length]!.push(w.name));
const results: Result[] = [];
await Promise.all(
  shards.map(
    (names) =>
      new Promise<void>((resolve, reject) => {
        const passthrough = process.argv.slice(2).filter((a) => !a.startsWith('--worker'));
        const child = fork(new URL(import.meta.url).pathname, [...passthrough, `--worker=${names.join(',')}`], { execArgv: ['--max-old-space-size=1200'] });
        child.on('message', (m) => results.push(...(m as Result[])));
        child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))));
      }),
  ),
);

const order = wins.map((w) => w.name);
const grid = Object.keys(JSON.parse(args.get('grid') ?? '{}'));
const fmt = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(2);
const rows: { label: string; score: number; line: string }[] = [];
for (let i = 0; i < list.length; i++) {
  const rs = order.map((n) => results.find((r) => r.setting === i && r.window === n)!);
  const nets = rs.map((r) => r.net);
  const sorted = [...nets].sort((a, b) => a - b);
  const total = nets.reduce((a, b) => a + b, 0);
  const label = grid.map((k) => `${k.split('.').pop()}=${JSON.stringify(k.split('.').reduce((o: any, kk) => o[kk], list[i]))}`).join(' ') || 'base';
  const line =
    `${label.padEnd(40)} tot ${fmt(total).padStart(7)} mean ${fmt(total / nets.length)} med ${fmt(sorted[Math.floor(sorted.length / 2)]!)} ` +
    `>0 ${nets.filter((x) => x > 0).length}/${nets.length} >1 ${nets.filter((x) => x >= 1).length} worst ${fmt(sorted[0]!)} ` +
    `dd ${Math.max(...rs.map((r) => r.dd)).toFixed(2)} coins>=${Math.min(...rs.map((r) => r.coins))} ex3 ${fmt(rs.reduce((a, r) => a + r.ex3, 0))} rides ${rs.reduce((a, r) => a + r.rides, 0)}`;
  rows.push({ label, score: total, line });
  if (args.has('detail') || list.length === 1) {
    console.log(`\n${label}`);
    for (const r of rs) {
      console.log(`  ${r.window.padEnd(12)} ${fmt(r.net).padStart(7)} dd ${r.dd.toFixed(2)} coins ${r.coins} ex3 ${fmt(r.ex3)} rides ${r.rides}`);
      if (r.perCoin) for (const [m, v] of r.perCoin) console.log(`      ${m.slice(0, 8)} ${fmt(v)}`);
    }
  }
}
console.log('');
for (const r of rows) console.log(r.line);
