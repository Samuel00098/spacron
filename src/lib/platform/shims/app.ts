import { getElectronBridge } from '../bridge';

export async function getVersion(): Promise<string> {
  const bridge = getElectronBridge();
  return bridge ? bridge.app.getVersion() : '0.0.0';
}

export async function getName(): Promise<string> {
  return 'Spacron';
}
