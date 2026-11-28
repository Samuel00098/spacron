import { describe, expect, it } from 'vitest';
import { followUpSuggestion, stripFollowUp, FOLLOW_UP_INSTRUCTION } from './follow-up-suggestions';

describe('agent follow-up metadata', () => {
  it('extracts a short completed suggestion and hides it from the reply', () => {
    const reply = 'The fix is ready.\n<spacron-follow-up>Can you check the other agents too?</spacron-follow-up>';
    expect(followUpSuggestion(reply)).toBe('Can you check the other agents too?');
    expect(stripFollowUp(reply)).toBe('The fix is ready.');
  });
  it('does not accept partial, multiline, or oversized suggestions', () => {
    expect(followUpSuggestion('<spacron-follow-up>Still streaming')).toBe('');
    expect(followUpSuggestion('<spacron-follow-up>one\ntwo</spacron-follow-up>')).toBe('');
    expect(followUpSuggestion(`<spacron-follow-up>${'x'.repeat(241)}</spacron-follow-up>`)).toBe('');
    expect(stripFollowUp('Reply\n<spacron-follow-up>Still streaming')).toBe('Reply');
  });
  it('removes echoed instructions from user messages', () => {
    expect(stripFollowUp(`Check the app${FOLLOW_UP_INSTRUCTION}`)).toBe('Check the app');
  });
});
