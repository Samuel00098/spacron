import { getElectronBridge } from '../bridge';

export async function open(options?: Record<string, unknown>): Promise<string | string[] | null> {
  const bridge = getElectronBridge();
  return bridge ? bridge.dialog.open(options) : null;
}

export async function save(options?: Record<string, unknown>): Promise<string | null> {
  const bridge = getElectronBridge();
  return bridge ? bridge.dialog.save(options) : null;
}

export async function ask(message: string, options?: string | Record<string, unknown>): Promise<boolean> {
  const bridge = getElectronBridge();
  if (!bridge) return false;
  const opts = typeof options === 'string' ? { title: options } : options;
  return bridge.dialog.ask(message, opts);
}

export async function confirm(
  message: string,
  options?: string | Record<string, unknown>,
): Promise<boolean> {
  return ask(message, options);
}

export async function message(
  msg: string,
  options?: string | Record<string, unknown>,
): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  const opts = typeof options === 'string' ? { title: options } : options;
  await bridge.dialog.message(msg, opts);
}
