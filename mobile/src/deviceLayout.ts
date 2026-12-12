import { useEffect, useMemo, useState } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireOptionalNativeModule } from 'expo';

export type DeviceClass = 'phone' | 'tablet' | 'desktop';
export type Orientation = 'portrait' | 'landscape';

/** Numeric values matching expo-device's DeviceType enum (0=UNKNOWN, 1=PHONE, 2=TABLET, 3=DESKTOP, 4=TV). */
export type NativeDeviceType = 0 | 1 | 2 | 3 | 4 | null;

export interface DeviceLayout {
  deviceClass: DeviceClass;
  deviceLabel: string;
  orientation: Orientation;
  splitLayout: boolean;
  shortLandscape: boolean;
  usableWidth: number;
  sidebarWidth: number;
  detailWidth: number;
  compact: boolean;
  hPad: number;
  botCols: number;
}

export function resolveDeviceLayout({
  width,
  height,
  fontScale = 1,
  horizontalInsets = 0,
  nativeDeviceType = null,
  isPad = false,
}: {
  width: number;
  height: number;
  fontScale?: number;
  horizontalInsets?: number;
  nativeDeviceType?: NativeDeviceType;
  isPad?: boolean;
}): DeviceLayout {
  const usableWidth = Math.max(240, width - Math.max(0, horizontalInsets));
  const shortestSide = Math.min(width, height);
  const orientation: Orientation = width > height ? 'landscape' : 'portrait';

  let deviceClass: DeviceClass;
  if (nativeDeviceType === 3) {
    deviceClass = 'desktop';
  } else if (nativeDeviceType === 2 || isPad) {
    deviceClass = 'tablet';
  } else if (nativeDeviceType === 1) {
    // Unfolded foldables often report PHONE at the OS level while opening to a tablet-sized screen.
    deviceClass = shortestSide >= 600 ? 'tablet' : 'phone';
  } else {
    deviceClass = shortestSide >= 600 ? 'tablet' : 'phone';
  }

  // Keep standard vertical layout in portrait; switch to horizontal split-pane
  // in landscape (tablets, foldables, wide landscape phones) and desktop windows.
  const splitLayout = (orientation === 'landscape' && usableWidth >= 560)
    || (deviceClass === 'desktop' && usableWidth >= 760);

  const sidebarWidth = splitLayout
    ? deviceClass === 'phone'
      ? Math.min(336, Math.max(264, Math.round(usableWidth * 0.39)))
      : Math.min(410, Math.max(308, Math.round(usableWidth * 0.35)))
    : usableWidth;

  const detailWidth = splitLayout ? Math.max(280, usableWidth - sidebarWidth) : usableWidth;
  const shortLandscape = splitLayout && height < 500;
  const compact = (splitLayout ? sidebarWidth : usableWidth) < 350;
  const hPad = splitLayout
    ? (deviceClass === 'tablet' || deviceClass === 'desktop' ? 14 : 10)
    : (deviceClass === 'tablet' ? 24 : compact ? 12 : 16);

  const botCols = splitLayout
    ? 1
    : deviceClass === 'tablet' && usableWidth >= 680 && fontScale <= 1.25
      ? 3
      : usableWidth >= 390 && fontScale <= 1.25
        ? 2
        : 1;

  const deviceLabel = deviceClass === 'desktop' ? 'Desktop' : deviceClass === 'tablet' ? 'Tablet' : 'Phone';

  return {
    deviceClass,
    deviceLabel,
    orientation,
    splitLayout,
    shortLandscape,
    usableWidth,
    sidebarWidth,
    detailWidth,
    compact,
    hPad,
    botCols,
  };
}

let cachedNativeType: NativeDeviceType | undefined;

export function useDeviceLayout(): DeviceLayout {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [nativeType, setNativeType] = useState<NativeDeviceType>(cachedNativeType ?? null);
  const isPad = Platform.OS === 'ios' && Boolean((Platform as { isPad?: boolean }).isPad);
  const horizontalInsets = insets.left + insets.right;

  useEffect(() => {
    if (cachedNativeType !== undefined) return;
    if (!requireOptionalNativeModule('ExpoDevice')) {
      cachedNativeType = null;
      return;
    }
    let active = true;
    void import('expo-device')
      .then((Device) => Device.getDeviceTypeAsync())
      .then((value) => {
        const mapped = (value >= 0 && value <= 4 ? value : 0) as NativeDeviceType;
        cachedNativeType = mapped;
        if (active) setNativeType(mapped);
      })
      .catch(() => {
        cachedNativeType = null;
      });
    return () => { active = false; };
  }, []);

  return useMemo(
    () => resolveDeviceLayout({ width, height, fontScale, horizontalInsets, nativeDeviceType: nativeType, isPad }),
    [width, height, fontScale, horizontalInsets, nativeType, isPad],
  );
}
