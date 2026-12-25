/**
 * The remote-control option for an agent started in a terminal. Which CLIs have
 * one is read from their own `--help` (`agent_probe_local_acp`), so an agent
 * that gains it is picked up without a change here.
 */
import { get } from '$lib/stores/storeCompat';
import { detectedCliPermissions } from '$lib/stores/acpRegistry';
import { remoteControlWanted } from '$lib/services/structured-chat/claude-remote';

/**
 * CLIs known to have the option, for when the scan has no answer: one slow or
 * failed `--help` would otherwise hide remote control until the next day's scan.
 */
const KNOWN_FLAGS: Record<string, string> = { agy: '--remote-control' };

/** The CLI's remote-control option, or null. A scan result always wins. */
export function detectedRemoteFlag(command: string): string | null {
  const report = get(detectedCliPermissions)[command];
  return (report ? report.remoteFlag : KNOWN_FLAGS[command]) || null;
}

export function remoteLaunchFlag(preset: string, executable: string): string {
  try {
    const key = [preset.trim().toLowerCase(), executable].find(detectedRemoteFlag);
    const flag = key ? detectedRemoteFlag(key)! : '';
    // Only the exact shapes the probe produces ever reach a command line.
    return key && /^--remote-control(=Spacron)?$/.test(flag) && remoteControlWanted(key) ? ` ${flag}` : '';
  } catch {
    return '';
  }
}
