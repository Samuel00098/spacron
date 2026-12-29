/** Editing a sent message from the phone: the desktop's "Send revision", with results the phone can show. */
import { get } from '$lib/stores/storeCompat';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { imageDataUrlsFor, savedImageRef } from './structured-chat/attachments';
import { structuredChatHistory } from './structured-chat/panes';
import { getStructuredChat } from './structured-chat/registry';
import { findPaneForRecord, recordItemsSnapshot, rewindStructuredSession, rewindStructuredSessionDetailed, type StructuredSessionRecord } from './structured-chat/session-store';
import type { TurnCheckpointRestoreResult } from './structured-chat/turn-checkpoints';
import { ensureStandaloneRecordStarted } from './structured-chat/standalone-structured';
import { isSafeVisualsKey } from './visualControls';

export const PHONE_MESSAGE_LIMIT = 16_000;

/** Whether the phone may offer Edit on this message. A command is not a prompt, and has nothing to go back to. */
export function phoneCanRevise(record: StructuredSessionRecord, item: TerminalChatItem, text: string): boolean {
  return item.kind === 'user' && record.view !== 'terminal' && !record.arenaMetrics && !record.side
    && (record.standalone === true || record.listChat === true)
    && Boolean(text) && text.length <= PHONE_MESSAGE_LIMIT;
}

/** The images sent with a message: as shown now, or as saved with the chat. Throws rather than drop one. */
async function sentImages(record: StructuredSessionRecord, messageId: string, text: string): Promise<string[]> {
  const pane = findPaneForRecord(record.id);
  const shown = pane === null ? [] : [
    ...(getStructuredChat(record.provider, pane)?.items ?? []), ...(get(structuredChatHistory)[pane] ?? []),
  ];
  const images = shown.find((item) => item.id === messageId && item.images?.length)?.images;
  if (images) return images;
  const item = recordItemsSnapshot(record.id).find((entry) => entry.id === messageId)
    ?? shown.find((entry) => entry.id === messageId);
  if (!item || item.kind !== 'user') throw new Error('This message is no longer in the chat.');
  const saved = item.savedImages ?? [];
  if (saved.length && isSafeVisualsKey(record.visualsKey)) {
    const urls = await imageDataUrlsFor(saved.map((file) => savedImageRef(record.visualsKey!, file)));
    if (urls.length === saved.length) return urls;
    throw new Error('The image on this message could not be loaded. Nothing was sent.');
  }
  if (/\[\d+ image attachments?\]\s*$/.test(text)) {
    throw new Error('The image on this message is no longer saved. Delete the "[image attachment]" line to send the text alone.');
  }
  return [];
}

/**
 * Replace a sent message: it and everything after it leave the conversation, then
 * the new text goes out with the same images.
 */
export async function revisePhoneChat(
  record: StructuredSessionRecord,
  messageId: string,
  text: string,
  send: (images: string[]) => Promise<void>,
  options?: { restoreFiles?: boolean },
): Promise<{ filesRestored?: TurnCheckpointRestoreResult }> {
  const images = await sentImages(record, messageId, text);
  const pane = await ensureStandaloneRecordStarted(record.id);
  let filesRestored: TurnCheckpointRestoreResult | undefined;
  if (options?.restoreFiles) {
    const res = await rewindStructuredSessionDetailed(pane, { turnId: messageId, restoreFiles: true });
    if (!res.ok) {
      throw new Error(res.error || 'Could not restore files for this message. Nothing was sent.');
    }
    filesRestored = res.filesRestored;
  } else if (!await rewindStructuredSession(pane, { turnId: messageId })) {
    throw new Error('Could not go back to this message. Nothing was sent.');
  }
  try {
    await send(images);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`The old message was removed, but the new one was not sent. Copy your text and send it as a new message. ${detail}`);
  }
  return filesRestored ? { filesRestored } : {};
}
