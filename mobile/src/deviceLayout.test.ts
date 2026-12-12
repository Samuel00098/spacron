import { describe, expect, it, vi } from 'vitest';

vi.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import { resolveDeviceLayout } from './deviceLayout';

describe('resolveDeviceLayout', () => {
  it('uses vertical layout on portrait phones', () => {
    const layout = resolveDeviceLayout({ width: 412, height: 915, nativeDeviceType: 1 });
    expect(layout.deviceClass).toBe('phone');
    expect(layout.orientation).toBe('portrait');
    expect(layout.splitLayout).toBe(false);
    expect(layout.shortLandscape).toBe(false);
  });

  it('uses compact split-pane layout on landscape phones', () => {
    const layout = resolveDeviceLayout({ width: 915, height: 412, nativeDeviceType: 1 });
    expect(layout.deviceClass).toBe('phone');
    expect(layout.orientation).toBe('landscape');
    expect(layout.splitLayout).toBe(true);
    expect(layout.shortLandscape).toBe(true);
    expect(layout.sidebarWidth).toBeLessThanOrEqual(340);
  });

  it('uses full tablet split-pane layout on landscape tablets', () => {
    const layout = resolveDeviceLayout({ width: 1280, height: 800, nativeDeviceType: 2 });
    expect(layout.deviceClass).toBe('tablet');
    expect(layout.orientation).toBe('landscape');
    expect(layout.splitLayout).toBe(true);
    expect(layout.shortLandscape).toBe(false);
    expect(layout.sidebarWidth).toBeGreaterThanOrEqual(310);
    expect(layout.botCols).toBe(1);
  });

  it('keeps vertical layout on portrait tablets while sizing for tablet screens', () => {
    const layout = resolveDeviceLayout({ width: 800, height: 1280, nativeDeviceType: 2 });
    expect(layout.deviceClass).toBe('tablet');
    expect(layout.orientation).toBe('portrait');
    expect(layout.splitLayout).toBe(false);
    expect(layout.hPad).toBe(24);
    expect(layout.botCols).toBe(3);
  });

  it('detects unfolded foldables as tablets when shortest side >= 600', () => {
    const layout = resolveDeviceLayout({ width: 884, height: 717, nativeDeviceType: 1 });
    expect(layout.deviceClass).toBe('tablet');
    expect(layout.splitLayout).toBe(true);
  });

  it('accounts for horizontal notch/cutout insets when sizing split panes', () => {
    const layout = resolveDeviceLayout({ width: 844, height: 390, horizontalInsets: 88, nativeDeviceType: 1 });
    expect(layout.usableWidth).toBe(756);
    expect(layout.sidebarWidth + layout.detailWidth).toBe(756);
    expect(layout.splitLayout).toBe(true);
    expect(layout.shortLandscape).toBe(true);
  });
});
