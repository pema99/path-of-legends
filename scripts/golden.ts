/**
 * Golden-output regression check for the simulator.
 *
 *   vite-node scripts/golden.ts write <file.json>   record current outputs
 *   vite-node scripts/golden.ts check <file.json>   compare (1e-9 relative on numbers)
 *
 * Evaluates a diverse set of builds × rune pages × levels × options for every
 * metric (combo, steady-state DPS, eHP), plus optimizer top results on a small pool.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isRestore, type SimResult } from '../src/engine/sim';
import type { ActionId } from '../src/engine/types';
import { defaultInput } from '../src/model/defaults';
import { makeEvaluator } from '../src/model/evaluate';
import { optimize } from '../src/model/optimizer';
import { autoRanks } from '../src/model/ranks';
import type { CalcInput, RunePage } from '../src/model/types';

const PAGES: Record<string, RunePage> = {
  grasp: {
    primaryTree: 8400,
    keystone: 8437,
    primary: [8446, 8429, 8451],
    secondaryTree: 8300,
    secondary: [8345, 8347],
    shards: ['adaptive', 'healthScaling', 'healthScaling'],
  },
  conqueror: {
    primaryTree: 8000,
    keystone: 8010,
    primary: [9111, 9105, 8014],
    secondaryTree: 8200,
    secondary: [8210, 8237],
    shards: ['adaptive', 'adaptive', 'health'],
  },
  pta: {
    primaryTree: 8000,
    keystone: 8005,
    primary: [9111, 9104, 8017],
    secondaryTree: 8400,
    secondary: [8429, 8451],
    shards: ['attackSpeed', 'moveSpeed', 'tenacity'],
  },
  comet: {
    primaryTree: 8200,
    keystone: 8229,
    primary: [8226, 8210, 8237],
    secondaryTree: 8300,
    secondary: [8345, 8316],
    shards: ['abilityHaste', 'adaptive', 'healthScaling'],
  },
  comet2: {
    primaryTree: 8200,
    keystone: 8229,
    primary: [8226, 8233, 8236],
    secondaryTree: 8000,
    secondary: [9104, 8299],
    shards: ['adaptive', 'adaptive', 'healthScaling'],
  },
  aftershock: {
    primaryTree: 8400,
    keystone: 8439,
    primary: [8446, 8429, 8451],
    secondaryTree: 8000,
    secondary: [9105, 8299],
    shards: ['abilityHaste', 'healthScaling', 'healthScaling'],
  },
};

const ITEM_SETS: number[][] = [
  [],
  [3047, 3084, 3068],
  [3047, 6653, 8010, 4633, 3089, 3115],
  [3047, 3748, 6662, 3084, 3068, 2502],
  [3877, 2524, 3742, 6664, 3041, 8020],
  [3111, 3084, 3083, 6665, 4401, 2504],
  [3047, 3877, 2524, 3068, 6653],
  [8010, 4633, 3089, 2502],
  [3006, 3115, 3748, 2524, 6662],
];

interface Variant {
  name: string;
  level: number;
  page: string;
  options?: CalcInput['options'];
  settings?: CalcInput['settings'];
  combo?: ActionId[];
  priority?: ActionId[];
  enemy?: Partial<CalcInput['enemy']>;
}

const VARIANTS: Variant[] = [
  { name: 'default', level: 11, page: 'grasp' },
  { name: 'lvl18-conq', level: 18, page: 'conqueror', options: { 'item:8010': { mode: 'sim' } } },
  { name: 'lvl11-conq-pre', level: 11, page: 'conqueror', options: { 'rune:8010': { startStacks: 6 } } },
  { name: 'lvl6-pta', level: 6, page: 'pta', enemy: { startHealthPct: 50 } },
  { name: 'lvl13-comet', level: 13, page: 'comet', options: { 'rune:8229': { distance: 50 } }, settings: { dotTail: false } },
  { name: 'lvl16-comet2', level: 16, page: 'comet2', settings: { selfHealthPct: 40, gameMinute: 35 } },
  {
    name: 'lvl14-aftershock',
    level: 14,
    page: 'aftershock',
    options: {
      'kit:TahmKench': { regurgitate: '3', wHitsChampion: false },
      'item:3084': { charged: false },
      'item:8010': { mode: 'sim' },
    },
    enemy: { bonusArmor: 60, bonusMr: 40, bonusHealth: 800 },
  },
  {
    name: 'lvl9-skip',
    level: 9,
    page: 'grasp',
    options: { 'rune:8437': { charged: false } },
    combo: ['R', 'Q', 'E', 'AA', 'W', 'AA', 'Q'],
    priority: ['Q', 'W', 'AA'],
  },
  { name: 'lvl11-noAA', level: 11, page: 'conqueror', priority: ['R', 'Q', 'W'], combo: ['Q', 'W', 'Q', 'AA', 'AA', 'AA', 'R'] },
  { name: 'lvl11-AAonly', level: 11, page: 'pta', priority: ['AA'], combo: ['AA', 'AA', 'AA', 'AA'] },
];

function makeInput(v: Variant): CalcInput {
  const input = defaultInput();
  input.level = v.level;
  input.ranks = autoRanks(v.level, ['Q', 'W', 'E']);
  input.runes = PAGES[v.page];
  input.options = v.options ?? {};
  input.settings = v.settings ?? {};
  input.enemy = { ...input.enemy, level: v.level, ...v.enemy };
  if (v.combo) input.scenario.combo = v.combo;
  if (v.priority) input.scenario.priority = v.priority;
  return input;
}

const simSummary = (r: SimResult, fullTimeline: boolean) => ({
  total: r.total,
  duration: r.duration,
  dps: r.dps,
  // Damage rows (heal / shield rows are tracked separately and aren't part of this snapshot).
  breakdown: r.breakdown.filter((b) => !isRestore(b) && !b.nearby).map((b) => [b.source, b.effectId, b.type, b.slot ?? '', b.total, b.raw, b.count]),
  timeline: fullTimeline ? r.timeline.map((e) => [e.t, e.action]) : r.timeline.length,
  timelineTail: r.timeline.slice(-5).map((e) => [e.t, e.action]),
  notes: r.notes,
});

function collect() {
  const out: Record<string, unknown> = {};
  for (const v of VARIANTS) {
    const input = makeInput(v);
    const ev = makeEvaluator(input);
    for (const items of ITEM_SETS) {
      const e = ev(items, { combo: true, dps: true, ehp: true });
      out[`${v.name}|${items.join(',')}`] = {
        combo: simSummary(e.combo!, true),
        dps: simSummary(e.dps!, false),
        ehp: e.ehp!.ehp,
      };
      const x = ev(items, { combo: true, dps: true, mode: 'expr' });
      out[`expr|${v.name}|${items.join(',')}`] = { combo: simSummary(x.combo!, true), dps: simSummary(x.dps!, true) };
    }
  }
  const pool = [3068, 6664, 3084, 3083, 3075, 3089, 6653, 3115, 4633, 8010, 3748, 6662];
  for (const vn of ['default', 'lvl18-conq', 'lvl14-aftershock'])
    for (const metric of ['combo', 'dps', 'ehp'] as const) {
      const input = makeInput(VARIANTS.find((v) => v.name === vn)!);
      const r = optimize({ input, pool, locked: [3047], slots: 3, metric, perGold: false, topK: 5 });
      out[`opt|${vn}|${metric}`] = {
        evaluated: r.evaluated,
        results: r.results.map((b) => [b.items.join(','), b.value, b.metrics.combo, b.metrics.dps, b.metrics.ehp]),
      };
    }
  return out;
}

function compare(a: unknown, b: unknown, path: string, errs: string[], worst: { rel: number; path: string }) {
  if (typeof a === 'number' && typeof b === 'number') {
    const rel = a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
    if (rel > worst.rel) Object.assign(worst, { rel, path });
    if (!(rel <= 1e-9)) errs.push(`${path}: ${a} vs ${b} (rel ${rel.toExponential(2)})`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) errs.push(`${path}: length ${a.length} vs ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) compare(a[i], b[i], `${path}[${i}]`, errs, worst);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) compare((a as never)[k], (b as never)[k], `${path}.${k}`, errs, worst);
    return;
  }
  if (a !== b) errs.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

const [mode, file] = process.argv.slice(2);
if (!file || (mode !== 'write' && mode !== 'check')) {
  console.error('usage: golden.ts write|check <file.json>');
  process.exit(2);
}
const t0 = performance.now();
const current = collect();
const ms = Math.round(performance.now() - t0);
if (mode === 'write') {
  writeFileSync(file, JSON.stringify(current));
  console.log(`wrote ${Object.keys(current).length} cases to ${file} (${ms} ms)`);
} else {
  const golden = JSON.parse(readFileSync(file, 'utf8'));
  const errs: string[] = [];
  const worst = { rel: 0, path: '' };
  compare(golden, JSON.parse(JSON.stringify(current)), '', errs, worst);
  console.log(`${Object.keys(golden).length} cases, worst rel diff ${worst.rel.toExponential(2)} at ${worst.path || '-'} (${ms} ms)`);
  if (errs.length) {
    console.log(`${errs.length} mismatches:`);
    for (const e of errs.slice(0, 30)) console.log('  ' + e);
    process.exit(1);
  }
  console.log('OK');
}
