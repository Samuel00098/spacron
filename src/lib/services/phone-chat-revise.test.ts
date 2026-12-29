import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StructuredSessionRecord } from './structured-chat/session-store';

const m = vi.hoisted(() => ({
  live: [] as unknown[], saved: [] as unknown[],
  start: vi.fn(async () => 1),
  rewind: vi.fn(async (_pane: number, _to: unknown) => true),
  rewindDetailed: vi.fn(async (_pane: number, _to: unknown): Promise<{ ok: boolean; error?: string; filesRestored?: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } }> => ({ ok: true })),
  load: vi.fn(async (_refs: string[]) => ['data:saved']),
}));
vi.mock('$lib/stores/storeCompat', () => ({ get: () => ({}) }));
vi.mock('./structured-chat/panes', () => ({ structuredChatHistory: {} }));
vi.mock('./structured-chat/registry', () => ({ getStructuredChat: () => ({ items: m.live }) }));
vi.mock('./structured-chat/attachments', () => ({ imageDataUrlsFor: m.load, savedImageRef: (key: string, file: string) => `${key}/${file}` }));
vi.mock('./structured-chat/session-store', () => ({
  findPaneForRecord: () => 1, recordItemsSnapshot: () => m.saved, rewindStructuredSession: m.rewind, rewindStructuredSessionDetailed: m.rewindDetailed,
}));
vi.mock('./structured-chat/standalone-structured', () => ({ ensureStandaloneRecordStarted: m.start }));
vi.mock('./visualControls', () => ({ isSafeVisualsKey: () => true }));

import { phoneCanRevise, revisePhoneChat } from './phone-chat-revise';

const record = { id: 'c1', provider: 'codex', visualsKey: 'k', listChat: true } as unknown as StructuredSessionRecord;

describe('revising a sent message from the phone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.live = [];
    m.saved = [{ id: 'u1', kind: 'user', text: 'Hi', savedImages: ['a.png'] }];
    m.rewind.mockResolvedValue(true);
    m.load.mockResolvedValue(['data:saved']);
  });

  it('goes back to the message, then sends with its saved images', async () => {
    const send = vi.fn(async (_images: string[]) => {});
    await revisePhoneChat(record, 'u1', 'Hello', send);
    expect(m.rewind).toHaveBeenCalledWith(1, { turnId: 'u1' });
    expect(send).toHaveBeenCalledWith(['data:saved']);
    expect(m.rewind.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  });

  it('uses the images still in the open chat', async () => {
    m.live = [{ id: 'u1', kind: 'user', text: 'Hi', images: ['data:live'] }];
    const send = vi.fn(async (_images: string[]) => {});
    await revisePhoneChat(record, 'u1', 'Hello', send);
    expect(send).toHaveBeenCalledWith(['data:live']);
  });

  it('leaves the chat alone when the message or its image is gone', async () => {
    const send = vi.fn(async () => {});
    await expect(revisePhoneChat(record, 'gone', 'Hello', send)).rejects.toThrow('no longer in the chat');
    m.load.mockResolvedValue([]);
    await expect(revisePhoneChat(record, 'u1', 'Hello', send)).rejects.toThrow('Nothing was sent');
    expect(m.rewind).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when the chat cannot go back, and says so when only the send fails', async () => {
    const send = vi.fn(async () => { throw new Error('Agent stopped.'); });
    m.rewind.mockResolvedValue(false);
    await expect(revisePhoneChat(record, 'u1', 'Hello', send)).rejects.toThrow('Nothing was sent');
    expect(send).not.toHaveBeenCalled();
    m.rewind.mockResolvedValue(true);
    await expect(revisePhoneChat(record, 'u1', 'Hello', send)).rejects.toThrow('was not sent. Copy your text');
  });

  it('offers Edit only on a sent message in a normal chat', () => {
    const user = { id: 'u1', kind: 'user' as const, text: 'Hi' };
    expect(phoneCanRevise(record, user, 'Hi')).toBe(true);
    expect(phoneCanRevise(record, { ...user, kind: 'assistant' }, 'Hi')).toBe(false);
    expect(phoneCanRevise({ ...record, view: 'terminal' } as StructuredSessionRecord, user, 'Hi')).toBe(false);
  });

  it('restores checkpoint files when restoreFiles is true and aborts sending if restore fails', async () => {
    const send = vi.fn(async () => {});
    const restored = { restoredFiles: ['src/app.ts'], removedFiles: ['src/tmp.ts'], skippedIgnored: ['.env'] };
    m.rewindDetailed.mockResolvedValueOnce({ ok: true, filesRestored: restored });
    const res = await revisePhoneChat(record, 'u1', 'Updated', send, { restoreFiles: true });
    expect(m.rewindDetailed).toHaveBeenCalledWith(1, { turnId: 'u1', restoreFiles: true });
    expect(send).toHaveBeenCalledWith(['data:saved']);
    expect(res.filesRestored).toEqual(restored);

    send.mockClear();
    m.rewindDetailed.mockResolvedValueOnce({ ok: false, error: 'Checkpoint missing' });
    await expect(revisePhoneChat(record, 'u1', 'Updated', send, { restoreFiles: true })).rejects.toThrow('Checkpoint missing');
    expect(send).not.toHaveBeenCalled();
  });
});
