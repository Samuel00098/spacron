import { get, writable } from './storeCompat';
import { useWorkspaceStore } from './zustand/workspace';

export const sharedPartition = 'persist:spacron-browser';
const key = 'spacron.browser.profiles.v1';
type Profile = { name: string; partition: string };
type Profiles = { items: Profile[]; defaults: Record<string, string> };

// Bot and chat partitions are routing identifiers, not Chromium storage profiles.
export function isProfilePartition(value: unknown): value is string {
  return typeof value === 'string' && /^persist:spacron-profile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

export function storagePartition(value?: string) {
  return isProfilePartition(value) ? value : sharedPartition;
}

function readProfiles(): Profiles {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      items: (data.items ?? []).filter((p: Profile) => isProfilePartition(p?.partition) && typeof p.name === 'string'),
      defaults: data.defaults ?? {},
    };
  } catch {
    return { items: [], defaults: {} };
  }
}

export const browserProfiles = writable<Profiles>(readProfiles());

function save(data: Profiles) {
  localStorage.setItem(key, JSON.stringify(data));
  browserProfiles.set(data);
}

export function createBrowserProfile(input: string) {
  const name = input.trim();
  const data = get(browserProfiles);
  if (!name || name.length > 40) throw new Error('Use 1 to 40 characters.');
  if (['Default', ...data.items.map(p => p.name)].some(n => n.toLowerCase() === name.toLowerCase())) {
    throw new Error('That profile name is already in use.');
  }
  const partition = 'persist:spacron-profile-' + crypto.randomUUID();
  save({ ...data, items: [...data.items, { name, partition }] });
  return partition;
}

export function setProjectProfile(root: string, partition: string) {
  const data = get(browserProfiles);
  if (partition !== sharedPartition && !data.items.some(p => p.partition === partition)) {
    throw new Error('Unknown browser profile.');
  }
  save({ ...data, defaults: { ...data.defaults, [root]: partition } });
}

export function newTabPartition() {
  const { activeProjectId, projects } = useWorkspaceStore.getState();
  const root = activeProjectId && projects.get(activeProjectId)?.root_path;
  const selected = root && get(browserProfiles).defaults[root];
  return isProfilePartition(selected) ? selected : undefined;
}
