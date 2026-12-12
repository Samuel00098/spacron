import { describe, expect, it } from 'vitest';
import { panelHistory, questionBlock } from './panelHistory';

const reply = (text: string, id = 'reply') => ({ id, text, kind: 'assistant' });

describe('mobile question panel', () => {
  it.each(['standalone', 'project', 'run-bot'])('routes %s text through the panel', id => {
    const result = panelHistory([reply('Ready. Which branch should I use?', id)], undefined, false);
    expect(result.rows[0].text).toBe('Ready.');
    expect(result.ask?.questions[0]).toMatchObject({ text: 'Which branch should I use?', allowOther: true });
  });

  it('collects several questions and preserves selectable options', () => {
    const result = panelHistory([reply('1. What name?\n2. Which color?\n- Red\n- Blue')], undefined, false);
    expect(result.rows).toEqual([]);
    expect(result.ask?.questions.map(q => q.text)).toEqual(['What name?', 'Which color?']);
    expect(result.ask?.questions[1].options.map(o => o.label)).toEqual(['Red', 'Blue']);
  });

  it('keeps native request IDs and removes an echoed prompt even during a turn', () => {
    const native = { key: 'k', requestId: 0, questions: questionBlock('Proceed?')!.questions };
    const result = panelHistory([reply('Proceed?'), { kind: 'activity', id: 'a', text: 'Waiting' }], native, true);
    expect(result.ask).toBe(native);
    expect(result.rows.map(row => row.id)).toEqual(['a']);
  });

  it('does not reopen answered, queued or archived questions', () => {
    for (const kind of ['user', 'divider']) {
      const result = panelHistory([reply('Which one?'), { kind, id: 'new', text: 'Next' }], undefined, false);
      expect(result.ask).toBeUndefined();
      expect(result.rows[0].pastQuestions).toEqual(['Which one?']);
    }
  });

  it('waits for the turn to finish', () => {
    expect(panelHistory([reply('Which one?')], undefined, true).ask).toBeUndefined();
  });

  it.each(['> What time?', '~~~js\nWhat time?', 'Why?\nHere is why.', 'All done.'])('leaves %s alone', text => {
    expect(questionBlock(text)).toBeUndefined();
  });
});
