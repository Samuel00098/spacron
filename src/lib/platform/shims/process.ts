import { getElectronBridge } from '../bridge';

export async function relaunch(): Promise<void> {
  const bridge = getElectronBridge();
  if (bridge) return bridge.app.relaunch();
}

export async function exit(code = 0): Promise<void> {
  const bridge = getElectronBridge();
  if (bridge) return bridge.app.exit(code);
}
