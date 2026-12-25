import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  quit: vi.fn(),
  menu: [] as Array<{ label?: string; click?: () => void }>,
  trayFails: false,
}));

vi.mock('electron', () => ({
  app: { quit: electron.quit },
  Menu: { buildFromTemplate: (items: typeof electron.menu) => { electron.menu = items; return items; } },
  Tray: class {
    constructor() { if (electron.trayFails) throw new Error('no tray'); }
    setToolTip() {}
    setContextMenu() {}
    on() {}
    isDestroyed() { return false; }
    destroy() {}
  },
}));

import { BackgroundRun } from './backgroundRun';

function setup(icon: unknown = { resize: () => ({}) }) {
  const win = {
    isDestroyed: () => false, isMinimized: () => true, isFullScreen: () => false,
    hide: vi.fn(), show: vi.fn(), focus: vi.fn(), restore: vi.fn(), close: vi.fn(),
    webContents: { setBackgroundThrottling: vi.fn() },
  };
  return { win, run: new BackgroundRun(() => win as never, () => icon as never) };
}
const choose = (label: string) => electron.menu.find((item) => item.label === label)!.click!();

describe('BackgroundRun', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    electron.quit.mockClear();
    electron.trayFails = false;
  });

  it('hides the window and opens it again from the tray', () => {
    const { win, run } = setup();
    expect(run.hide()).toBe(true);
    expect(win.hide).toHaveBeenCalledOnce();
    expect(win.close).not.toHaveBeenCalled();
    choose('Open Spacron');
    expect(win.restore).toHaveBeenCalled();
    expect(win.show).toHaveBeenCalled();
  });

  it('never hides the window without a tray icon to bring it back', () => {
    electron.trayFails = true;
    const { win, run } = setup();
    expect(run.hide()).toBe(false);
    expect(setup(null).run.hide()).toBe(false);
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('quits through a real close, and quits anyway when the page hangs', () => {
    const { win, run } = setup();
    run.hide();
    choose('Quit Spacron');
    expect(win.close).toHaveBeenCalledOnce();
    expect(run.quitting).toBe(true);
    expect(run.hide()).toBe(false);
    expect(electron.quit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(electron.quit).toHaveBeenCalledOnce();
  });
});
