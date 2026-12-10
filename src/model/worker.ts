/// <reference lib="webworker" />
import { optimize, type OptimizeRequest, type Shard } from './optimizer';

export interface WorkerTask {
  id: number;
  req: OptimizeRequest;
  shard: Shard;
}

self.onmessage = (ev: MessageEvent<WorkerTask>) => {
  const { id, req, shard } = ev.data;
  try {
    let last = 0;
    const res = optimize(
      req,
      (done, total) => {
        const now = performance.now();
        if (now - last < 100) return;
        last = now;
        self.postMessage({ id, type: 'progress', done, total });
      },
      shard,
    );
    self.postMessage({ id, type: 'result', res });
  } catch (err) {
    self.postMessage({ id, type: 'result', res: { results: [], evaluated: 0, method: 'exhaustive', error: String(err) } });
  }
};
