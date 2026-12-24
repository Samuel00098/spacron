import { get } from '$lib/stores/storeCompat';
import { persisted } from '$lib/stores/chatViewSettings';
import { redactKeys } from '$lib/services/pasted-keys';

/** A message the user keeps to send again, picked from a chat's `/` menu. */
export interface SavedPrompt {
  id: string;
  /** What is typed after `/`: lowercase words joined by dashes, unique. */
  name: string;
  text: string;
}

const MAX_PROMPTS = 200;
const MAX_TEXT = 20_000;

export function promptSlug(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

function uniqueName(wanted: string, others: readonly SavedPrompt[]): string {
  const base = promptSlug(wanted) || 'prompt';
  let name = base;
  for (let n = 2; others.some((prompt) => prompt.name === name); n += 1) name = `${base}-${n}`;
  return name;
}

export function normalizeSavedPrompts(raw: unknown): SavedPrompt[] {
  if (!Array.isArray(raw)) return [];
  const result: SavedPrompt[] = [];
  for (const entry of raw.slice(0, MAX_PROMPTS)) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, name, text } = entry as Partial<SavedPrompt>;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof text !== 'string' || !text.trim()) continue;
    if (result.some((prompt) => prompt.id === id)) continue;
    result.push({ id, name: uniqueName(name, result), text: text.slice(0, MAX_TEXT) });
  }
  return result;
}

export const savedPrompts = persisted<SavedPrompt[]>('spacron-saved-prompts', [], normalizeSavedPrompts);

const cleanText = (text: string) => redactKeys(text).trim().slice(0, MAX_TEXT);

/** Save `text`, named after its first words unless `name` is given. The same text is kept once. */
export function savePrompt(text: string, name = ''): SavedPrompt {
  const list = get(savedPrompts);
  const clean = cleanText(text);
  if (!clean) throw new Error('A saved prompt needs some text.');
  const known = list.find((prompt) => prompt.text === clean);
  if (known) return known;
  if (list.length >= MAX_PROMPTS) throw new Error(`You can keep up to ${MAX_PROMPTS} saved prompts. Delete one first.`);
  const words = clean.split(/\s+/).slice(0, 4).join(' ');
  const prompt = { id: crypto.randomUUID(), name: uniqueName(name || words, list), text: clean };
  savedPrompts.set([...list, prompt]);
  return prompt;
}

export function updatePrompt(id: string, name: string, text: string): void {
  const clean = cleanText(text);
  if (!clean) throw new Error('A saved prompt needs some text.');
  savedPrompts.update((list) => list.map((prompt) => prompt.id === id
    ? { id, name: uniqueName(name || prompt.name, list.filter((other) => other.id !== id)), text: clean }
    : prompt));
}

export function deletePrompt(id: string): void {
  savedPrompts.update((list) => list.filter((prompt) => prompt.id !== id));
}
