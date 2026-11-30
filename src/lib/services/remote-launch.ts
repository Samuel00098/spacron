/**
 * The remote-control option for an agent started in a terminal. Which CLIs have
 * one is read from their own `--help` (`agent_probe_local_acp`), so an agent
 * that gains it is picked up without a change here.
 */
import { get } from '$lib/stores/storeCompat';
import { detectedCliPermissions } from '$lib/stores/acpRegistry';
import { remoteControlWanted } from '$lib/services/structured-chat/claude-remote';

export function remoteLaunchFlag(preset: string, executable: string): string {
  try {
    const found = get(detectedCliPermissions);
    const key = [preset.trim().toLowerCase(), executable].find((name) => found[name]?.remoteFlag);
    const flag = key ? found[key]!.remoteFlag! : '';
    // Only the exact shapes the probe produces ever reach a command line.
    return key && /^--remote-control(=Spacron)?$/.test(flag) && remoteControlWanted(key) ? ` ${flag}` : '';
  } catch {
    return '';
  }
}
