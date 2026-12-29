import type { PersistedSketchScene } from './legacySketchToScene';

/**
 * Shared contract between Spacron's Sketch room host (`ExcalidrawRemoteCanvas`)
 * and the self-updating standalone Excalidraw bundle (`src/excalidraw-bundle/`).
 *
 * Bump `EXCALIDRAW_BUNDLE_PROTOCOL_VERSION` only for breaking bridge changes;
 * the updater refuses bundles whose `protocolVersion` does not match, falling
 * back cleanly to the built-in `@excalidraw/excalidraw` chunk.
 */
export const EXCALIDRAW_BUNDLE_PROTOCOL_VERSION = 1;
export const EXCALIDRAW_BUNDLE_SCHEME = 'spacron-excalidraw';
export const EXCALIDRAW_BUNDLE_ORIGIN = `${EXCALIDRAW_BUNDLE_SCHEME}://bundle`;

export type ExcalidrawScenePayload = Pick<
  PersistedSketchScene,
  'elements' | 'files' | 'canvasBackground'
>;

export type HostToBundleMessage =
  | {
      source: 'spacron-excalidraw-host';
      token: string;
      type: 'init';
      initialScene: ExcalidrawScenePayload;
      theme: 'light' | 'dark';
    }
  | {
      source: 'spacron-excalidraw-host';
      token: string;
      type: 'setTheme';
      theme: 'light' | 'dark';
    };

export type BundleToHostMessage =
  | {
      source: 'spacron-excalidraw';
      token: string;
      type: 'boot';
      version: string;
    }
  | {
      source: 'spacron-excalidraw';
      token: string;
      type: 'ready';
      version: string;
    }
  | {
      source: 'spacron-excalidraw';
      token: string;
      type: 'change';
      elements: PersistedSketchScene['elements'];
      files: PersistedSketchScene['files'];
      canvasBackground?: string;
    }
  | {
      source: 'spacron-excalidraw';
      token: string;
      type: 'openLink';
      url: string;
    }
  | {
      source: 'spacron-excalidraw';
      token: string;
      type: 'error';
      message: string;
    };

export interface ExcalidrawRuntimeStatus {
  /** Version shipped inside the Spacron binary (`@excalidraw/excalidraw`). */
  bundledVersion: string;
  /** Verified downloaded bundle version currently active, or null when using bundled. */
  activeVersion: string | null;
  /** URL to mount in the sandboxed iframe when `activeVersion` is non-null. */
  bundleUrl: string | null;
  /** Last version checked remotely (for diagnostics / UI). */
  latestKnownVersion: string | null;
  /** Epoch ms of the last update check, or 0 if not yet checked. */
  lastCheckedAt: number;
}

export interface ExcalidrawUpdateResult extends ExcalidrawRuntimeStatus {
  updated: boolean;
  error?: string;
}

export function isBundleToHostMessage(
  data: unknown,
  expectedToken: string,
): data is BundleToHostMessage {
  if (!data || typeof data !== 'object') return false;
  const record = data as Record<string, unknown>;
  if (record.source !== 'spacron-excalidraw') return false;
  if (record.token !== expectedToken) return false;
  return (
    record.type === 'boot' ||
    record.type === 'ready' ||
    record.type === 'change' ||
    record.type === 'openLink' ||
    record.type === 'error'
  );
}

export function isHostToBundleMessage(
  data: unknown,
  expectedToken: string,
): data is HostToBundleMessage {
  if (!data || typeof data !== 'object') return false;
  const record = data as Record<string, unknown>;
  if (record.source !== 'spacron-excalidraw-host') return false;
  if (record.token !== expectedToken) return false;
  return record.type === 'init' || record.type === 'setTheme';
}
