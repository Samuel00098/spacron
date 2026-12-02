import { getElectronBridge } from '../bridge';

export async function isPermissionGranted(): Promise<boolean> {
  return getElectronBridge() !== null;
}

export async function requestPermission(): Promise<'granted' | 'denied' | 'default'> {
  return getElectronBridge() ? 'granted' : 'default';
}

export function sendNotification(options: string | { title: string; body?: string }): void {
  const bridge = getElectronBridge();
  if (!bridge) return;
  const title = typeof options === 'string' ? options : options.title;
  const body = typeof options === 'string' ? '' : options.body ?? '';
  void bridge.notification.show(title, body);
}
