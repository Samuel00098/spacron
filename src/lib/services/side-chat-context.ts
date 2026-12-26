import { get } from '$lib/stores/storeCompat';
import { chatFollowUpSuggestions } from '$lib/stores/settings';
import { FOLLOW_UP_INSTRUCTION, stripFollowUp } from './follow-up-suggestions';
import { tokenSaver } from '$lib/stores/tokenSaver';
import { visibleAgentPrompt } from './orchestrator/agent-charter';
/**
 * The earlier conversation, for an agent that did not take part in it. A side
 * chat or fork shows the copied messages on screen, but unless the provider
 * forked its own session the new agent has never seen them, so they have to
 * travel with the first prompt.
 */

const OPEN = '<spacron-side-chat-context>';
const CLOSE = '</spacron-side-chat-context>';
const BLOCK = new RegExp(`^(?:${OPEN}[\\s\\S]*?${CLOSE}\\s*)+`);
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4_000;
const MAX_TOTAL_CHARS = 24_000;

interface ContextEntry {
  role?: string;
  kind?: string;
  text?: string | null;
  pending?: boolean;
}

/** The newest user and assistant messages, oldest first, within the size limits. */
export function conversationLines(entries: readonly ContextEntry[]): string[] {
  const lines: string[] = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0 && lines.length < MAX_MESSAGES; i -= 1) {
    const entry = entries[i];
    const who = entry.kind ?? entry.role;
    if (entry.pending || (who !== 'user' && who !== 'assistant')) continue;
    const text = (entry.text ?? '').split(OPEN).join('').split(CLOSE).join('').trim().slice(-MAX_MESSAGE_CHARS);
    if (!text) continue;
    if (lines.length && total + text.length > MAX_TOTAL_CHARS) break;
    total += text.length;
    lines.unshift(`${who === 'user' ? 'User' : 'Assistant'}:\n${text}`);
  }
  return lines;
}

/** Wrap reference text in the context tags, which are stripped when an agent echoes them. */
export function wrapContextBlock(body: string): string {
  return `${OPEN}\n${body.split(OPEN).join('').split(CLOSE).join('')}\n${CLOSE}`;
}

export interface SideParentSummary {
  /** Title of the parent chat when branched. */
  title: string;
  /** Number of user + assistant messages in the parent chat at branch time. */
  messageCount: number;
  /** Concise summary of the parent chat's goal or opening topic. */
  topic: string;
  /** Short snippet of the most recent exchange in the parent chat, when distinct from topic. */
  latest?: string;
  /** Recent files touched in the parent chat (short display paths, up to 4). */
  filesTouched?: string[];
  /** Number of leading journal items inherited from the parent chat (hidden in side-chat UI). */
  inheritedItemCount: number;
  /** Last inherited journal item id so filtering stays exact across reloads. */
  inheritedLastId?: string | null;
}

function compactSummaryText(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;
  const cut = cleaned.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function shortFileLabel(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/');
}

/**
 * Summarize the parent conversation for a compact banner at the top of a side
 * chat, so the side chat can hide the copied parent transcript and show only
 * the side question(s) and replies while keeping full context on the wire.
 */
export function buildSideParentSummary(input: {
  title?: string | null;
  goal?: string | null;
  items: readonly (ContextEntry & { id?: string })[];
  filesTouched?: readonly string[];
}): SideParentSummary | null {
  const spoken: Array<{ who: 'user' | 'assistant'; text: string }> = [];
  for (const entry of input.items) {
    const who = entry.kind ?? entry.role;
    if (entry.pending || (who !== 'user' && who !== 'assistant')) continue;
    const raw = entry.text ?? '';
    const text = (who === 'user' ? typedPrompt(raw) : stripSideChatContext(raw)).trim();
    if (!text) continue;
    spoken.push({ who, text });
  }
  const goalText = input.goal ? compactSummaryText(input.goal, 180) : '';
  if (!input.items.length && !goalText) return null;

  const firstUser = spoken.find((entry) => entry.who === 'user');
  const title = (input.title ?? '').trim() || 'Main chat';
  const topic = goalText
    || (firstUser ? compactSummaryText(firstUser.text, 180) : '')
    || (spoken[0] ? compactSummaryText(spoken[0].text, 180) : '')
    || title;

  const lastAssistant = [...spoken].reverse().find((entry) => entry.who === 'assistant');
  const lastUser = [...spoken].reverse().find((entry) => entry.who === 'user');
  const latestCandidate = lastAssistant
    ? compactSummaryText(lastAssistant.text, 200)
    : lastUser && lastUser !== firstUser
      ? compactSummaryText(lastUser.text, 200)
      : '';
  const latest = latestCandidate && latestCandidate !== topic && !topic.startsWith(latestCandidate.slice(0, 60))
    ? latestCandidate
    : undefined;

  const files = [...new Set((input.filesTouched ?? []).map(shortFileLabel).filter(Boolean))].slice(0, 4);
  const lastItem = input.items[input.items.length - 1];
  return {
    title,
    messageCount: spoken.length,
    topic,
    ...(latest ? { latest } : {}),
    ...(files.length ? { filesTouched: files } : {}),
    inheritedItemCount: input.items.length,
    inheritedLastId: lastItem?.id ?? null,
  };
}

/** Return only the side chat's own items, omitting the copied parent transcript. */
export function sliceSideOwnItems<T extends { id: string }>(
  items: readonly T[],
  summary: SideParentSummary | null | undefined,
): T[] {
  if (!summary || summary.inheritedItemCount <= 0) return items.slice();
  if (summary.inheritedLastId) {
    const index = items.findIndex((item) => item.id === summary.inheritedLastId);
    if (index >= 0) return items.slice(index + 1);
  }
  return items.slice(summary.inheritedItemCount);
}

/** The newest user and assistant messages as one block, or null when there are none. */
export function buildSideChatContext(entries: readonly ContextEntry[]): string | null {
  const lines = conversationLines(entries);
  if (!lines.length) return null;
  return wrapContextBlock(`This chat continues from the earlier conversation below. It is here for reference.\n\n${lines.join('\n\n')}`);
}

/**
 * Chat mode: the context block for a side chat, told apart by the parent turns
 * copied into it. Null for any other thread.
 */
export function sideChatContextFor(messages: readonly (ContextEntry & { id: string })[]): string | null {
  return messages.some((message) => message.id.includes('-sidecopy-')) ? buildSideChatContext(messages) : null;
}

export function withContext(block: string | null, prompt: string): string {
  return block ? `${block}\n\n${prompt}` : prompt;
}

/** For agents that echo the prompt back: show only what the user typed. */
export function stripSideChatContext(text: string): string {
  return stripFollowUp(text.replace(BLOCK, ''));
}

/**
 * What the user typed, from a prompt as the agent received it. A handed-over
 * chat puts the context block before the brief, so strip it on both sides.
 */
export function typedPrompt(raw: string): string {
  return stripSideChatContext(visibleAgentPrompt(stripSideChatContext(raw)));
}

// Structured panes: the block waits here until the adapter has delivered it.
const pending = new Map<number, { block: string; onSent: () => void }>();

export function setPaneContext(paneId: number, block: string, onSent: () => void): void {
  pending.set(paneId, { block, onSent });
}

/** The block still waiting for this pane's first message, if any. */
export function waitingPaneContext(paneId: number): string | null {
  return pending.get(paneId)?.block ?? null;
}

/** The server delivered the block with a phone's message. */
export function paneContextDelivered(paneId: number): void {
  const waiting = pending.get(paneId);
  if (!waiting) return;
  pending.delete(paneId);
  waiting.onSent();
}

export function clearPaneContext(paneId: number): void {
  pending.delete(paneId);
}

/**
 * Side chats are for questions. One opened with a question is locked while it
 * answers: adapters refuse every action that is not a read. The next message
 * the user types in it lifts the lock, so they can still ask for work there.
 * Subagent chats shown in the sidebar are never registered here.
 */
interface SideMode { locked: boolean; asked: boolean; told: boolean }
const sideModes = new Map<number, SideMode>();

const QUESTION_RULES = wrapContextBlock('This is a side chat opened to ask one question. Only answer that question, using the conversation so far; you may read files or search if you need to. Do not carry out any task: change nothing, run no commands, start no agents, and do not continue any earlier work.');
const SIDE_RULES = wrapContextBlock('This is a side chat, mainly for questions and information. Answer what the user asks. Do not continue earlier work or start any task by yourself; act only when a message from the user here clearly tells you to do something. If an earlier message limited you to answering one question, that limit has ended.');

export function beginSideChat(paneId: number, question: boolean): void {
  sideModes.set(paneId, { locked: question, asked: false, told: false });
}

export function endSideChat(paneId: number): void {
  sideModes.delete(paneId);
}

/** This pane may only answer: adapters must refuse anything but reads. */
export function sideQuestionLocked(paneId: number): boolean {
  return sideModes.get(paneId)?.locked === true;
}

/** A message is going to this pane. True when it is the locked question itself. */
export function noteSideMessage(paneId: number): boolean {
  const mode = sideModes.get(paneId);
  if (!mode?.locked) return false;
  if (!mode.asked) {
    mode.asked = true;
    return true;
  }
  sideModes.set(paneId, { locked: false, asked: true, told: false });
  return false;
}

/**
 * What an adapter should put on the wire. Call `sent` once the agent has
 * accepted it; until then the next prompt carries the block again. A slash
 * command is left alone, since a prefix would stop the CLI reading it.
 */
export function paneWireText(paneId: number, text: string): { text: string; sent: () => void } {
  const waiting = pending.get(paneId);
  if (!text.startsWith('/') && get(chatFollowUpSuggestions) && !get(tokenSaver)) text += FOLLOW_UP_INSTRUCTION;
  if (text.startsWith('/')) return { text, sent: () => {} };
  const side = sideModes.get(paneId);
  const rules = side && !side.told ? (side.locked ? QUESTION_RULES : SIDE_RULES) : null;
  if (!waiting && !rules) return { text, sent: () => {} };
  const block = [rules, waiting?.block].filter(Boolean).join('\n\n');
  return {
    text: text.trim() ? withContext(block, text) : block,
    sent: () => {
      if (side && rules) side.told = true;
      if (!waiting) return;
      if (pending.get(paneId) !== waiting) return;
      pending.delete(paneId);
      waiting.onSent();
    },
  };
}
