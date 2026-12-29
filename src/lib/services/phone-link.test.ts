import { describe, expect, it } from 'vitest';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { get } from '$lib/stores/storeCompat';
import { usageState } from '$lib/stores/usage';
import { approvalQuestionsFor, cleanUserText, extractChatChanges, arenaHistoryWindow, mergeLiveItems, snapshotUsage } from './phone-link';

const msg = (id: string, kind: TerminalChatItem['kind'], text: string): TerminalChatItem => ({ id, kind, text });

describe('arenaHistoryWindow', () => {
  it('bounds a large live session even when the journal has compacted it', () => {
    const live = Array.from({ length: 5000 }, (_, i) => msg(String(i), 'assistant', 'reply'));
    const page = arenaHistoryWindow(live.slice(-20), live, 40);
    expect(page.limited).toBe(true);
    expect(page.items).toEqual(live.slice(-40));
    expect(arenaHistoryWindow(live.slice(-20), live, 100).items).toEqual(live.slice(-100));
  });

  it('keeps the newest version across a journal overlap', () => {
    const older = msg('1', 'user', 'question');
    const latest = msg('2', 'assistant', 'complete');
    expect(arenaHistoryWindow([older, msg('2', 'assistant', 'partial')], [latest], 40))
      .toEqual({ limited: false, items: [older, latest] });
  });
});

describe('mergeLiveItems', () => {
  it('keeps chronological order when journal history compacted older items still in liveState', () => {
    const live = [
      msg('u1', 'user', 'first question'),
      msg('a1', 'assistant', 'first reply'),
      msg('u2', 'user', 'second question'),
      msg('a2', 'assistant', 'second reply'),
      msg('u3', 'user', 'latest question'),
      msg('a3', 'assistant', 'streaming reply'),
    ];
    // Simulate MAX_ITEMS journal compaction dropping u1 and a1.
    const compactedHistory = live.slice(2, 5);
    const merged = mergeLiveItems(compactedHistory, live);
    expect(merged.map((item) => item.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3']);
  });

  it('preserves earlier history before a provider restart/reconnect', () => {
    const history = [
      msg('old-u1', 'user', 'earlier question'),
      msg('old-a1', 'assistant', 'earlier reply'),
      msg('new-u1', 'user', 'after reconnect'),
    ];
    const live = [
      msg('new-u1', 'user', 'after reconnect'),
      msg('new-a1', 'assistant', 'live reply'),
    ];
    const merged = mergeLiveItems(history, live);
    expect(merged.map((item) => item.id)).toEqual(['old-u1', 'old-a1', 'new-u1', 'new-a1']);
  });

  it('appends disjoint new live items not yet flushed to the journal', () => {
    const history = [msg('u1', 'user', 'hello'), msg('a1', 'assistant', 'hi')];
    const live = [msg('u2', 'user', 'next')];
    const merged = mergeLiveItems(history, live);
    expect(merged.map((item) => item.id)).toEqual(['u1', 'a1', 'u2']);
  });
});

describe('cleanUserText', () => {
  it('unwraps the project brief even when follow-up instructions and side-chat context are attached', () => {
    const raw = [
      '<spacron-side-chat-context>',
      'Earlier summary',
      '</spacron-side-chat-context>',
      '',
      'Before taking any action, read and follow ".spacron/project-brief/SKILL.md". Resolve a relative path from your working directory.',
      'YOUR TASK (follow the project brief before acting):',
      '<<<SPACRON_TASK',
      'why is the composer floating high?',
      'SPACRON_TASK>>>',
      '',
      '<spacron-follow-up-instruction>Suggest one follow-up.</spacron-follow-up-instruction>',
    ].join('\n');
    expect(cleanUserText(raw)).toBe('why is the composer floating high?');
  });
});

describe('approvalQuestionsFor', () => {
  it('returns native questions untouched when present', () => {
    const questions = [{ header: 'Workspace', text: 'Which branch?', options: [{ id: 'a', label: 'main', description: null }], multiple: false, allowOther: true }];
    expect(approvalQuestionsFor({ requestId: 'r1', kind: 'other', title: 'Question', detail: null, questions })).toBe(questions);
  });

  it('maps command approval requests without native questions into interactive options', () => {
    const result = approvalQuestionsFor({ requestId: 'r2', kind: 'command', title: 'Run this command?', detail: 'npm test' });
    expect(result).toHaveLength(1);
    expect(result[0].header).toBe('Command approval');
    expect(result[0].text).toContain('npm test');
    expect(result[0].options.map((o) => o.id)).toEqual(['accept', 'acceptForSession', 'decline']);
  });

  it('uses provider-supplied options when present', () => {
    const result = approvalQuestionsFor({
      requestId: 'r3',
      kind: 'other',
      title: 'Allow tool?',
      detail: null,
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Reject', kind: 'reject_once' },
      ],
    });
    expect(result[0].options.map((o) => o.id)).toEqual(['allow_once', 'reject_once']);
  });
});

describe('extractChatChanges', () => {
  it('extracts relative paths, line counts, and diffs from patch and JSON edit tool calls', () => {
    const items: TerminalChatItem[] = [
      {
        id: 't1',
        kind: 'tool',
        text: '',
        toolName: 'apply_patch',
        toolStatus: 'done',
        toolInput: [
          '*** Begin Patch',
          '*** Update File: C:/Projects/App/src/index.ts',
          '@@',
          ' const a = 1;',
          '-const b = 2;',
          '+const b = 3;',
          '+const c = 4;',
          '*** End Patch',
        ].join('\n'),
      },
      {
        id: 't2',
        kind: 'tool',
        text: '',
        toolName: 'write_file',
        toolStatus: 'done',
        toolData: { Path: 'C:/Projects/App/src/new.ts', Content: 'export const x = 1;\nexport const y = 2;' },
      },
      {
        id: 't3',
        kind: 'tool',
        text: '',
        toolName: 'edit_file',
        toolStatus: 'running',
        toolData: { Path: 'C:/Projects/App/src/ignored.ts', Target: 'a', Replacement: 'b' },
      },
    ];
    const files = extractChatChanges(items, 'C:/Projects/App');
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: 'src/index.ts', kind: 'edit', added: 2, removed: 1 });
    expect(files[0].diff?.some((line) => line === '+const b = 3;')).toBe(true);
    expect(files[1]).toMatchObject({ path: 'src/new.ts', kind: 'write', added: 2, removed: 0 });
  });
});

describe('snapshotUsage', () => {
  it('includes account and note fields on each provider for mobile UsageCards', () => {
    const prev = get(usageState);
    usageState.set({
      providers: [
        {
          provider: 'codex',
          command: 'codex',
          name: 'Codex',
          status: 'ok',
          plan: 'Pro',
          account: 'dev@example.com',
          windows: [],
          resetCreditsAvailable: null,
          resetCredits: [],
          error: null,
          note: 'Signed in via OS keyring',
          fetchedAt: 123,
        },
      ],
      detected: [],
      loading: false,
      lastFetchedAt: 123,
    });
    try {
      const snap = snapshotUsage();
      expect(snap.providers[0]).toMatchObject({
        provider: 'codex',
        plan: 'Pro',
        account: 'dev@example.com',
        note: 'Signed in via OS keyring',
      });
    } finally {
      if (prev) usageState.set(prev);
    }
  });
});
