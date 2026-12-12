// Analytical vs simulated, per champion: DPS, combo and heal/shield totals (LEVEL=n, default 18; ITEMS=id,id for a build).
// Usage: vite-node scripts/analytic-check.ts [Champion...] [-q]
import { kits } from '../src/content/champions';
import { restoreTotals } from '../src/engine/sim';
import { defaultInput } from '../src/model/defaults';
import { makeEvaluator } from '../src/model/evaluate';
import { autoRanks } from '../src/model/ranks';
const args = process.argv.slice(2);
const verbose = !args.includes('-q');
const names = args.filter((a) => a !== '-q');
const items = (process.env.ITEMS ?? '').split(',').filter(Boolean).map(Number);
const summary: string[] = [];
for (const champion of names.length ? names : Object.keys(kits)) {
  const kit = kits[champion];
  const missing = (['Q', 'W', 'E', 'R'] as const).filter((s) => !kit.abilities[s].analytic);
  if (kit.effect.hooks && !kit.effect.analytic) missing.unshift('P' as never);
  const i = defaultInput();
  i.champion = champion;
  const level = Number(process.env.LEVEL ?? 18);
  i.level = level;
  i.ranks = autoRanks(level, kit.defaultMaxOrder, kit);
  i.items = items;
  i.scenario.combo = [...kit.defaultCombo];
  i.scenario.priority = [...kit.defaultPriority];
  const ev = makeEvaluator(i);
  const fmtRows = (r: { breakdown: { source: string; total: number; type: string; nearby?: boolean }[] }, k: number) =>
    r.breakdown.map((x) => `${x.type === 'heal' ? '+' : x.type === 'shield' ? '#' : ''}${x.source.replace(/^[QWER] · /, (m) => m[0] + ':')}:${(x.total * k).toFixed(0)}`).join('  ');
  const line: string[] = [champion.padEnd(12), missing.length ? `MISSING ${missing.join('')}` : 'ok'];
  for (const k of ['dps', 'combo'] as const) {
    const s = ev(items, { [k]: true })[k]!;
    const a = ev(items, { [k]: true, mode: 'expr' })[k]!;
    const sv = k === 'dps' ? s.dps : s.total;
    const av = k === 'dps' ? a.dps : a.total;
    const hs = restoreTotals(s.breakdown);
    const ha = restoreTotals(a.breakdown);
    const hsum = (t: typeof hs, d: number) => (t.selfHeal + t.selfShield + t.allyHeal + t.allyShield) / d;
    line.push(`${k} ${sv.toFixed(0)}→${av.toFixed(0)} (${(av / sv).toFixed(2)})`, `hp ${hsum(hs, k === 'dps' ? s.duration : 1).toFixed(0)}→${hsum(ha, k === 'dps' ? a.duration : 1).toFixed(0)}`);
    if (verbose) {
      console.log(`  ${k} SIM ${fmtRows(s, k === 'dps' ? 1 / s.duration : 1)}`);
      console.log(`  ${k} AN  ${fmtRows(a, 1)}`);
    }
  }
  summary.push(line.join('  '));
  if (verbose) console.log(line.join('  '));
}
if (!verbose) console.log(summary.join('\n'));
