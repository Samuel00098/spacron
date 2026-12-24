import { describe, expect, it } from 'vitest';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { missedItems, withMissed, type HostedItem } from './missed-items';

const local = (id: string, kind: TerminalChatItem['kind'], text: string, at = 1000): TerminalChatItem => ({ id, kind, text, time: new Date(at).toISOString() });
const hosted = (id: string, kind: HostedItem['kind'], text: string, at = 5000, status?: string): HostedItem => ({ id, kind, text, at, status });

describe('missedItems', () => {
  it('finishes the reply the desktop left halfway and adds what came after', () => {
    const history = [local('a', 'user', 'Fix it'), local('b', 'assistant', 'I will')];
    const missed = missedItems(history, [
      hosted('s1', 'user', 'Fix it'), hosted('s2', 'assistant', 'I will fix the test.'),
      hosted('s3', 'tool', 'Bash: npm test', 5000, 'done'), hosted('s4', 'user', 'thanks'),
    ]);
    expect(withMissed(history, missed).map((item) => [item.id, item.text])).toEqual([
      ['a', 'Fix it'], ['b', 'I will fix the test.'], ['s3', 'Bash: npm test'], ['s4', 'thanks'],
    ]);
  });

  it('adds nothing the second time', () => {
    const history = [local('a', 'user', 'Fix it')];
    const server = [hosted('s1', 'user', 'Fix it'), hosted('s2', 'assistant', 'Done.')];
    const once = withMissed(history, missedItems(history, server));
    expect(missedItems(once, server)).toEqual([]);
  });

  it('uses the lines before a repeated message to find the right place', () => {
    const history = [local('a', 'user', 'continue'), local('b', 'assistant', 'One'), local('c', 'user', 'continue')];
    const missed = missedItems(history, [
      hosted('1', 'user', 'continue'), hosted('2', 'assistant', 'One'), hosted('3', 'user', 'continue'),
      hosted('4', 'assistant', 'Two'), hosted('5', 'user', 'continue'), hosted('6', 'assistant', 'Three'),
    ]);
    expect(missed.map((item) => item.id)).toEqual(['4', '5', '6']);
  });

  it('takes only newer lines when nothing lines up', () => {
    const history = [local('a', 'user', 'Local only', 3000)];
    expect(missedItems(history, [hosted('1', 'user', 'old', 2000), hosted('2', 'user', 'new', 4000)]).map((item) => item.id)).toEqual(['2']);
  });

  it('recognises a prompt the server saw with context in front', () => {
    const history = [local('a', 'user', 'Go on')];
    expect(missedItems(history, [hosted('1', 'user', '<context>…</context>\n\nGo on'), hosted('2', 'assistant', 'OK')]).map((item) => item.id)).toEqual(['2']);
  });
});
