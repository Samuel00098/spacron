import { expect, it } from 'vitest';
import { machineLabel } from './chat-machine';

const vps = { id: 'v', name: 'My VPS' };

it('names the server a chat runs on, even after it is renamed or removed', () => {
  expect(machineLabel({ machine: { id: 'v', name: 'Old' }, cwd: '/srv' }, [vps])).toEqual({ name: 'My VPS', remote: true });
  expect(machineLabel({ machine: { id: 'gone', name: 'Old' }, cwd: '/srv' }, [vps])).toEqual({ name: 'Old', remote: true });
  expect(machineLabel({ machine: null, cwd: '/srv' }, [vps], false)).toEqual({ name: 'This computer', remote: false });
});

it('works out older chats from their folder, and says nothing when it cannot', () => {
  const local = { name: 'This computer', remote: false };
  expect(machineLabel({ cwd: '/home/me' }, [], false)).toEqual(local);
  expect(machineLabel({ cwd: 'C:\\work' }, [vps], true)).toEqual(local);
  expect(machineLabel({ cwd: '/srv/app' }, [vps], true)).toEqual({ name: 'My VPS', remote: true });
  expect(machineLabel({ cwd: '/srv/app' }, [vps, { id: 'b', name: 'B' }], true)).toEqual({ name: 'Server', remote: true });
  expect(machineLabel({ cwd: '/home/me' }, [vps], false)).toBeNull();
});

it('uses the real name of this computer when the app knows it', () => {
  const page = globalThis as { window?: unknown };
  page.window = { __spacronBridge: { computerName: 'Studio-Mac.local' } };
  try {
    expect(machineLabel({ machine: null, cwd: '/srv' }, [vps], false)).toEqual({ name: 'Studio-Mac', remote: false });
  } finally { delete page.window; }
});
