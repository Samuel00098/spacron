import { writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

const KEY = 'spacron_first_project_guide';
type GuideStage = 'welcome' | 'active' | 'done';

const saved = loadJson<GuideStage>(KEY, 'welcome');
export const firstRunGuide = writable<GuideStage>(saved === 'active' || saved === 'done' ? saved : 'welcome');

// Pane IDs are live handles. After a restart the user can pick an agent again.
export const firstRunAgentPane = writable<number | null>(null);

firstRunGuide.subscribe((stage) => {
  if (stage === 'welcome') return;
  try {
    localStorage.setItem(KEY, JSON.stringify(stage));
  } catch { /* The guide still works for this launch. */ }
});

export function finishFirstRunGuide(): void {
  firstRunGuide.set('done');
  firstRunAgentPane.set(null);
}
