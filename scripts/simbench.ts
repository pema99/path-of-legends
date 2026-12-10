/**
 * Micro-benchmark of single evaluations (ms per build) for each metric.
 *   vite-node scripts/simbench.ts [seconds-per-metric]
 */
import { defaultInput } from '../src/model/defaults';
import { makeEvaluator, type Want } from '../src/model/evaluate';

const BUILDS: number[][] = [
  [3047, 3084, 3068],
  [3047, 6653, 8010, 4633, 3089, 3115],
  [3047, 3748, 6662, 3084, 3068, 2502],
  [3877, 2524, 3742, 6664, 3041, 8020],
  [3047, 3084, 3068, 6653, 2502, 3748],
];

const seconds = Number(process.argv[2] ?? 3);
const evaluator = makeEvaluator(defaultInput());
const wants: [string, Want][] = [
  ['dps', { dps: true }],
  ['combo', { combo: true }],
  ['dps-expr', { dps: true, mode: 'expr' }],
  ['dps-1s', { dps: { warmup: 0, minWindow: 1, maxHorizon: 1 } }],
];
for (const [name, want] of wants.filter(([n]) => !process.env.ONLY || process.env.ONLY.split(",").includes(n))) {
  // warm up
  for (let i = 0; i < 200; i++) evaluator(BUILDS[i % BUILDS.length], want);
  let n = 0;
  const t0 = performance.now();
  let t = t0;
  while (t - t0 < seconds * 1000) {
    for (let i = 0; i < 50; i++) evaluator(BUILDS[n++ % BUILDS.length], want);
    t = performance.now();
  }
  console.log(`${name.padEnd(9)} ${((t - t0) / n).toFixed(4)} ms/eval (${n} evals)`);
}
