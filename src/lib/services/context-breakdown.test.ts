import { describe, expect, it } from 'vitest';
import { analyzeContextUsage, chatMessagesToBreakdownItems } from './context-breakdown';
import type { TerminalChatItem } from './terminal-chat';

describe('analyzeContextUsage', () => {
  it('breaks down visible conversation items and attributes remaining tokens to system/tools overhead', () => {
    const items: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'a'.repeat(400) }, // 100 tok
      { id: 'r1', kind: 'reasoning', text: 'b'.repeat(800) }, // 200 tok
      { id: 't1', kind: 'tool', text: '', toolName: 'Read', toolInput: 'c'.repeat(200), toolOutput: 'd'.repeat(4000) }, // 50 in + 1000 out
      { id: 't2', kind: 'tool', text: '', toolName: 'Bash', toolInput: 'e'.repeat(400), toolOutput: 'f'.repeat(8000) }, // 100 in + 2000 out
      { id: 'a1', kind: 'assistant', text: 'g'.repeat(1600) }, // 400 tok
    ];

    const result = analyzeContextUsage(
      { used: 10_000, window: 200_000, estimated: false },
      items,
    );

    expect(result.primarySource).toBe('estimated');
    expect(result.totalUsed).toBe(10_000);
    expect(result.remaining).toBe(190_000);
    expect(result.percent).toBeCloseTo(5);
    expect(result.turns).toBe(1);
    expect(result.toolCalls).toBe(2);
    expect(result.compactedOrScaled).toBe(false);

    const byId = Object.fromEntries(result.primarySlices.map((s) => [s.id, s.tokens]));
    expect(byId['user']).toBe(100);
    expect(byId['reasoning']).toBe(200);
    expect(byId['tool-calls']).toBe(150);
    expect(byId['tool-outputs']).toBe(3000);
    expect(byId['assistant']).toBe(400);
    expect(byId['system-overhead']).toBe(10_000 - (100 + 200 + 150 + 3000 + 400));

    expect(result.topTools.map((t) => [t.name, t.calls, t.tokens])).toEqual([
      ['Bash', 1, 2100],
      ['Read', 1, 1050],
    ]);
  });

  it('uses provider-reported breakdown as primary when present and still keeps conversation split', () => {
    const items: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'hello world!' },
      { id: 'a1', kind: 'assistant', text: 'response here' },
    ];
    const result = analyzeContextUsage(
      {
        used: 32_756,
        window: 1_000_000,
        estimated: false,
        breakdown: [
          { name: 'System prompt', tokens: 3583 },
          { name: 'System tools', tokens: 17274 },
          { name: 'Messages', tokens: 10 },
        ],
        stats: {
          inputTokens: 400,
          cachedTokens: 30_000,
          cacheWriteTokens: 1_600,
          outputTokens: 900,
          cost: { amount: 0.042, currency: 'USD' },
        },
      },
      items,
    );

    expect(result.primarySource).toBe('provider');
    expect(result.primarySlices[0]?.label).toBe('System tools');
    expect(result.primarySlices.some((s) => s.label === 'Other context')).toBe(true);
    expect(result.cacheHitPercent).toBe(Math.round((30_000 / 32_000) * 100));
    expect(result.conversationSlices.length).toBeGreaterThan(0);
  });

  it('scales conversation buckets proportionally when visible transcript exceeds compacted context', () => {
    const items: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'x'.repeat(20_000) }, // 5000 tok
      { id: 'a1', kind: 'assistant', text: 'y'.repeat(20_000) }, // 5000 tok
    ];
    const result = analyzeContextUsage({ used: 2_000, window: 128_000, estimated: false }, items);

    expect(result.compactedOrScaled).toBe(true);
    const sum = result.primarySlices.reduce((acc, s) => acc + s.tokens, 0);
    expect(sum).toBe(2_000);
  });

  it('rolls up more than 5 distinct tools into an "other tools" row', () => {
    const items: TerminalChatItem[] = Array.from({ length: 7 }, (_, i) => ({
      id: `t-${i}`,
      kind: 'tool',
      text: '',
      toolName: `Tool${i}`,
      toolOutput: 'x'.repeat((i + 1) * 400),
    }));
    const result = analyzeContextUsage({ used: 10_000, window: null, estimated: true }, items);
    expect(result.topTools).toHaveLength(6);
    expect(result.topTools[5]?.name).toBe('2 other tools');
    expect(result.topTools[5]?.calls).toBe(2);
  });

  it('maps ChatModePanel messages into breakdown items cleanly', () => {
    const mapped = chatMessagesToBreakdownItems([
      { id: 'm1', role: 'user', type: 'user', text: 'Fix bug', attachments: [{ type: 'image/png' }, { type: 'text/plain', text: 'extra context' }] },
      { id: 'm2', role: 'assistant', type: 'activity', text: 'Ran tests' },
      { id: 'm3', role: 'orchestrator', type: 'orchestrator', text: 'Done', reconSummary: 'Checked files' },
    ]);
    expect(mapped.map((m) => m.kind)).toEqual(['user', 'tool', 'assistant', 'reasoning']);
    expect(mapped[0]?.images).toHaveLength(1);
    expect(mapped[0]?.text).toContain('extra context');
  });
});
