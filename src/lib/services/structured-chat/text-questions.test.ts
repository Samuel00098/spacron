import { describe, expect, it } from 'vitest';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import {
  extractResponseQuestions,
  extractTextQuestions,
  replyPrompt,
  withoutPanelPrompt,
  formatTextAskReply,
  stripTextAskBlock,
  trailingAssistantTextAsk,
  trailingResponseQuestion,
} from './text-questions';

describe('extractTextQuestions (delegation / workspace question cards)', () => {
  it('turns the Claude Code workspace prompt into a choice card', () => {
    const prompt = `Spacron's delegation tool requires you to choose Claude Code's workspace before I launch it. Where should it perform the read-only project review?
- Main checkout (recommended for this read-only review)
- New isolated worktree
- Existing worktree (specify its path or name)`;
    const detected = trailingAssistantTextAsk([{ id: 'q', kind: 'assistant', text: prompt }]);
    expect(detected?.questions).toHaveLength(1);
    expect(detected?.questions[0].options.map(({ id }) => id)).toEqual(['new_worktree', 'main', 'existing']);
  });

  it('parses the exact Grok delegation prompt into a 2-step AskCard (Task + Workspace)', () => {
    const reply = `Sure — I can delegate a task to Grok (grok). Before I launch it, let me know:

What task should I give Grok?
Which workspace should it run in?
New isolated worktree (new_worktree) — fresh git worktree on its own branch (safest; changes can be reviewed and merged back)
Main checkout (main) — shared working tree directly on the current branch
Existing worktree (existing) — specify the worktree name, branch, or path`;

    const questions = extractTextQuestions(reply);
    expect(questions).toHaveLength(2);
    expect(questions![0]).toMatchObject({
      header: 'Task',
      text: 'What task should I give Grok?',
      options: [],
      multiple: false,
      allowOther: true,
    });
    expect(questions![1]).toMatchObject({
      header: 'Workspace',
      text: 'Which workspace should it run in?',
      multiple: false,
      allowOther: true,
      options: [
        {
          id: 'new_worktree',
          label: 'New isolated worktree (new_worktree)',
          description: 'fresh git worktree on its own branch (safest; changes can be reviewed and merged back)',
        },
        {
          id: 'main',
          label: 'Main checkout (main)',
          description: 'shared working tree directly on the current branch',
        },
        {
          id: 'existing',
          label: 'Existing worktree (existing)',
          description: 'specify the worktree name, branch, or path',
        },
      ],
    });
  });

  it('handles numbered and markdown-formatted variants with bold and backticks', () => {
    const reply = `Before launching Grok, please confirm:

1. **What task should I give Grok?**
2. **Where should it work?**
   - **New isolated worktree (\`new_worktree\`)**: fresh git worktree on its own branch
   - **Main checkout (\`main\`)**: shared working tree on the current branch
   - **Existing worktree (\`existing\`)**: name, branch, or path`;

    const questions = extractTextQuestions(reply);
    expect(questions).toHaveLength(2);
    expect(questions![0].text).toBe('What task should I give Grok?');
    expect(questions![1].text).toBe('Where should it work?');
    expect(questions![1].options.map((o) => o.id)).toEqual(['new_worktree', 'main', 'existing']);
    expect(questions![1].options[0].description).toBe('fresh git worktree on its own branch');
  });

  it('parses an inline workspace-only question into canonical options', () => {
    const reply = 'Should Grok run in a new isolated worktree (`new_worktree`), the main checkout (`main`), or an existing worktree (`existing`)?';
    const questions = extractTextQuestions(reply);
    expect(questions).toHaveLength(1);
    expect(questions![0].header).toBe('Workspace');
    expect(questions![0].options.map((o) => o.id)).toEqual(['new_worktree', 'main', 'existing']);
  });

  it('ignores ordinary prose, casual questions and fenced code blocks so normal replies never open a card', () => {
    expect(extractTextQuestions('Hey! How can I help you today?')).toBeNull();
    expect(extractTextQuestions('Here are three ideas:\n- Option A\n- Option B\nWhich one do you like?')).toBeNull();
    expect(extractTextQuestions('```ts\nconst modes = ["new_worktree", "main", "existing"];\n```\nDone!')).toBeNull();
  });
});

describe('trailingAssistantTextAsk and formatTextAskReply', () => {
  it('finds a workspace question above a tool call and reminder', () => {
    const messages: TerminalChatItem[] = [
      { id: 'u', kind: 'user', text: 'Delegate to two agents' },
      { id: 'q', kind: 'assistant', text: 'Where should both agents work?\n- Main checkout\n- New isolated worktrees\n- An existing worktree' },
      { id: 'tool', kind: 'tool', text: 'Ran command' },
      { id: 'r', kind: 'assistant', text: 'Select Main checkout in the question above.' },
    ];
    const detected = trailingAssistantTextAsk(messages);
    expect(detected?.id).toBe('q');
    expect(detected?.questions[0].options.map(({ id }) => id)).toEqual(['new_worktree', 'main', 'existing']);
  });

  const promptText = `Before I launch it, let me know:
What task should I give Grok?
Which workspace should it run in?
New isolated worktree (new_worktree) — fresh branch
Main checkout (main) — shared tree
Existing worktree (existing) — existing branch`;

  it('returns the card only while the assistant prompt is the latest message', () => {
    const waiting: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'Use Grok' },
      { id: 'a1', kind: 'assistant', text: promptText },
    ];
    const detected = trailingAssistantTextAsk(waiting);
    expect(detected?.id).toBe('a1');
    expect(detected?.questions).toHaveLength(2);

    const answered: TerminalChatItem[] = [
      ...waiting,
      { id: 'u2', kind: 'user', text: 'New isolated worktree (new_worktree)' },
    ];
    expect(trailingAssistantTextAsk(answered)).toBeNull();
  });

  it('formats multi-question and single-question answers cleanly', () => {
    const questions = extractTextQuestions(promptText)!;
    const reply = formatTextAskReply(questions, [
      { optionIds: [], other: 'Research competitors for Why I Saved This' },
      { optionIds: ['new_worktree'], other: '' },
    ]);
    expect(reply).toBe(
      'What task should I give Grok? Research competitors for Why I Saved This\n' +
      'Which workspace should it run in? New isolated worktree (new_worktree)',
    );

    const single = extractTextQuestions('Which workspace: new_worktree or main?')!;
    expect(formatTextAskReply(single, [{ optionIds: ['main'], other: '' }])).toBe('Main checkout (main)');
  });

  it('opens a fresh card with a distinct key for follow-up choice questions and never repeats answered ones', () => {
    const turn1: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'Delegate to Grok' },
      { id: 'a1', kind: 'assistant', text: promptText },
    ];
    const first = trailingAssistantTextAsk(turn1)!;
    expect(first.key).toContain('a1::');

    // After user answers Turn 1 and agent asks a follow-up choice question in Turn 2:
    const followUp = `Which existing worktree should Grok use?
- feat-auth — Authentication worktree
- fix-login — Login redirect fix`;
    const turn2: TerminalChatItem[] = [
      ...turn1,
      { id: 'u2', kind: 'user', text: 'Existing worktree (existing)' },
      { id: 'a2', kind: 'assistant', text: followUp },
    ];
    const second = trailingAssistantTextAsk(turn2)!;
    expect(second).not.toBeNull();
    expect(second.key).not.toBe(first.key);
    expect(second.questions).toHaveLength(1);
    expect(second.questions[0]).toMatchObject({
      header: 'Workspace',
      text: 'Which existing worktree should Grok use?',
      options: [
        { id: '0', label: 'feat-auth', description: 'Authentication worktree' },
        { id: '1', label: 'fix-login', description: 'Login redirect fix' },
      ],
    });

    // Even if a provider reuses id 'a1', the signature changes so the new question gets a distinct key:
    const reusedId = trailingAssistantTextAsk([
      { id: 'u2', kind: 'user', text: 'Existing worktree (existing)' },
      { id: 'a1', kind: 'assistant', text: followUp },
    ])!;
    expect(reusedId.key).not.toBe(first.key);

    // Ordinary bullet summary with trailing prose must NOT trigger a card:
    expect(extractTextQuestions('Which files changed?\n- a.ts\n- b.ts\nAll tests pass now.')).toBeNull();
  });

  it('strips duplicated question and option lines from the assistant bubble while keeping a clean intro', () => {
    expect(stripTextAskBlock(`Sure — I can delegate a task to Grok (grok).
Before I launch it, let me know:

What task should I give Grok?
Which workspace should it run in?
New isolated worktree (new_worktree) — fresh git worktree`)).toBe('Sure — I can delegate a task to Grok (grok).');

    expect(stripTextAskBlock('Which workspace should it run in?\n- new_worktree\n- main')).toBe('');
  });
});

describe('desktop question panels', () => {
  it('does not open a question card for ordinary conversational questions', () => {
    expect(replyPrompt('run', 'Ready. What name should I use?')).toBeNull();
    expect(replyPrompt('run', 'Ready.')).toBeNull();
    const explicitChoice = replyPrompt('run', 'Ready.\nWhich branch should I use?\n- main\n- dev');
    expect(explicitChoice?.intro).toBe('Ready.');
    expect(explicitChoice?.questions[0]).toMatchObject({ text: 'Which branch should I use?', allowOther: true });
  });

  it('removes echoed native questions without changing history', () => {
    const rows: TerminalChatItem[] = [
      { id: 'one', kind: 'assistant', text: 'Ready.\nWhich branch should I use?\n- main\n- dev' },
    ];
    const prompt = trailingAssistantTextAsk(rows);
    expect(prompt?.questions).toHaveLength(1);
    expect(withoutPanelPrompt(rows, prompt).map(item => item.text)).toEqual(['Ready.']);
    expect(withoutPanelPrompt(rows, null, prompt!.questions).map(item => item.text)).toEqual(['Ready.']);
    expect(rows[0].text).toContain('Which branch should I use?');
  });
});

describe('inline response questions (extractResponseQuestions & trailingResponseQuestion)', () => {
  it('detects Yes/No confirmations with quick Yes/No options plus free-text input', () => {
    const questions = extractResponseQuestions('I enabled the ruleset.\n\nWould you like me to remove the admin bypass?');
    expect(questions).toHaveLength(1);
    expect(questions![0]).toMatchObject({
      text: 'Would you like me to remove the admin bypass?',
      allowOther: true,
      options: [
        { id: 'yes', label: 'Yes', description: null },
        { id: 'no', label: 'No', description: null },
      ],
    });
  });

  it('detects open-ended and choice questions without triggering on empty greetings or code blocks', () => {
    const open = extractResponseQuestions('Ready to migrate.\n\nWhat database name should I use?');
    expect(open).toHaveLength(1);
    expect(open![0]).toMatchObject({
      text: 'What database name should I use?',
      options: [],
      allowOther: true,
    });

    expect(extractResponseQuestions('Hey! How can I help you today?')).toBeNull();
    expect(extractResponseQuestions('```ts\n// Should we do this?\n```')).toBeNull();
  });

  it('returns trailingResponseQuestion only when the assistant response is still unanswered', () => {
    const waiting: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: 'Check branch protection' },
      { id: 'a1', kind: 'assistant', text: 'No rule exists yet.\n\nShould I enable branch protection on main?' },
    ];
    const detected = trailingResponseQuestion(waiting);
    expect(detected?.id).toBe('a1');
    expect(detected?.questions[0].options.map((o) => o.id)).toEqual(['yes', 'no']);

    expect(trailingResponseQuestion([...waiting, { id: 'u2', kind: 'user', text: 'Yes' }])).toBeNull();
  });
});
