import { afterEach, expect, it } from 'vitest';
import { installDashStorageGuard, isDashWritableStorageKey } from './dash-storage-guard';

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length(): number { return this.data.size; }
  clear(): void { this.data.clear(); }
  getItem(key: string): string | null { return this.data.get(key) ?? null; }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string): void { this.data.delete(key); }
  setItem(key: string, value: string): void { this.data.set(key, String(value)); }
}

let restore: (() => void) | null = null;

afterEach(() => {
  restore?.();
  restore = null;
});

it('blocks Dash from writing or deleting main-owned localStorage keys while keeping reads and Dash keys working', () => {
  const ls = new MemoryStorage();
  const ss = new MemoryStorage();
  Object.assign(globalThis, { window: { localStorage: ls, sessionStorage: ss }, localStorage: ls });

  ls.setItem('forge_setting_computerUse', 'true');
  ls.setItem('spacron_structured_sessions', '{"main":"keep"}');
  ls.setItem('spacron_chat_scope', '"project"');

  restore = installDashStorageGuard(true);

  // Reading main-owned keys still works.
  expect(ls.getItem('forge_setting_computerUse')).toBe('true');
  expect(ls.getItem('spacron_structured_sessions')).toBe('{"main":"keep"}');

  // Attempts to overwrite, remove, or clear main-owned keys are silently ignored.
  ls.setItem('forge_setting_computerUse', 'false');
  ls.setItem('spacron_structured_sessions', '{}');
  ls.removeItem('spacron_chat_scope');
  ls.clear();

  expect(ls.getItem('forge_setting_computerUse')).toBe('true');
  expect(ls.getItem('spacron_structured_sessions')).toBe('{"main":"keep"}');
  expect(ls.getItem('spacron_chat_scope')).toBe('"project"');

  // sessionStorage is unaffected even though it shares the same prototype.
  ss.setItem('any_key', 'ok');
  expect(ss.getItem('any_key')).toBe('ok');

  // Dash-owned keys can still be written and removed normally.
  ls.setItem('spacron_dash_structured_sessions', '{"dash":"ok"}');
  ls.setItem('spacron_agent_pill', '1');
  ls.setItem('spacron_computer_agent_ready', '{"recordId":"r1"}');
  expect(ls.getItem('spacron_dash_structured_sessions')).toBe('{"dash":"ok"}');
  expect(ls.getItem('spacron_agent_pill')).toBe('1');
  ls.removeItem('spacron_computer_agent_ready');
  expect(ls.getItem('spacron_computer_agent_ready')).toBeNull();
  expect(isDashWritableStorageKey('spacron_dash_interrupted_task')).toBe(true);
  expect(isDashWritableStorageKey('spacron_chat_threads')).toBe(false);
});
