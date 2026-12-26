// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { useThreadRef, useThreadScope, useThreadState } from './useThreadScope';

it('starts each visit over and ignores writes from the one left behind', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  type Seen = { value: number; set: (next: number | ((n: number) => number)) => void; ref: { current: number } };
  let seen!: Seen;
  function View({ id }: { id?: string }) {
    const thread = useThreadScope(id);
    const [value, set] = useThreadState(thread, 0);
    seen = { value, set, ref: useThreadRef(thread, 0) };
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const show = (id?: string) => act(() => root.render(<View id={id} />));
  show('a');
  const a = seen;
  act(() => { a.set(1); a.set((n) => n + 1); });
  a.ref.current = 5;
  expect(seen.value).toBe(2);
  show('a');
  expect(seen).toMatchObject({ value: 2, ref: { current: 5 } });

  show('b');
  expect(seen).toMatchObject({ value: 0, ref: { current: 0 } });
  act(() => seen.set((n) => n + 1));
  act(() => a.set(9));
  a.ref.current = 9;
  expect(seen).toMatchObject({ value: 1, ref: { current: 0 } });

  show('a');
  expect(seen).toMatchObject({ value: 0, ref: { current: 0 } });
  act(() => a.set(9));
  expect(seen.value).toBe(0);
  act(() => root.unmount());
});
