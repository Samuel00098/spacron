import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { buildAgentCharter } from './agent-charter';
import { buildStandingBriefBody } from './agent-rules-file';

describe('token saver', () => {
  const full = buildStandingBriefBody({ customInstructions: 'Use tabs.' });
  const short = buildStandingBriefBody({ customInstructions: 'Use tabs.', saveTokens: true });
  const rule = (body: string, n: number) => body.split('\n').find((line) => line.startsWith(`${n}. `));

  it('makes the standing brief much shorter', () => {
    expect(short.length).toBeLessThan(full.length * 0.65);
    expect(short).toContain('**Save tokens**');
    expect(full).not.toContain('**Save tokens**');
  });

  it('keeps the guardrails, turn reporting and project guidelines word for word', () => {
    for (const n of [1, 2, 3, 4, 5, 11]) expect(rule(short, n)).toBe(rule(full, n));
    expect(short).toContain('SPACRON-TURN-DONE');
    for (let n = 1; n <= 11; n++) expect(rule(short, n)).toBeDefined();
  });

  it('adds the habits to the pasted charter only when on', () => {
    expect(buildAgentCharter('x', { saveTokens: true })).toContain('SAVE TOKENS');
    expect(buildAgentCharter('x')).not.toContain('SAVE TOKENS');
  });
});
