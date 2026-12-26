import { useCallback, useInsertionEffect, useMemo, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';

/**
 * One view can show many threads in turn without being rebuilt. What belongs to
 * a thread is held under its scope, and each visit to a thread is a new scope:
 * state and refs start over as they would in a fresh view, and a late write
 * from the thread left behind goes nowhere.
 *
 * Effects, memos and callbacks in such a view list the scope in their deps, so
 * they start over with it too.
 */
export interface ThreadScope { key: string | undefined; left: boolean }

export function useThreadScope(key: string | undefined): ThreadScope {
  const scope = useMemo<ThreadScope>(() => ({ key, left: false }), [key]);
  // Before refs attach and layout effects run, which may already write state.
  useInsertionEffect(() => {
    scope.left = false;
    return () => { scope.left = true; };
  }, [scope]);
  return scope;
}

export function useThreadState<T>(scope: ThreadScope, init: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per scope, like useState's initial value
  const first = useMemo(() => (typeof init === 'function' ? (init as () => T)() : init), [scope]);
  const [held, setHeld] = useState<{ scope: ThreadScope; value: T }>({ scope, value: first });
  const set = useCallback((next: SetStateAction<T>) => {
    if (scope.left) return;
    setHeld((current) => {
      const value = current.scope === scope ? current.value : first;
      const wanted = typeof next === 'function' ? (next as (value: T) => T)(value) : next;
      return Object.is(wanted, value) ? current : { scope, value: wanted };
    });
  }, [scope, first]);
  return [held.scope === scope ? held.value : first, set];
}

export function useThreadRef<T>(scope: ThreadScope, init: T): RefObject<T> {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new ref per scope, not per initial value
  return useMemo(() => ({ current: init }), [scope]);
}
