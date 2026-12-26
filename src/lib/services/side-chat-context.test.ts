import { describe, expect, it, vi } from 'vitest';
import { buildProjectBriefMessage } from './orchestrator/agent-charter';
import {
  beginSideChat,
  buildSideChatContext,
  buildSideParentSummary,
  clearPaneContext,
  endSideChat,
  noteSideMessage,
  paneWireText,
  setPaneContext,
  paneContextDelivered,
  sideChatContextFor,
  sideQuestionLocked,
  sliceSideOwnItems,
  stripSideChatContext,
  typedPrompt,
  waitingPaneContext,
  withContext,
} from './side-chat-context';

describe('side chat context', () => {
  it('requests a suggestion from the agent only when enabled and preserves slash commands', async () => {
    const { chatFollowUpSuggestions } = await import('$lib/stores/settings');
    chatFollowUpSuggestions.set(true);
    try {
      expect(paneWireText(901, 'Check this').text).toContain('<spacron-follow-up-instruction>');
      expect(paneWireText(901, '/compact').text).toBe('/compact');
    } finally {
      chatFollowUpSuggestions.set(false);
    }
    expect(paneWireText(901, 'Check this').text).toBe('Check this');
  });
  it('carries user and assistant messages only', () => {
    const block = buildSideChatContext([
      { kind: 'user', text: 'the codeword is PELICAN' },
      { kind: 'tool', text: 'ls output' },
      { kind: 'assistant', text: 'noted' },
      { kind: 'assistant', text: 'half written', pending: true },
    ])!;
    expect(block).toContain('User:\nthe codeword is PELICAN');
    expect(block).toContain('Assistant:\nnoted');
    expect(block).not.toContain('ls output');
    expect(block).not.toContain('half written');
    expect(buildSideChatContext([{ role: 'system', text: 'intro' }])).toBeNull();
  });

  it('applies in Chat mode only to threads holding copied parent turns', () => {
    const message = { role: 'user', text: 'earlier' };
    expect(sideChatContextFor([{ ...message, id: 'm1' }])).toBeNull();
    expect(sideChatContextFor([{ ...message, id: 'm1-sidecopy-abc' }])).toContain('earlier');
  });

  it('is not sent again once the server delivered it with a phone message', () => {
    const sent = vi.fn();
    setPaneContext(902, '<block>', sent);
    expect(waitingPaneContext(902)).toBe('<block>');
    paneContextDelivered(902);
    paneContextDelivered(902);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(paneWireText(902, 'Go on').text).toBe('Go on');
  });

  it('locks a side chat to its first question until the user types again', () => {
    beginSideChat(903, true);
    setPaneContext(903, buildSideChatContext([{ kind: 'user', text: 'earlier' }])!, () => {});
    expect(noteSideMessage(903)).toBe(true);
    const first = paneWireText(903, 'why?');
    expect(first.text).toContain('Only answer that question');
    expect(typedPrompt(first.text)).toBe('why?');
    first.sent();
    expect(sideQuestionLocked(903)).toBe(true);

    expect(noteSideMessage(903)).toBe(false);
    expect(sideQuestionLocked(903)).toBe(false);
    const second = paneWireText(903, 'now fix it');
    expect(second.text).toContain('that limit has ended');
    second.sent();
    expect(paneWireText(903, 'thanks').text).toBe('thanks');
    endSideChat(903);
  });

  it('leaves subagent and other chats alone', () => {
    expect(noteSideMessage(904)).toBe(false);
    expect(sideQuestionLocked(904)).toBe(false);
    expect(paneWireText(904, 'do it').text).toBe('do it');
  });

  it('strips the block from an echoed prompt', () => {
    const block = buildSideChatContext([{ kind: 'user', text: 'earlier' }]);
    expect(stripSideChatContext(withContext(block, 'new question'))).toBe('new question');
    expect(stripSideChatContext('plain')).toBe('plain');
  });

  it('shows only the typed text when the context block comes before or inside the brief', () => {
    const block = buildSideChatContext([{ kind: 'user', text: 'earlier' }]);
    expect(typedPrompt(withContext(block, buildProjectBriefMessage('finish up')))).toBe('finish up');
    expect(typedPrompt(buildProjectBriefMessage(withContext(block, 'finish up')))).toBe('finish up');
    expect(typedPrompt('plain')).toBe('plain');
  });

  it('keeps the block for a pane until a prompt is delivered', () => {
    const onSent = vi.fn();
    setPaneContext(1, 'BLOCK', onSent);
    expect(paneWireText(1, '/compact').text).toBe('/compact');
    expect(paneWireText(1, 'first try').text).toBe('BLOCK\n\nfirst try');
    const retry = paneWireText(1, 'second try');
    expect(retry.text).toBe('BLOCK\n\nsecond try');
    retry.sent();
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(paneWireText(1, 'third').text).toBe('third');

    setPaneContext(2, 'BLOCK', onSent);
    clearPaneContext(2);
    expect(paneWireText(2, 'hello').text).toBe('hello');
  });

  it('builds a compact parent chat summary and slices inherited items out of side chat display', () => {
    const parentItems = [
      { id: 'u1', kind: 'user', text: 'Investigate why the Antigravity composer lags while typing.' },
      { id: 't1', kind: 'tool', text: 'read TerminalChatView.tsx' },
      { id: 'a1', kind: 'assistant', text: 'Found unbatched streaming chunks and unmemoized thread rows.' },
      { id: 'u2', kind: 'user', text: 'Can you also clean up the side chat view?' },
      { id: 'a2', kind: 'assistant', text: 'Yes, I will summarize the main chat at the top and hide old turns.' },
    ];
    const summary = buildSideParentSummary({
      title: 'Composer lag investigation',
      items: parentItems,
      filesTouched: ['C:/repo/src/lib/components/terminal/TerminalChatView.tsx', 'C:/repo/src/lib/services/structured-chat/state.ts'],
    })!;

    expect(summary).toMatchObject({
      title: 'Composer lag investigation',
      messageCount: 4,
      topic: 'Investigate why the Antigravity composer lags while typing.',
      latest: 'Yes, I will summarize the main chat at the top and hide old turns.',
      filesTouched: ['terminal/TerminalChatView.tsx', 'structured-chat/state.ts'],
      inheritedItemCount: 5,
      inheritedLastId: 'a2',
    });

    const combined = [
      ...parentItems,
      { id: 'side-u1', kind: 'user', text: 'What does useStructuredRuntime do?' },
      { id: 'side-a1', kind: 'assistant', text: 'It subscribes to provider state updates.' },
    ];
    expect(sliceSideOwnItems(combined, summary).map((item) => item.id)).toEqual(['side-u1', 'side-a1']);
    expect(sliceSideOwnItems(parentItems, summary)).toEqual([]);
  });
});
