import { useEffect, useRef, useState } from 'react';
import type { WorkerJob } from '../model/worker';
import { quickPool } from '../model/workerPool';

/**
 * Run a light worker job (build order, stat values) whenever its inputs change, debounced.
 * Keeps showing the last result while a new one computes. `job` null: nothing to run.
 */
export function useQuickJob<R>(job: WorkerJob | null): { data: (R & { error?: string }) | null; loading: boolean } {
  const key = job ? JSON.stringify(job) : '';
  const [data, setData] = useState<(R & { error?: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  useEffect(() => {
    const id = ++latest.current;
    if (!job) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      quickPool.runJob<R>(job).then((res) => {
        if (latest.current !== id) return;
        setData(res);
        setLoading(false);
      });
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { data, loading };
}
