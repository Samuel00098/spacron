import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/tauri';

import { getAcpCommandOverride, setAcpCommandOverride } from '$lib/stores/acpRegistry';

/** Chat uses the CLI's bundled ACP runtime or a managed copy of the same release. */
export interface AntigravityRuntimeStatus {
  installed: boolean;
  managed: boolean;
  legacy?: boolean;
  version: string;
  path: string | null;
  supported: boolean;
}

/** Point future sessions at the current runtime. Preserve custom launchers. */
export function syncAntigravityLauncher(status: AntigravityRuntimeStatus): void {
  if (!status.installed || !status.path) return;
  const old = getAcpCommandOverride('agy');
  if (old && !/[\\/]antigravity[\\/]\d+\.\d+\.\d+[\\/](?:agy_acp_server\.(?:par|exe)|agy\.exe|antigravity)"?(?: acp)?$/i.test(old)) return;
  const next = status.managed ? '"' + status.path + '"' + (status.legacy ? '' : ' acp') : '';
  if ((old ?? '') !== next) setAcpCommandOverride('agy', next);
}

/** Null when the desktop backend is unavailable (web preview, tests). */
export async function getAntigravityRuntimeStatus(): Promise<AntigravityRuntimeStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AntigravityRuntimeStatus>('antigravity_runtime_status').catch(() => null);
}

/**
 * Download and install the runtime. Throws the backend's message on any failure
 * (unsupported platform, checksum mismatch, network) — the caller shows it
 * verbatim, because "install failed" alone would hide a checksum refusal.
 */
export async function installAntigravityRuntime(): Promise<AntigravityRuntimeStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Installing the Antigravity runtime needs the desktop app.');
  }
  return invoke<AntigravityRuntimeStatus>('antigravity_runtime_install');
}
