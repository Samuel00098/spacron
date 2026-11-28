import { describe, expect, it } from 'vitest';
import { followUpSuggestion, stripFollowUp, FOLLOW_UP_INSTRUCTION, turnFollowUp, stripFollowUpItems } from './follow-up-suggestions';

describe('agent follow-up metadata', () => {
  it('extracts a short completed suggestion and hides it from the reply', () => {
    const reply = 'The fix is ready.\n<spacron-follow-up>Can you check the other agents too?</spacron-follow-up>';
    expect(followUpSuggestion(reply)).toBe('Can you check the other agents too?');
    expect(stripFollowUp(reply)).toBe('The fix is ready.');
  });
  it('normalizes wrapped suggestions and rejects partial or oversized metadata', () => {
    expect(followUpSuggestion('<spacron-follow-up>Still streaming')).toBe('');
    expect(followUpSuggestion('<spacron-follow-up>one\ntwo</spacron-follow-up>')).toBe('one two');
    expect(followUpSuggestion(`<spacron-follow-up>${'x'.repeat(241)}</spacron-follow-up>`)).toBe('');
    expect(stripFollowUp('Reply\n<spacron-follow-up>Still streaming')).toBe('Reply');
  });
  it('finds metadata across assistant chunks and never uses a previous turn', () => {
    const items = [
      { kind: 'user', text: 'Check this' },
      { kind: 'assistant', text: 'Done. <spacron-follow-up>Can you' },
      { kind: 'assistant', text: 'check the tests?</spacron-follow-up>' },
      { kind: 'assistant', text: '' },
    ];
    expect(turnFollowUp(items)).toBe('Can you check the tests?');
    expect(turnFollowUp([...items, { kind: 'user', text: 'New question' }])).toBe('');
  });
  it('removes echoed instructions from user messages', () => {
    expect(stripFollowUp(`Check the app${FOLLOW_UP_INSTRUCTION}`)).toBe('Check the app');
  });
});

it('strips chat rows without touching tool output', () => {
  const tool = { kind: 'tool', text: '<spacron-follow-up>kept</spacron-follow-up>' };
  expect(stripFollowUpItems([{ kind: 'assistant', text: 'Done. <spacron-follow-up>Next?</spacron-follow-up>' }, tool]))
    .toEqual([{ kind: 'assistant', text: 'Done.' }, tool]);
});
