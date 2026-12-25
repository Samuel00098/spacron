import { get } from '$lib/stores/storeCompat';
import { dictationVocabulary } from '$lib/stores/settings';
import { getComputerAgentName } from './computer-agent-name';
import { getActiveEditorVocabulary } from './editor-symbols';

/** Words a live call is likely to hear: the user's own list first, then the app's names and the open file's. */
export function liveVoiceVocabulary(): string[] {
  const own = get(dictationVocabulary).split(/[,\n]+/).map((entry) => entry.split('->').pop() ?? '');
  const terms = [...own, getComputerAgentName(), 'Spacron', 'Claude', 'Codex', 'Antigravity', 'OpenCode', 'Bots', ...getActiveEditorVocabulary()];
  // The limits xAI sets; the other providers take more.
  return [...new Set(terms.map((term) => term.trim()))].filter((term) => term && term.length <= 50).slice(0, 100);
}
