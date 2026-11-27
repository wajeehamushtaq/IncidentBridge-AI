import { useCallback, useEffect, useState } from 'react';
import type { ErrorDetail, Result } from './api';

export type ResourceState<T> =
  { status: 'loading' } | { status: 'error'; error: ErrorDetail } | { status: 'ready'; data: T };

export function useResource<T>(load: () => Promise<Result<T>>): [ResourceState<T>, () => void] {
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    load().then((r) => {
      if (cancelled) return;
      setState(r.ok ? { status: 'ready', data: r.data } : { status: 'error', error: r.error });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `load` is stable per page, and `tick` triggers reloads
  }, [tick]);

  return [state, reload];
}
