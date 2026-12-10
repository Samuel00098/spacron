import { describe, expect, it } from 'vitest';
import { buildSwitchHandoffContext, summariseItems } from './handoff-summary';
import { stripSideChatContext } from '$lib/services/side-chat-context';

const items: any[] = [
  { id: 'u1', kind: 'user', text: 'Fix the checkout bug' },
  { id: 't1', kind: 'tool', toolName: 'Edit', toolStatus: 'done', text: 'cart.ts', toolData: { file_path: 'src/cart.ts' } },
  { id: 't2', kind: 'tool', toolName: 'Bash', toolStatus: 'error', text: 'npm test', toolData: { command: 'npm test' } },
  { id: 'a1', kind: 'assistant', text: 'Fixed the rounding; one test still fails.' },
];
const from = { agent: 'Codex', cwd: 'C:/App', interrupted: false, at: 1 };

describe('switch handover brief', () => {
  it('lists the files changed, commands run and the conversation', () => {
    const brief = buildSwitchHandoffContext({ from, to: 'Claude Code', cwd: 'C:/App', items })!;
    expect(brief).toContain('You are taking over this chat from Codex');
    expect(brief).toContain('Working folder: C:/App');
    expect(brief).toContain('Files Codex changed:\n- src/cart.ts');
    expect(brief).toContain('Commands run:\n- npm test (failed)');
    expect(brief).toContain('User:\nFix the checkout bug');
    expect(brief).toContain('Assistant:\nFixed the rounding');
  });

  it('adds the goal and a stopped turn, and says when the folder changed', () => {
    const brief = buildSwitchHandoffContext({
      from: { ...from, interrupted: true, cwd: 'C:/Old' },
      to: 'Claude Code',
      cwd: 'C:/App',
      goal: { text: 'Ship checkout v2', state: 'paused' },
      items,
    })!;
    expect(brief).toContain("The chat's goal (paused): Ship checkout v2");
    expect(brief).toContain("Codex's last turn stopped part-way");
    expect(brief).toContain('Working folder: C:/App (it was C:/Old');
  });

  it('speaks of a move, not a takeover, when the agent stays the same', () => {
    const brief = buildSwitchHandoffContext({ from: { ...from, cwd: 'C:/Old' }, to: 'Codex', cwd: 'C:/App', items })!;
    expect(brief).toContain('This chat moved to a new folder');
    expect(brief).not.toContain('taking over');
  });

  it('is null with no conversation, and is stripped when an agent echoes it', () => {
    expect(buildSwitchHandoffContext({ from, to: 'Claude Code', cwd: 'C:/App', items: [] })).toBeNull();
    const brief = buildSwitchHandoffContext({ from, to: 'Claude Code', cwd: 'C:/App', items })!;
    expect(stripSideChatContext(`${brief}\n\nCarry on`)).toBe('Carry on');
  });

  it('summarises edits the same way the handover pop-up does', () => {
    expect(summariseItems(items).filesTouched).toEqual(['src/cart.ts']);
  });
});
