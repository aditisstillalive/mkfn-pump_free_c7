// Research only, never run by the entry. Builds the six-hour replay windows the lab scores on.
//
// Each window is cut from a published pump.fun dataset (the dev kit's 24-hour day, and the final
// kits of closed pumpfun-replay bounties) and written as one gzipped NDJSON of its universe events
// plus a meta file. A 24-hour dataset gives four contiguous 6-hour slices; a coin born before a
// slice opens is not in it, exactly as a real final window only holds coins created inside it.
//
// The split is fixed here, before any screening: windows that end by 2026-12-03 are in-sample,
// every later one is held out and stays unread until the pick.
//
//   node tools/windows.ts <harness-src dir> <finals dir (extracted final kits)> <dev kit> <out dir>

import { createReadStream, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createGunzip, gzipSync } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const [harnessDir, finalsDir, devKit, outDir] = process.argv.slice(2);
if (!outDir) throw new Error('usage: windows.ts <harness> <finals> <devkit> <out>');
const { filterUniverse } = await import(join(harnessDir, 'sim/engine.ts'));

type Split = 'in' | 'out';
interface Source {
  name: string;
  kitDir: string;
  split: Split;
  slices: number; // 1 for a 6-hour final, 4 for a 24-hour day
}

/** Held-out cutoff: a window starting on or after this date is never screened. */
const HELD_OUT_FROM = '2026-12-04';

function kitOf(slug: string): string {
  const base = join(finalsDir, slug);
  const kit = readdirSync(base).find((d) => d.endsWith('-kit'));
  if (!kit) throw new Error(`no kit under ${base}`);
  return join(base, kit);
}

const finals = readdirSync(finalsDir).filter((d) => existsSync(join(kitOf(d), 'dataset/manifest.json')));
const sources: Source[] = [{ name: 'dev', kitDir: devKit, split: 'in', slices: 4 }];
for (const slug of finals) {
  const kitDir = kitOf(slug);
  const m = JSON.parse(readFileSync(join(kitDir, 'dataset/manifest.json'), 'utf8'));
  if (m.window === undefined) continue; // not a replay dataset (a forecast kit)
  const started: string = m.window.started_at;
  sources.push({
    name: started.slice(5, 13).replace('T', 'h').replace('-', ''),
    kitDir,
    split: started >= HELD_OUT_FROM ? 'out' : 'in',
    slices: m.window.requested_hours >= 24 ? 4 : 1,
  });
}

async function readSlotRange(kitDir: string, lo: number, hi: number): Promise<unknown[]> {
  const dir = join(kitDir, 'dataset/events');
  const out: unknown[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ndjson.gz')).sort()) {
    const rl = createInterface({ input: createReadStream(join(dir, f)).pipe(createGunzip()), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line === '') continue;
      const slotAt = line.lastIndexOf('"slot":');
      const slot = Number(line.slice(slotAt + 7, line.indexOf(',', slotAt)));
      if (slot < lo || slot > hi) continue;
      out.push(JSON.parse(line));
    }
  }
  return out;
}

mkdirSync(outDir, { recursive: true });
const index: object[] = [];
for (const src of sources) {
  const m = JSON.parse(readFileSync(join(src.kitDir, 'dataset/manifest.json'), 'utf8'));
  const w = m.window;
  const span = Math.floor((w.end_slot - w.start_slot + 1) / src.slices);
  for (let i = 0; i < src.slices; i++) {
    const name = src.slices > 1 ? `${src.name}-s${i + 1}` : src.name;
    const lo = w.start_slot + i * span;
    const hi = i === src.slices - 1 ? w.end_slot : lo + span - 1;
    const file = join(outDir, `${name}.ndjson.gz`);
    const meta = { name, split: src.split, start_slot: lo, end_slot: hi, sample: m.universe.sample, started_at: w.started_at, source: src.kitDir };
    if (!existsSync(file)) {
      const raw = await readSlotRange(src.kitDir, lo, hi);
      const events = filterUniverse(raw, m.universe.sample, m.excluded_mints ?? []);
      writeFileSync(file, gzipSync(events.map((e: unknown) => JSON.stringify(e)).join('\n') + '\n'));
      console.log(`${name} ${src.split} events ${events.length} of ${raw.length}`);
    }
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(meta) + '\n');
    index.push(meta);
  }
}
// The dev phase grades the whole 24-hour day in one run: keep it as one more window, split 'dev24',
// so the lab can reproduce the dev score (never part of the in-sample summaries).
{
  const m = JSON.parse(readFileSync(join(devKit, 'dataset/manifest.json'), 'utf8'));
  const file = join(outDir, 'dev24.ndjson.gz');
  if (!existsSync(file)) {
    const raw = await readSlotRange(devKit, m.window.start_slot, m.window.end_slot);
    const events = filterUniverse(raw, m.universe.sample, m.excluded_mints ?? []);
    writeFileSync(file, gzipSync(events.map((e: unknown) => JSON.stringify(e)).join('\n') + '\n'));
  }
  const meta = { name: 'dev24', split: 'dev24', start_slot: m.window.start_slot, end_slot: m.window.end_slot, sample: m.universe.sample, started_at: m.window.started_at, source: devKit };
  writeFileSync(join(outDir, 'dev24.json'), JSON.stringify(meta) + '\n');
  index.push(meta);
}
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log(`${index.length} windows`);
