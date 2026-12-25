import { describe, expect, it } from 'vitest';
import { panelHistory, questionBlock } from './panelHistory';

const reply = (text: string, id = 'reply') => ({ id, text, kind: 'assistant' });

describe('mobile question panel', () => {
  it('does not turn ordinary conversational questions into a question card or pastQuestions card', () => {
    for (const text of [
      'Ready. Which branch should I use?',
      'Hey! What are we working on today?',
      'Should I run the full test suite next?',
    ]) {
      const result = panelHistory([reply(text)], undefined, false);
      expect(result.ask).toBeUndefined();
      expect(result.rows).toEqual([reply(text)]);
      expect(result.rows[0].pastQuestions).toBeUndefined();
    }
  });

  it('surfaces explicit structured prompts provided by desktop and trims the linked message to its intro', () => {
    const prompt = {
      id: 'reply',
      key: 'reply::choice',
      intro: 'Ready.',
      questions: [{
        text: 'Which branch should I use?',
        header: null,
        multiple: false,
        allowOther: true,
        options: [
          { id: '0', label: 'main', description: null },
          { id: '1', label: 'dev', description: null },
        ],
      }],
    };
    const result = panelHistory([reply('Ready.\nWhich branch should I use?\n- main\n- dev')], prompt, false);
    expect(result.ask).toBe(prompt);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].text).toBe('Ready.');
    expect(result.rows[0].pastQuestions).toBeUndefined();
  });

  it('omits the linked assistant bubble when the structured prompt has no intro', () => {
    const prompt = {
      id: 'reply',
      key: 'reply::choice',
      intro: '',
      questions: questionBlock('1. What name?\n2. Which color?\n- Red\n- Blue')!.questions,
    };
    const result = panelHistory([reply('1. What name?\n2. Which color?\n- Red\n- Blue')], prompt, false);
    expect(result.ask).toBe(prompt);
    expect(result.rows).toEqual([]);
  });

  it('keeps native request IDs and removes an echoed prompt even during a turn', () => {
    const native = { key: 'k', requestId: 0, questions: questionBlock('Proceed?')!.questions };
    const result = panelHistory([reply('Proceed?'), { kind: 'activity', id: 'a', text: 'Waiting' }], native, true);
    expect(result.ask).toBe(native);
    expect(result.rows.map(row => row.id)).toEqual(['a']);
  });

  it('leaves earlier assistant questions intact in history without splitting them into cards', () => {
    for (const kind of ['user', 'divider']) {
      const result = panelHistory([reply('Which one?'), { kind, id: 'new', text: 'Next' }], undefined, false);
      expect(result.ask).toBeUndefined();
      expect(result.rows[0].text).toBe('Which one?');
      expect(result.rows[0].pastQuestions).toBeUndefined();
    }
  });

  it.each(['> What time?', '~~~js\nWhat time?', 'Why?\nHere is why.', 'All done.'])('leaves %s alone', text => {
    expect(questionBlock(text)).toBeUndefined();
  });
});
