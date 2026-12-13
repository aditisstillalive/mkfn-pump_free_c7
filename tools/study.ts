// Research only, never run by the entry. The coin population of each cached window: how many
// curves reach each real-SOL reserve level, how many complete, and, for coins at a level, what
// share went on to complete (the ride's payoff) and how old they were when they got there.
//
//   node tools/study.ts <win dir> [split]

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

const [winDir, split = 'in'] = process.argv.slice(2);
const index: { name: string; split: string }[] = JSON.parse(readFileSync(join(winDir!, 'index.json'), 'utf8'));
const LEVELS = [10, 20, 30, 45, 60, 70, 80];

const sum = new Map<number, { reach: number; complete: number; ages: number[] }>();
for (const L of LEVELS) sum.set(L, { reach: 0, complete: 0, ages: [] });
for (const w of index.filter((x) => x.split === split || split === 'all')) {
  const lines = gunzipSync(readFileSync(join(winDir!, `${w.name}.ndjson.gz`))).toString('utf8').split('\n');
  const born = new Map<string, number>();
  const firstAt = new Map<string, Map<number, number>>();
  const done = new Set<string>();
  for (const l of lines) {
    if (!l) continue;
    const e = JSON.parse(l);
    if (e.event === 'CreateEvent') {
      born.set(e.mint, e.slot);
      firstAt.set(e.mint, new Map());
    } else if (e.event === 'CompleteEvent') done.add(e.mint);
    else if (born.has(e.mint)) {
      const r = Number(e.real_quote_reserves) / 1e9;
      const f = firstAt.get(e.mint)!;
      for (const L of LEVELS) if (r >= L && !f.has(L)) f.set(L, e.slot - born.get(e.mint)!);
    }
  }
  const row = LEVELS.map((L) => [...firstAt.values()].filter((f) => f.has(L)).length);
  console.log(`${w.name.padEnd(12)} coins ${String(born.size).padStart(4)} complete ${String(done.size).padStart(2)}  reach ${LEVELS.map((L, i) => `${L}:${row[i]}`).join(' ')}`);
  for (const [mint, f] of firstAt) {
    for (const L of LEVELS) {
      if (!f.has(L)) continue;
      const s = sum.get(L)!;
      s.reach++;
      if (done.has(mint)) s.complete++;
      s.ages.push(f.get(L)!);
    }
  }
}
for (const [L, s] of sum) {
  const a = s.ages.sort((x, y) => x - y);
  console.log(`level ${L}: ${s.reach} coins, ${s.complete} completed (${((100 * s.complete) / Math.max(1, s.reach)).toFixed(0)}%), age at first touch p25 ${a[Math.floor(a.length / 4)]} med ${a[Math.floor(a.length / 2)]} p75 ${a[Math.floor((3 * a.length) / 4)]}`);
}
