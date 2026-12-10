import { defaultPool } from '../src/content/items';
import { defaultInput } from '../src/model/defaults';
import { optimize, planSearch } from '../src/model/optimizer';

const input = defaultInput();
const metrics = (process.env.METRICS ?? 'combo,dps,ehp').split(',') as ('combo' | 'dps' | 'ehp')[];
for (const metric of metrics)
  for (const perGold of [false, true])
    for (const pruning of [false, true]) {
      const req = { input, pool: defaultPool, locked: [3047], slots: 5, metric, perGold, topK: 5, pruning };
      const plan = planSearch(req);
      const t = performance.now();
      const r = optimize(req);
      console.log(
        `${metric.padEnd(5)} ${perGold ? 'perGold' : 'total  '} pruning=${pruning ? 'on ' : 'off'}`,
        `cands=${plan.candidates.length} pruned=${plan.pruned}`,
        `${r.evaluated} evals ${Math.round(performance.now() - t)}ms`,
        `best=${r.results[0]?.value.toFixed(3)} [${[...r.results[0].items].sort().join(',')}]`,
      );
    }
