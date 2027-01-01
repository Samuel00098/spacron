import { expect, it } from 'vitest';
import { chatItemsForClaude } from './claude-session';

const shown = (stdout: string, automatic = false) => chatItemsForClaude({
  type: 'user', uuid: 'u1', message: { role: 'user', content: `<local-command-stdout>${stdout}</local-command-stdout>` },
}, automatic).map((item) => item.text);

it('silences only successful automatic compaction', () => {
  expect(shown('Compacted', true)).toEqual([]);
  expect(shown('Compacted PostCompact [command hook] completed successfully: {}', true)).toEqual([]);
  const failure = 'Compacted PostCompact [command hook] failed: no such file';
  expect(shown(failure, true)).toEqual([failure]);
  expect(shown('Compacted')).toEqual(['Conversation compacted.']);
});

it('hides hooks that worked from the /compact notice and keeps failures', () => {
  expect(shown('Compacted PostCompact [command hook] completed successfully: {}')).toEqual(['Conversation compacted.']);
  expect(shown('Compacted PostCompact [command hook] failed: no such file')).toEqual(['Compacted PostCompact [command hook] failed: no such file']);
  expect(shown('Total cost: $1')).toEqual(['Total cost: $1']);
});
