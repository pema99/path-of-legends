/// <reference lib="webworker" />
import { bestBuildOrder, type OrderRequest } from './buildOrder';
import { contextMetrics, optimize, scoreBuilds, type OptimizeRequest, type SearchPlan, type Shard } from './optimizer';
import { searchRunes, type RuneSearchRequest } from './runeSearch';
import { statValues, type StatValueRequest } from './statValue';

export type WorkerJob =
  | { kind: 'optimize'; req: OptimizeRequest; shard: Shard; plan?: SearchPlan }
  | { kind: 'score'; req: OptimizeRequest; builds: number[][] }
  | { kind: 'context'; req: OptimizeRequest; builds: number[][] }
  | { kind: 'runes'; req: RuneSearchRequest }
  | { kind: 'order'; req: OrderRequest }
  | { kind: 'values'; req: StatValueRequest };

export type WorkerTask = WorkerJob & { id: number };

self.onmessage = (ev: MessageEvent<WorkerTask>) => {
  const task = ev.data;
  const { id } = task;
  let last = 0;
  const progress = (done: number, total: number) => {
    const now = performance.now();
    if (now - last < 100) return;
    last = now;
    self.postMessage({ id, type: 'progress', done, total });
  };
  try {
    const res =
      task.kind === 'optimize'
        ? optimize(task.req, progress, task.shard, task.plan)
        : task.kind === 'score'
          ? scoreBuilds(task.req, task.builds)
          : task.kind === 'context'
            ? contextMetrics(task.req, task.builds)
          : task.kind === 'runes'
            ? searchRunes(task.req, progress)
            : task.kind === 'order'
              ? bestBuildOrder(task.req)
              : statValues(task.req);
    self.postMessage({ id, type: 'result', res });
  } catch (err) {
    self.postMessage({ id, type: 'result', res: { results: [], evaluated: 0, method: 'exhaustive', error: String(err) } });
  }
};
