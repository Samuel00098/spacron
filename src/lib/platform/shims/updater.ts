import { getElectronBridge } from '../bridge';

export type DownloadEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number; contentLength?: number; percent?: number } }
  | { event: 'Finished'; data?: Record<string, never> };

export interface Update {
  available: boolean;
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
  download(onEvent?: (event: DownloadEvent) => void): Promise<void>;
  install(): Promise<void>;
  downloadAndInstall(onEvent?: (event: DownloadEvent) => void): Promise<void>;
  close(): Promise<void>;
}

export async function check(): Promise<Update | null> {
  const bridge = getElectronBridge();
  if (!bridge) return null;
  const res = await bridge.updater.check();
  if (!res || !res.available || !res.version) return null;
  const currentVersion = await bridge.app.getVersion();
  const download = async (onEvent?: (event: DownloadEvent) => void) => {
    const unlisten = bridge.listen('updater:progress', (payload) => {
      if (onEvent && payload && typeof payload === 'object') {
        onEvent(payload as DownloadEvent);
      }
    });
    try {
      await bridge.updater.downloadAndInstall();
    } finally {
      unlisten();
    }
  };
  return {
    available: true,
    version: res.version,
    currentVersion,
    body: res.body,
    date: res.date,
    download,
    async install() {},
    downloadAndInstall: download,
    async close() {},
  };
}
