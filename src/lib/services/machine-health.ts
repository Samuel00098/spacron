import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import { get } from '$lib/stores/storeCompat';
import { activeProject } from '$lib/stores/workspace';

export interface MachineHealth {
  memory_total: number;
  memory_available: number;
  disk: { name: string; total: number; available: number } | null;
}

const GB = 1024 ** 3;
const POLL_MS = 60_000;
/** Memory jumps around, so it has to stay low for two readings in a row. */
const MEMORY_READINGS = 2;
const DISK_LOW = 5 * GB;

const size = (bytes: number) => (bytes < GB ? `${Math.round(bytes / 1024 ** 2)} MB` : `${(bytes / GB).toFixed(1)} GB`);

/** A tenth of the machine's memory, but never more than 2 GB: that is plenty on a big one. */
const memoryFloor = (total: number) => Math.min(total * 0.1, 2 * GB);

/**
 * Turns readings into warnings: one when a resource runs low, then silence
 * until it has clearly recovered.
 */
export function createHealthWatch(warn: (message: string, hint: string) => void) {
  let lowReadings = 0;
  let memoryWarned = false;
  const disksWarned = new Set<string>();

  return (health: MachineHealth) => {
    const floor = memoryFloor(health.memory_total);
    if (health.memory_total > 0 && health.memory_available < floor) {
      lowReadings += 1;
      if (lowReadings >= MEMORY_READINGS && !memoryWarned) {
        memoryWarned = true;
        warn(
          `This computer is low on memory: ${size(health.memory_available)} of ${size(health.memory_total)} free.`,
          'Close agents, terminals or apps you are not using, or agents may slow down or stop.',
        );
      }
    } else {
      lowReadings = 0;
      if (health.memory_available > floor * 1.5) memoryWarned = false;
    }

    const disk = health.disk;
    if (!disk) return;
    // On a small disk 5 GB can be normal, so it must be nearly full too.
    if (disk.available < Math.min(DISK_LOW, disk.total * 0.1)) {
      if (disksWarned.has(disk.name)) return;
      disksWarned.add(disk.name);
      warn(
        `Disk ${disk.name} is almost full: ${size(disk.available)} free.`,
        'Free up some space, or agents may fail to save files or finish builds.',
      );
    } else if (disk.available > DISK_LOW * 1.5) {
      disksWarned.delete(disk.name);
    }
  };
}

/** Watch this computer's memory and the open project's disk. */
export function startMachineHealthWatch(): () => void {
  const check = createHealthWatch((message, hint) => showToast(message, 'warning', 15_000, false, undefined, { hint }));
  const read = () => {
    void invoke<MachineHealth>('machine_health', { path: get(activeProject)?.root_path ?? null }).then(check).catch(() => {});
  };
  // Not at once: starting the app is itself a busy moment.
  const timer = setInterval(read, POLL_MS);
  return () => clearInterval(timer);
}
