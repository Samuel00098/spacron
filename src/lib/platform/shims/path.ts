import { getElectronBridge } from '../bridge';

export async function homeDir(): Promise<string> {
  const bridge = getElectronBridge();
  return bridge ? bridge.app.homeDir() : '';
}

export async function tempDir(): Promise<string> {
  const bridge = getElectronBridge();
  return bridge ? bridge.app.tempDir() : '';
}
