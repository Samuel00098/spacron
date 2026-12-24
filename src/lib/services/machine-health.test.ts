import { expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/workspace', () => ({ activeProject: { subscribe: () => () => {} } }));

import { createHealthWatch, type MachineHealth } from './machine-health';

const GB = 1024 ** 3;
const reading = (memory: number, disk = 100, name = 'C:\\'): MachineHealth => ({
  memory_total: 16 * GB,
  memory_available: memory * GB,
  disk: { name, total: 500 * GB, available: disk * GB },
});

it('warns about memory once it stays low, and again only after it recovers', () => {
  const warn = vi.fn();
  const check = createHealthWatch(warn);
  check(reading(1));
  check(reading(8));
  check(reading(1));
  expect(warn).not.toHaveBeenCalled();
  check(reading(1));
  check(reading(1));
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toBe('This computer is low on memory: 1.0 GB of 16.0 GB free.');
  // Hovering just above the limit is not a recovery.
  for (const free of [1.8, 1, 1]) check(reading(free));
  expect(warn).toHaveBeenCalledTimes(1);
  for (const free of [6, 1, 1]) check(reading(free));
  expect(warn).toHaveBeenCalledTimes(2);
});

it('warns once per nearly full disk and ignores an unreadable one', () => {
  const warn = vi.fn();
  const check = createHealthWatch(warn);
  check({ ...reading(8), disk: null });
  check(reading(8, 0.5));
  check(reading(8, 0.5));
  check(reading(8, 3, 'D:\\'));
  check(reading(8, 0.5));
  expect(warn.mock.calls.map(([message]) => message)).toEqual([
    'Disk C:\\ is almost full: 512 MB free.',
    'Disk D:\\ is almost full: 3.0 GB free.',
  ]);
});
